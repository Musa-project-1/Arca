//! Native Google Super Admin loopback bridge.
//!
//! Binds an ephemeral IPv4 loopback listener (`127.0.0.1:0`), opens the official
//! Finkas Web `/native-auth` page with `{port, state}` (256-bit CSPRNG hex),
//! receives the Google OAuth access token via a local HTTP `POST /callback`
//! body (never via URL query string), verifies `state` in constant time, and
//! closes the listener immediately.

use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::time::{Duration, Instant};

use finkas_core::mutations::{constant_time_eq, generate_hex_nonce};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

const MAX_HTTP_BYTES: usize = 16 * 1024;
const MAX_INVALID_CONNECTIONS: usize = 16;
const LOGIN_TIMEOUT: Duration = Duration::from_secs(120);
const POLL_SLICE: Duration = Duration::from_millis(150);

pub struct GoogleLoopbackSession {
    pub auth_url: String,
    pub cancel: Arc<AtomicBool>,
    port: u16,
    state: String,
    listener: TcpListener,
}

impl GoogleLoopbackSession {
    pub async fn bind(origin: &str, cancel: Arc<AtomicBool>) -> Result<Self, String> {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| format!("Gagal membuka port lokal untuk login Google: {e}"))?;
        let port = listener
            .local_addr()
            .map_err(|e| format!("Gagal membaca port lokal: {e}"))?
            .port();
        let state = generate_hex_nonce(32)?;
        let base = origin.trim_end_matches('/');
        let auth_url = format!("{base}/native-auth?port={port}&state={state}");
        Ok(Self {
            auth_url,
            cancel,
            port,
            state,
            listener,
        })
    }

    pub async fn wait_for_token(self) -> Result<String, String> {
        let deadline = Instant::now() + LOGIN_TIMEOUT;
        let mut invalid_attempts: usize = 0;
        loop {
            if self.cancel.load(Ordering::SeqCst) {
                return Err("Login Google dibatalkan.".to_owned());
            }
            if Instant::now() >= deadline {
                return Err("Waktu tunggu login Google habis (2 menit). Silakan coba lagi.".to_owned());
            }
            match tokio::time::timeout(POLL_SLICE, self.listener.accept()).await {
                Err(_) => continue,
                Ok(Err(e)) => {
                    return Err(format!("Koneksi lokal login Google terputus: {e}"));
                }
                Ok(Ok((stream, _peer))) => {
                    if let Some(token) = handle_connection(stream, &self.state, self.port).await {
                        return Ok(token);
                    }
                    invalid_attempts += 1;
                    if invalid_attempts >= MAX_INVALID_CONNECTIONS {
                        return Err(
                            "Terlalu banyak permintaan lokal tidak valid. Silakan ulangi login Google."
                                .to_owned(),
                        );
                    }
                }
            }
        }
    }
}

