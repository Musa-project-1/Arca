use std::{
    collections::HashMap,
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

pub const ENVELOPE_MAGIC: &[u8; 4] = b"FKV1";

const VAULT_KEYS: [&str; 5] = [
    "admin_session",
    "group_sessions",
    "admin_role",
    "admin_email",
    "admin_view_mode",
];

pub trait VaultCipher: Send {
    fn encrypt(&self, plaintext: &[u8]) -> Result<Vec<u8>>;
    fn decrypt(&self, ciphertext: &[u8]) -> Result<Vec<u8>>;
}

pub trait SecretVault: Send {
    fn mode(&self) -> &'static str;
    fn get(&self, key: &str) -> Result<Option<String>>;
    fn set(&mut self, key: &str, value: &str) -> Result<()>;
    fn delete(&mut self, key: &str) -> Result<()>;
}

fn checked(key: &str) -> Result<&str> {
    if VAULT_KEYS.contains(&key) {
        Ok(key)
    } else {
        Err("Invalid vault key".into())
    }
}

#[derive(Default)]
pub struct MemoryVault(HashMap<String, String>);

impl SecretVault for MemoryVault {
    fn mode(&self) -> &'static str {
        "memory"
    }
    fn get(&self, key: &str) -> Result<Option<String>> {
        Ok(self.0.get(checked(key)?).cloned())
    }
    fn set(&mut self, key: &str, value: &str) -> Result<()> {
        self.0.insert(checked(key)?.into(), value.into());
        Ok(())
    }
    fn delete(&mut self, key: &str) -> Result<()> {
        self.0.remove(checked(key)?);
        Ok(())
    }
}

#[cfg(not(target_os = "android"))]
pub struct KeyringVault;

#[cfg(not(target_os = "android"))]
fn entry(key: &str) -> Result<keyring::v1::Entry> {
    Ok(keyring::v1::Entry::new("id.finkas.app", checked(key)?)?)
}

#[cfg(not(target_os = "android"))]
impl SecretVault for KeyringVault {
    fn mode(&self) -> &'static str {
        "os-keyring"
    }
    fn get(&self, key: &str) -> Result<Option<String>> {
        match entry(key)?.get_secret() {
            Ok(value) => Ok(Some(String::from_utf8(value)?)),
            Err(keyring::v1::Error::NoEntry) => Ok(None),
            Err(e) => Err(e.into()),
        }
    }
    fn set(&mut self, key: &str, value: &str) -> Result<()> {
        Ok(entry(key)?.set_secret(value.as_bytes())?)
    }
    fn delete(&mut self, key: &str) -> Result<()> {
        match entry(key)?.delete_credential() {
            Ok(()) | Err(keyring::v1::Error::NoEntry) => Ok(()),
            Err(e) => Err(e.into()),
        }
    }
}

fn write_atomic(dir: &Path, path: &Path, bytes: &[u8]) -> Result<()> {
    // NamedTempFile creates mode 0600 on Unix and persist replaces atomically.
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        tmp.as_file()
            .set_permissions(fs::Permissions::from_mode(0o600))?;
    }
    tmp.write_all(bytes)?;
    tmp.as_file().sync_all()?;
    tmp.persist(path)?;
    Ok(())
}

pub struct EncryptedFileVault<C: VaultCipher> {
    dir: PathBuf,
    cipher: C,
    mode: &'static str,
}

impl<C: VaultCipher> EncryptedFileVault<C> {
    pub fn open(dir: impl AsRef<Path>, cipher: C, mode: &'static str) -> Result<Self> {
        let dir = dir.as_ref();
        fs::create_dir_all(dir)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
        }
        Ok(Self {
            dir: dir.to_owned(),
            cipher,
            mode,
        })
    }

    fn write_encrypted(&self, key: &str, value: &str) -> Result<()> {
        let ciphertext = self.cipher.encrypt(value.as_bytes())?;
        let mut envelope = Vec::with_capacity(ENVELOPE_MAGIC.len() + ciphertext.len());
        envelope.extend_from_slice(ENVELOPE_MAGIC);
        envelope.extend_from_slice(&ciphertext);
        write_atomic(&self.dir, &self.dir.join(key), &envelope)
    }
}

