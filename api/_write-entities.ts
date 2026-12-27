/**
 * Entity write handlers for a single group: members, categories, skipped
 * (holiday) months, the kas-start override and client-reported audit events.
 *
 * Every handler validates its input, writes the change and appends an audit
 * entry. Handlers return `{status, message, data}` for business-level
 * rejections and throw for infrastructure failures.
 */
import type { FirestoreHeaders } from '../src/types/finkas.d.ts';
import type { VerifiedSessionClaims } from './_session.ts';
import { parseMonthlyFeeInput } from '../src/svelte/core/config.ts';
import { normalizePaymentAccount, validatePaymentAccount } from '../src/svelte/core/payment-account.ts';
import { fsCommit, fsDelete, fsGet, fsListAll, fsPatch } from './_sa.ts';
import {
  AUDIT_COLLECTION,
  CATEGORIES_COLLECTION,
  MEMBERS_COLLECTION,
  auditMetaFromSession,
  col,
  newId,
  nowIso,
  parseDocId,
  settingsDoc,
  writeAuditLog
} from './_store.ts';
import {
  ARUS,
  STATUSES,
  fail,
  ok,
  cleanText,
  cleanDigits,
  isValidMonthYear
} from './_write-shared.ts';

/* ── Skipped months ──────────────────────────────────────────────── */

type Payload = Record<string, any>;

export async function changeSkippedMonth(
  gid: string,
  payload: Payload,
  headers: FirestoreHeaders,
  shouldAdd: boolean,
  session?: VerifiedSessionClaims | null
) {
  if (!isValidMonthYear(payload?.month)) return fail('Format bulan libur harus MM-YYYY (tahun 2000–2100).');
  const month = String(payload.month).trim();

  const settings = await fsGet(settingsDoc(gid), headers);
  const current = settings?.skippedMonths || [];
  const updated = shouldAdd
    ? (current.includes(month) ? current : [...current, month])
    : current.filter((m: string) => m !== month);

  await fsPatch(settingsDoc(gid), { skippedMonths: updated }, headers, ['skippedMonths']);
  await writeAuditLog(gid, shouldAdd ? 'TAMBAH_BULAN_LIBUR' : 'HAPUS_BULAN_LIBUR', month, headers, auditMetaFromSession(session));
  return ok('Pengaturan bulan libur diperbarui.', { skippedMonths: updated });
}

/** Current year & month (1-indexed) in Asia/Jakarta (WIB), matching client dues billing. */
function currentWibPeriod(): { year: number; month: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit'
  }).formatToParts(new Date());
  return {
    year: Number(parts.find((p) => p.type === 'year')?.value),
    month: Number(parts.find((p) => p.type === 'month')?.value)
  };
}

/**
 * Set the month a group starts billing dues (the arrears window origin).
 *
 * Stored on the settings document as `kasStart` (MM-YYYY) so it costs no extra
 * read — readGroupData already fetches that document. An empty string clears it,
 * which makes the client fall back to the legacy GROUP_START constant. A future
 * month is rejected so the arrears window can never start after "now".
 */
export async function setKasStart(gid: string, payload: Payload, headers: FirestoreHeaders, session?: VerifiedSessionClaims | null) {
  const rawInput = payload?.kasStart;
  let raw = '';

  // Empty clears the override (revert to the legacy fallback).
  if (rawInput !== undefined && rawInput !== null && !(typeof rawInput === 'string' && rawInput.trim() === '')) {
    if (!isValidMonthYear(rawInput)) {
      return fail('Format awal kas harus MM-YYYY (tahun 2000–2100).');
    }
    raw = String(rawInput).trim();
    const [mm, yyyy] = raw.split('-').map(Number);
    const wib = currentWibPeriod();
    if (yyyy > wib.year || (yyyy === wib.year && mm > wib.month)) {
      return fail('Awal kas tidak boleh melewati bulan berjalan.');
    }
  }

  await fsPatch(settingsDoc(gid), { kasStart: raw }, headers, ['kasStart']);
  await writeAuditLog(gid, 'UBAH_AWAL_KAS', raw || '(dikosongkan)', headers, auditMetaFromSession(session));
  return ok('Awal mulai kas diperbarui.', { kasStart: raw });
}

/**
 * Set the per-group monthly dues fee (in Rupiah, integer `1.000` – `100.000.000`).
 * Stored on the settings document as `monthlyFee` so readGroupData returns it with zero extra read.
 */
export async function setMonthlyFee(gid: string, payload: Payload, headers: FirestoreHeaders, session?: VerifiedSessionClaims | null) {
  const parsed = parseMonthlyFeeInput(payload?.monthlyFee);
  if ('error' in parsed) return fail(parsed.error);
  const monthlyFee = parsed.value;
  await fsPatch(settingsDoc(gid), { monthlyFee }, headers, ['monthlyFee']);
  await writeAuditLog(gid, 'UBAH_NOMINAL_KAS', `Rp${monthlyFee.toLocaleString('id-ID')}/bulan`, headers, auditMetaFromSession(session));
  return ok('Nominal iuran bulanan diperbarui.', { monthlyFee });
}