async fn handle_connection(
    mut stream: TcpStream,
    expected_state: &str,
    expected_port: u16,
) -> Option<String> {
    let mut buf = Vec::with_capacity(2048);
    let mut chunk = [0u8; 1024];
    let read_deadline = Instant::now() + Duration::from_secs(2);
    let mut header_end: Option<usize> = None;
    let mut content_len: usize = 0;

    loop {
        if Instant::now() >= read_deadline || buf.len() >= MAX_HTTP_BYTES {
            break;
        }
        let n = match tokio::time::timeout(Duration::from_millis(500), stream.read(&mut chunk)).await
        {
            Ok(Ok(0)) => break,
            Ok(Ok(n)) => n,
            Ok(Err(_)) | Err(_) => break,
        };
        let remaining = MAX_HTTP_BYTES.saturating_sub(buf.len());
        buf.extend_from_slice(&chunk[..n.min(remaining)]);

        if header_end.is_none() {
            if let Some(pos) = find_header_end(&buf) {
                header_end = Some(pos);
                let head_preview = String::from_utf8_lossy(&buf[..pos]);
                content_len = match parse_unique_header(&head_preview, "content-length") {
                    HeaderLookup::Missing => 0,
                    HeaderLookup::Duplicate => {
                        let _ = write_html_response(
                            &mut stream,
                            "400 Bad Request",
                            "Header duplikat tidak diizinkan.",
                            false,
                        )
                        .await;
                        return None;
                    }
                    HeaderLookup::Value(v) => match v.parse::<usize>() {
                        Ok(len) => len.min(MAX_HTTP_BYTES),
                        Err(_) => {
                            let _ = write_html_response(
                                &mut stream,
                                "400 Bad Request",
                                "Header Content-Length tidak valid.",
                                false,
                            )
                            .await;
                            return None;
                        }
                    },
                };
            }
        }
        if let Some(end) = header_end {
            if buf.len() >= end + content_len {
                break;
            }
        }
    }

    let Some(end) = header_end else {
        let _ = write_html_response(&mut stream, "400 Bad Request", "Permintaan tidak valid.", false).await;
        return None;
    };

    let head = String::from_utf8_lossy(&buf[..end]);
    let request_line = head.lines().next().unwrap_or_default();
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or_default();
    let path = parts.next().unwrap_or_default();
    let clean_path = path.split('?').next().unwrap_or(path);

    if method != "POST" || clean_path != "/callback" {
        let _ = write_html_response(
            &mut stream,
            "404 Not Found",
            "Endpoint autentikasi lokal tidak ditemukan.",
            false,
        )
        .await;
        return None;
    }

    let expected_ip_host = format!("127.0.0.1:{expected_port}");
    let expected_name_host = format!("localhost:{expected_port}");
    match parse_unique_header(&head, "host") {
        HeaderLookup::Value(host) => {
            let h = host.to_ascii_lowercase();
            if h != expected_ip_host && h != expected_name_host {
                let _ = write_html_response(
                    &mut stream,
                    "400 Bad Request",
                    "Host lokal tidak valid.",
                    false,
                )
                .await;
                return None;
            }
        }
        HeaderLookup::Missing | HeaderLookup::Duplicate => {
            let _ = write_html_response(
                &mut stream,
                "400 Bad Request",
                "Header Host tidak valid atau duplikat.",
                false,
            )
            .await;
            return None;
        }
    }

    match parse_unique_header(&head, "content-type") {
        HeaderLookup::Value(ct) => {
            let ct_lower = ct.to_ascii_lowercase();
            if !ct_lower.starts_with("application/x-www-form-urlencoded") {
                let _ = write_html_response(
                    &mut stream,
                    "415 Unsupported Media Type",
                    "Format permintaan tidak didukung.",
                    false,
                )
                .await;
                return None;
            }
        }
        HeaderLookup::Missing | HeaderLookup::Duplicate => {
            let _ = write_html_response(
                &mut stream,
                "415 Unsupported Media Type",
                "Header Content-Type tidak valid atau duplikat.",
                false,
            )
            .await;
            return None;
        }
    }

    let body_end = (end + content_len).min(buf.len());
    let body_str = String::from_utf8_lossy(&buf[end..body_end]);
    let (token, state) = parse_form_token_and_state(&body_str);

    if !constant_time_eq(state.as_bytes(), expected_state.as_bytes()) {
        let _ = write_html_response(
            &mut stream,
            "400 Bad Request",
            "Token keamanan (state) tidak cocok. Tutup tab ini dan ulangi dari Arca Native.",
            false,
        )
        .await;
        return None;
    }

    if !is_valid_google_token(&token) {
        let _ = write_html_response(
            &mut stream,
            "400 Bad Request",
            "Token Google tidak valid. Silakan ulangi login dari Arca Native.",
            false,
        )
        .await;
        return None;
    }

    let _ = write_html_response(
        &mut stream,
        "200 OK",
        "Autentikasi Google diterima. Silakan kembali ke aplikasi Arca untuk menyelesaikan login.",
        true,
    )
    .await;
    Some(token)
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4)
        .position(|w| w == b"\r\n\r\n")
        .map(|i| i + 4)
}

enum HeaderLookup<'a> {
    Missing,
    Value(&'a str),
    Duplicate,
}

fn parse_unique_header<'a>(head: &'a str, target: &str) -> HeaderLookup<'a> {
    let mut found: Option<&'a str> = None;
    for line in head.lines().skip(1) {
        let Some((name, val)) = line.split_once(':') else {
            continue;
        };
        if name.trim().eq_ignore_ascii_case(target) {
            if found.is_some() {
                return HeaderLookup::Duplicate;
            }
            found = Some(val.trim());
        }
    }
    match found {
        Some(v) => HeaderLookup::Value(v),
        None => HeaderLookup::Missing,
    }
}