impl<C: VaultCipher> SecretVault for EncryptedFileVault<C> {
    fn mode(&self) -> &'static str {
        self.mode
    }
    fn get(&self, key: &str) -> Result<Option<String>> {
        let checked_key = checked(key)?;
        let raw = match fs::read(self.dir.join(checked_key)) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.into()),
        };
        if let Some(ciphertext) = raw.strip_prefix(ENVELOPE_MAGIC) {
            let plaintext = self.cipher.decrypt(ciphertext)?;
            Ok(Some(String::from_utf8(plaintext)?))
        } else {
            // Seamless 1-time migration from legacy v2.1.x plaintext FileVault entries.
            // Propagate encryption/write errors so plaintext is never silently left on disk.
            let legacy = String::from_utf8(raw)?;
            self.write_encrypted(checked_key, &legacy)?;
            Ok(Some(legacy))
        }
    }
    fn set(&mut self, key: &str, value: &str) -> Result<()> {
        let checked_key = checked(key)?;
        self.write_encrypted(checked_key, value)
    }
    fn delete(&mut self, key: &str) -> Result<()> {
        match fs::remove_file(self.dir.join(checked(key)?)) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.into()),
        }
    }
}

pub struct FileVault(PathBuf);

impl FileVault {
    pub fn open(dir: impl AsRef<Path>) -> Result<Self> {
        let dir = dir.as_ref();
        fs::create_dir_all(dir)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
        }
        Ok(Self(dir.to_owned()))
    }
}

impl SecretVault for FileVault {
    fn mode(&self) -> &'static str {
        "private-file"
    }
    fn get(&self, key: &str) -> Result<Option<String>> {
        match fs::read_to_string(self.0.join(checked(key)?)) {
            Ok(value) => Ok(Some(value)),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        }
    }
    fn set(&mut self, key: &str, value: &str) -> Result<()> {
        let path = self.0.join(checked(key)?);
        write_atomic(&self.0, &path, value.as_bytes())
    }
    fn delete(&mut self, key: &str) -> Result<()> {
        match fs::remove_file(self.0.join(checked(key)?)) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.into()),
        }
    }
}

#[cfg(target_os = "linux")]
fn migrate_file_vault_to_keyring(dir: &Path) -> Result<()> {
    let mut legacy = FileVault::open(dir)?;
    let mut keyring = KeyringVault;
    for key in VAULT_KEYS {
        if let Some(value) = legacy.get(key)? {
            if keyring.get(key)?.is_none() {
                keyring.set(key, &value)?;
            }
            legacy.delete(key)?;
        }
    }
    if fs::read_dir(dir)?.next().is_none() {
        let _ = fs::remove_dir(dir);
    }
    Ok(())
}