export async function setPaymentAccount(gid: string, payload: Payload, headers: FirestoreHeaders, session?: VerifiedSessionClaims | null) {
  const error = validatePaymentAccount(payload?.paymentAccount);
  if (error) return fail(error);
  const paymentAccount = normalizePaymentAccount(payload.paymentAccount);
  await fsPatch(settingsDoc(gid), { paymentAccount }, headers, ['paymentAccount']);
  await writeAuditLog(gid, 'UBAH_REKENING_KAS', 'Pengaturan pembayaran grup diperbarui.', headers, auditMetaFromSession(session));
  return ok('Pengaturan pembayaran disimpan.', { paymentAccount });
}

/* ── Members ─────────────────────────────────────────────────────── */

export async function addMember(gid: string, payload: Payload, headers: FirestoreHeaders, session?: VerifiedSessionClaims | null) {
  const nama = cleanText(payload?.nama, 80);
  if (!nama) return fail('Nama anggota wajib diisi.');
  if (nama.length < 2) return fail('Nama anggota minimal 2 karakter.');

  const idAnggota = newId('ANG');
  const doc = {
    ID_Anggota: idAnggota,
    Nama_Anggota: nama,
    Nomor_WA: cleanDigits(payload?.noWa, 20),
    Status_Aktif: 'Aktif',
    // Records the join month so dues are billed only from when a member joined,
    // not retroactively to the group's start.
    Tanggal_Gabung: nowIso(),
    groupId: gid
  };

  await fsPatch(`${col(gid, MEMBERS_COLLECTION)}/${idAnggota}`, doc, headers);
  await writeAuditLog(gid, 'TAMBAH_ANGGOTA', nama, headers, { ...auditMetaFromSession(session), targetId: idAnggota });
  return ok('Anggota berhasil ditambahkan.', doc);
}

export async function updateMemberStatus(gid: string, payload: Payload, headers: FirestoreHeaders, session?: VerifiedSessionClaims | null) {
  const parsedId = parseDocId(payload?.idAnggota);
  if (parsedId.error || !parsedId.id) return fail(parsedId.error || 'ID anggota tidak valid.');
  const idAnggota = parsedId.id;
  const statusAktif = payload?.statusAktif;
  if (typeof statusAktif !== 'string' || !STATUSES.includes(statusAktif)) {
    return fail('Status anggota harus Aktif atau Nonaktif.');
  }

  const existing = await fsGet(`${col(gid, MEMBERS_COLLECTION)}/${idAnggota}`, headers);
  if (!existing) return fail('Anggota tidak ditemukan.');

  const patchData: Record<string, unknown> = { Status_Aktif: statusAktif };
  const updateMask = ['Status_Aktif'];
  const changes: string[] = [];

  if (String(existing.Status_Aktif || '') !== statusAktif) {
    changes.push(`Status: ${existing.Status_Aktif || '-'} → ${statusAktif}`);
  }

  const nama = cleanText(payload?.nama, 80);
  if (nama && nama.length >= 2) {
    patchData.Nama_Anggota = nama;
    updateMask.push('Nama_Anggota');
    if (String(existing.Nama_Anggota || '') !== nama) {
      changes.push(`Nama: ${existing.Nama_Anggota || '-'} → ${nama}`);
    }
  }

  if (payload?.noWa !== undefined && payload?.noWa !== null) {
    const cleanedWa = cleanDigits(payload.noWa, 20);
    patchData.Nomor_WA = cleanedWa;
    updateMask.push('Nomor_WA');
    if (String(existing.Nomor_WA || '') !== cleanedWa) {
      changes.push('WA diperbarui');
    }
  }

  await fsPatch(`${col(gid, MEMBERS_COLLECTION)}/${idAnggota}`, patchData, headers, updateMask);
  const memberLabel = existing.Nama_Anggota || idAnggota;
  const detail = changes.length > 0
    ? `${memberLabel}: ${changes.join(' · ')} (ID: ${idAnggota})`
    : `${memberLabel} diperbarui (${statusAktif}) (ID: ${idAnggota})`;
  await writeAuditLog(gid, 'STATUS_ANGGOTA', detail, headers, { ...auditMetaFromSession(session), targetId: idAnggota });
  return ok('Data anggota diperbarui.');
}

/* ── Categories ──────────────────────────────────────────────────── */