fn is_valid_google_token(token: &str) -> bool {
    !token.is_empty()
        && token.len() <= 4096
        && token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

fn percent_decode_form(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' if i + 2 < bytes.len() => {
                if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                    if let Ok(val) = u8::from_str_radix(hex, 16) {
                        out.push(val);
                        i += 3;
                        continue;
                    }
                }
                out.push(b'%');
                i += 1;
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub(crate) fn parse_form_token_and_state(body: &str) -> (String, String) {
    let mut token = String::new();
    let mut state = String::new();
    for pair in body.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            let key = percent_decode_form(k);
            let val = percent_decode_form(v);
            match key.as_str() {
                "token" => token = val.trim().to_owned(),
                "state" => state = val.trim().to_ascii_lowercase(),
                _ => {}
            }
        }
    }
    (token, state)
}

async fn write_html_response(
    stream: &mut TcpStream,
    status: &str,
    message: &str,
    success: bool,
) -> std::io::Result<()> {
    let tone_class = if success { "is-ok" } else { "is-err" };
    let title = if success {
        "Otorisasi diterima"
    } else {
        "Autentikasi tidak valid"
    };
    let icon = if success {
        "<svg width=\"18\" height=\"18\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.4\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M20 6 9 17l-5-5\"/></svg>"
    } else {
        "<svg width=\"18\" height=\"18\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.4\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M18 6 6 18\"/><path d=\"m6 6 12 12\"/></svg>"
    };
    let body = format!(
        "<!DOCTYPE html><html lang=\"id\"><head><meta charset=\"UTF-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1,viewport-fit=cover\"><meta name=\"color-scheme\" content=\"light dark\"><title>{title} — Arca</title><style>:root{{color-scheme:light dark;--bg:#eaeff5;--sf:#ffffff;--bd:#d5dfec;--tx:#0f172a;--mu:#475569;--ok-bg:#ecfdf5;--ok-fg:#065f46;--ok-bd:#a7f3d0;--er-bg:#fff1f2;--er-fg:#9f1239;--er-bd:#fecdd3}}@media(prefers-color-scheme:dark){{:root{{--bg:#0b111e;--sf:#111827;--bd:#1f2b3e;--tx:#f1f5f9;--mu:#94a3b8;--ok-bg:#0e261f;--ok-fg:#6ee7b7;--ok-bd:#1b4d3e;--er-bg:#2a1219;--er-fg:#fda4af;--er-bd:#5c1f2e}}}}*{{box-sizing:border-box}}body{{margin:0;min-height:100dvh;display:flex;align-items:center;justify-content:center;background:var(--bg);color:var(--tx);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;padding:max(24px,env(safe-area-inset-top,0px)) 16px max(24px,env(safe-area-inset-bottom,0px))}}main{{max-width:380px;width:100%;background:var(--sf);border:1px solid var(--bd);border-radius:14px;padding:24px}}div.row{{display:flex;align-items:center;gap:12px;margin-bottom:12px}}span.mark{{width:34px;height:34px;border-radius:9px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;border:1px solid transparent}}.is-ok span.mark{{background:var(--ok-bg);color:var(--ok-fg);border-color:var(--ok-bd)}}.is-err span.mark{{background:var(--er-bg);color:var(--er-fg);border-color:var(--er-bd)}}h1{{font-size:18px;font-weight:700;letter-spacing:-.02em;margin:0;text-wrap:balance}}p{{font-size:13.5px;line-height:1.55;color:var(--mu);margin:0;text-wrap:pretty}}@media(forced-colors:active){{main,span.mark{{border:1px solid CanvasText}}}}</style></head><body><main class=\"{tone_class}\"><div class=\"row\"><span class=\"mark\">{icon}</span><h1>{title}</h1></div><p>{message}</p></main></body></html>"
    );
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(response.as_bytes()).await?;
    stream.flush().await?;
    let _ = stream.shutdown().await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_form_urlencoded_token_and_state() {
        let (tok, st) = parse_form_token_and_state(
            "token=ya29.abc-123_XYZ%2E456&state=0123456789abcdef0123456789abcdef",
        );
        assert_eq!(tok, "ya29.abc-123_XYZ.456");
        assert_eq!(st, "0123456789abcdef0123456789abcdef");
        assert!(is_valid_google_token(&tok));
        assert!(!is_valid_google_token("bad token with spaces"));
    }

    #[tokio::test]
    async fn loopback_accepts_valid_post_and_ignores_invalid_state() {
        let cancel = Arc::new(AtomicBool::new(false));
        let session = GoogleLoopbackSession::bind("https://finkas.vercel.app", cancel)
            .await
            .unwrap();
        let port = session.listener.local_addr().unwrap().port();
        let state = session.state.clone();
        assert!(session
            .auth_url
            .starts_with(&format!("https://finkas.vercel.app/native-auth?port={port}&state=")));

        assert!(finkas_core::external_url::validate_external_url(
            &session.auth_url,
            "https://finkas.vercel.app",
        ).is_ok());

        let waiter = tokio::spawn(async move { session.wait_for_token().await });

        // First send a bad state — listener must reject and keep waiting.
        let mut s1 = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let bad_body = "token=ya29.bad&state=0000";
        let req1 = format!(
            "POST /callback HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: {}\r\n\r\n{bad_body}",
            bad_body.len()
        );
        s1.write_all(req1.as_bytes()).await.unwrap();
        let mut resp1 = String::new();
        let _ = s1.read_to_string(&mut resp1).await;
        assert!(resp1.starts_with("HTTP/1.1 400"));

        // Missing Host must be rejected.
        let mut s_no_host = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let req_no_host = format!(
            "POST /callback HTTP/1.1\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: {}\r\n\r\n{bad_body}",
            bad_body.len()
        );
        s_no_host.write_all(req_no_host.as_bytes()).await.unwrap();
        let mut resp_no_host = String::new();
        let _ = s_no_host.read_to_string(&mut resp_no_host).await;
        assert!(resp_no_host.starts_with("HTTP/1.1 400"));

        // Missing Content-Type must be rejected with 415.
        let mut s_no_ct = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let req_no_ct = format!(
            "POST /callback HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Length: {}\r\n\r\n{bad_body}",
            bad_body.len()
        );
        s_no_ct.write_all(req_no_ct.as_bytes()).await.unwrap();
        let mut resp_no_ct = String::new();
        let _ = s_no_ct.read_to_string(&mut resp_no_ct).await;
        assert!(resp_no_ct.starts_with("HTTP/1.1 415"));

        // Duplicate Host header must be rejected.
        let mut s_dup = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let req_dup = format!(
            "POST /callback HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nHost: evil.example\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: {}\r\n\r\n{bad_body}",
            bad_body.len()
        );
        s_dup.write_all(req_dup.as_bytes()).await.unwrap();
        let mut resp_dup = String::new();
        let _ = s_dup.read_to_string(&mut resp_dup).await;
        assert!(resp_dup.starts_with("HTTP/1.1 400"));

        // Then send valid state + token.
        let mut s2 = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let ok_body = format!("token=ya29.valid_token_123&state={state}");
        let req2 = format!(
            "POST /callback HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: {}\r\n\r\n{ok_body}",
            ok_body.len()
        );
        s2.write_all(req2.as_bytes()).await.unwrap();
        let mut resp2 = String::new();
        let _ = s2.read_to_string(&mut resp2).await;
        assert!(resp2.starts_with("HTTP/1.1 200"));

        let received = waiter.await.unwrap().unwrap();
        assert_eq!(received, "ya29.valid_token_123");
    }

    #[tokio::test]
    async fn loopback_aborts_after_too_many_invalid_connections() {
        let cancel = Arc::new(AtomicBool::new(false));
        let session = GoogleLoopbackSession::bind("https://finkas.vercel.app", cancel)
            .await
            .unwrap();
        let port = session.listener.local_addr().unwrap().port();
        let waiter = tokio::spawn(async move { session.wait_for_token().await });

        for _ in 0..MAX_INVALID_CONNECTIONS {
            let mut s = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
            let req = format!("GET /nope HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n");
            s.write_all(req.as_bytes()).await.unwrap();
            let mut resp = String::new();
            let _ = s.read_to_string(&mut resp).await;
            assert!(resp.starts_with("HTTP/1.1 404"));
        }

        let err = waiter.await.unwrap().unwrap_err();
        assert!(err.contains("Terlalu banyak permintaan"));
    }
}