pub fn platform_vault(_dir: &Path) -> Result<Box<dyn SecretVault>> {
    #[cfg(target_os = "android")]
    return Ok(Box::new(FileVault::open(_dir)?));

    #[cfg(target_os = "linux")]
    {
        let keyring_available = std::env::var_os("DBUS_SESSION_BUS_ADDRESS").is_some()
            && keyring::v1::Entry::store_status().is_ok()
            && match entry("admin_role") {
                Ok(e) => !matches!(
                    e.get_secret(),
                    Err(keyring::v1::Error::PlatformFailure(_)
                        | keyring::v1::Error::NoDefaultStore)
                ),
                Err(_) => false,
            };
        if keyring_available {
            if _dir.exists() {
                let _ = migrate_file_vault_to_keyring(_dir);
            }
            return Ok(Box::new(KeyringVault));
        }
        return Ok(Box::new(FileVault::open(_dir)?));
    }
    #[cfg(not(target_os = "android"))]
    Ok(Box::new(KeyringVault))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn exercise(store: &mut dyn SecretVault) -> Result<()> {
        for bad in [
            "",
            "../admin_session",
            "admin",
            "finkas_admin_session",
            "ADMIN_ROLE",
        ] {
            assert!(store.set(bad, "x").is_err());
            assert!(store.get(bad).is_err());
            assert!(store.delete(bad).is_err());
        }
        for key in [
            "admin_session",
            "group_sessions",
            "admin_role",
            "admin_email",
            "admin_view_mode",
        ] {
            assert_eq!(store.get(key)?, None);
            store.set(key, "first")?;
            store.set(key, "next")?;
            assert_eq!(store.get(key)?.as_deref(), Some("next"));
            store.delete(key)?;
            store.delete(key)?;
            assert_eq!(store.get(key)?, None);
        }
        Ok(())
    }

    #[test]
    fn memory_vault_contract() -> Result<()> {
        exercise(&mut MemoryVault::default())
    }

    #[test]
    fn private_files_survive_reopen() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut store = FileVault::open(dir.path())?;
        assert_eq!(store.mode(), "private-file");
        exercise(&mut store)?;
        store.set("admin_session", "session")?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(dir.path().join("admin_session"))?
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
        }
        assert_eq!(
            FileVault::open(dir.path())?
                .get("admin_session")?
                .as_deref(),
            Some("session")
        );
        Ok(())
    }

    struct XorTestCipher(u8);

    impl VaultCipher for XorTestCipher {
        fn encrypt(&self, plaintext: &[u8]) -> Result<Vec<u8>> {
            let mut out = Vec::with_capacity(1 + plaintext.len());
            out.push(self.0);
            for b in plaintext {
                out.push(b ^ self.0);
            }
            Ok(out)
        }
        fn decrypt(&self, ciphertext: &[u8]) -> Result<Vec<u8>> {
            if ciphertext.is_empty() || ciphertext[0] != self.0 {
                return Err("Ciphertext tag mismatch".into());
            }
            Ok(ciphertext[1..].iter().map(|b| b ^ self.0).collect())
        }
    }

    #[test]
    fn encrypted_file_vault_roundtrip_tamper_and_legacy_migration() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut store = EncryptedFileVault::open(dir.path(), XorTestCipher(0x5a), "android-keystore")?;
        assert_eq!(store.mode(), "android-keystore");
        exercise(&mut store)?;

        store.set("admin_session", "secret-token")?;
        let raw = fs::read(dir.path().join("admin_session"))?;
        assert!(raw.starts_with(ENVELOPE_MAGIC));
        assert!(!raw.windows(12).any(|w| w == b"secret-token"));

        // Tampered ciphertext must fail cleanly.
        let mut tampered = raw.clone();
        tampered[ENVELOPE_MAGIC.len()] ^= 0xff;
        fs::write(dir.path().join("admin_session"), &tampered)?;
        assert!(store.get("admin_session").is_err());

        // Legacy plaintext file is migrated seamlessly to FKV1 on first read.
        let mut legacy = FileVault::open(dir.path())?;
        legacy.set("admin_email", "admin@example.com")?;
        let before = fs::read(dir.path().join("admin_email"))?;
        assert!(!before.starts_with(ENVELOPE_MAGIC));

        assert_eq!(store.get("admin_email")?.as_deref(), Some("admin@example.com"));
        let after = fs::read(dir.path().join("admin_email"))?;
        assert!(after.starts_with(ENVELOPE_MAGIC));
        assert_eq!(store.get("admin_email")?.as_deref(), Some("admin@example.com"));
        Ok(())
    }

    struct FailingEncryptCipher;

    impl VaultCipher for FailingEncryptCipher {
        fn encrypt(&self, _plaintext: &[u8]) -> Result<Vec<u8>> {
            Err("keystore unavailable".into())
        }
        fn decrypt(&self, _ciphertext: &[u8]) -> Result<Vec<u8>> {
            Err("keystore unavailable".into())
        }
    }

    #[test]
    fn encrypted_file_vault_propagates_legacy_migration_error() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut legacy = FileVault::open(dir.path())?;
        legacy.set("admin_session", "plaintext-secret")?;

        let store = EncryptedFileVault::open(dir.path(), FailingEncryptCipher, "android-keystore")?;
        assert!(store.get("admin_session").is_err());
        Ok(())
    }
}