export async function addCategory(gid: string, payload: Payload, headers: FirestoreHeaders, session?: VerifiedSessionClaims | null) {
  const nama = cleanText(payload?.nama, 60);
  const tipe = payload?.tipe;
  if (!nama) return fail('Nama kategori wajib diisi.');
  if (typeof tipe !== 'string' || !ARUS.includes(tipe)) return fail('Tipe kategori harus Masuk atau Keluar.');

  const idKategori = newId(tipe === 'Masuk' ? 'KAT-M' : 'KAT-K');
  const doc = { ID_Kategori: idKategori, Nama_Kategori: nama, Tipe: tipe, groupId: gid };

  await fsPatch(`${col(gid, CATEGORIES_COLLECTION)}/${idKategori}`, doc, headers);
  await writeAuditLog(gid, 'TAMBAH_KATEGORI', `${nama} (${tipe})`, headers, { ...auditMetaFromSession(session), targetId: idKategori });
  return ok('Kategori berhasil ditambahkan.', doc);
}

/* ── Client-reported activities ──────────────────────────────────── */

/** Low-risk events the browser is allowed to record itself. */
const CLIENT_AUDIT_ACTIONS = new Set([
  'BACKUP_DATABASE',
  'RESTORE_DATABASE',
  'OFFLINE_SYNC',
  'LOGOUT_ADMIN'
]);

export async function noteClientAudit(gid: string, payload: Payload, headers: FirestoreHeaders, session?: VerifiedSessionClaims | null) {
  const aksi = typeof payload?.aksi === 'string' ? payload.aksi.trim() : '';
  if (!aksi || aksi.length > 40 || !CLIENT_AUDIT_ACTIONS.has(aksi)) {
    return fail('Aksi audit tidak diizinkan.');
  }
  await writeAuditLog(gid, aksi, cleanText(payload?.detail, 200), headers, auditMetaFromSession(session));
  return ok('Aktivitas dicatat.');
}

/* ── Audit log deletion & cleanup (Super Admin only) ─────────────── */

export async function deleteAuditLogEntry(
  gid: string,
  payload: Payload,
  headers: FirestoreHeaders,
  _session?: VerifiedSessionClaims | null
) {
  const parsedId = parseDocId(payload?.idLog ?? payload?.id);
  if (parsedId.error || !parsedId.id) return fail(parsedId.error || 'ID log audit tidak valid.');
  const idLog = parsedId.id;

  const existing = await fsGet(`${col(gid, AUDIT_COLLECTION)}/${idLog}`, headers);
  if (!existing || (existing.groupId && existing.groupId !== gid)) {
    return fail('Entri log audit tidak ditemukan.');
  }

  await fsDelete(`${col(gid, AUDIT_COLLECTION)}/${idLog}`, headers);
  return ok('Entri log audit berhasil dihapus.', { deletedId: idLog });
}

export async function clearAuditLog(
  gid: string,
  payload: Payload,
  headers: FirestoreHeaders,
  session?: VerifiedSessionClaims | null
) {
  const mode = typeof payload?.mode === 'string' ? payload.mode.trim() : '';
  if (mode !== 'all' && mode !== 'older_than_30d') {
    return fail('Mode pembersihan log audit tidak valid.');
  }

  const docs = await fsListAll(col(gid, AUDIT_COLLECTION), headers);
  const cutoffMs = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const targets = docs.filter((doc) => {
    if (doc.fields?.groupId && doc.fields.groupId !== gid) return false;
    if (mode === 'older_than_30d') {
      const tsMs = Date.parse(String(doc.fields?.Timestamp || ''));
      return Number.isFinite(tsMs) && tsMs < cutoffMs;
    }
    return true;
  });

  if (targets.length === 0) {
    return fail(
      mode === 'older_than_30d'
        ? 'Tidak ada log audit yang lebih lama dari 30 hari.'
        : 'Log audit sudah kosong.'
    );
  }

  const BATCH_SIZE = 450;
  let deletedCount = 0;
  let batchError: unknown = null;
  try {
    for (let i = 0; i < targets.length; i += BATCH_SIZE) {
      const chunk = targets.slice(i, i + BATCH_SIZE);
      await fsCommit(chunk.map((doc) => ({ delete: doc.name })), headers);
      deletedCount += chunk.length;
    }
  } catch (err) {
    batchError = err;
  } finally {
    if (deletedCount > 0) {
      const scopeLabel = mode === 'older_than_30d' ? 'lebih dari 30 hari' : 'seluruh riwayat';
      const detail = batchError
        ? `${deletedCount} dari ${targets.length} entri log audit dibersihkan (${scopeLabel} · sebagian terhenti)`
        : `${deletedCount} entri log audit dibersihkan (${scopeLabel})`;
      await writeAuditLog(gid, 'BERSIHKAN_AUDIT', detail, headers, auditMetaFromSession(session));
    }
  }
  if (batchError) throw batchError;
  return ok(`${deletedCount} entri log audit berhasil dibersihkan.`, { deleted: deletedCount, mode });
}
