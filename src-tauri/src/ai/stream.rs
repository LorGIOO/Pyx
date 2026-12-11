//! Streaming HTTP for the chat panel.

use super::*;

/* ---------------- streaming HTTP for the chat ---------------- */

pub(crate) static APP: OnceLock<tauri::AppHandle> = OnceLock::new();
pub(crate) static OPEN: OnceLock<Mutex<HashMap<u64, TcpStream>>> = OnceLock::new();

pub fn set_app(app: tauri::AppHandle) {
    let _ = APP.set(app);
}
pub(crate) fn open_streams() -> &'static Mutex<HashMap<u64, TcpStream>> {
    OPEN.get_or_init(|| Mutex::new(HashMap::new()))
}

/// POST `body` to an http:// URL in the background. Server-sent events come
/// as «ai:chunk» {id, data} (one per `data:` line); the end as «ai:done»
/// {id, status, body?, error?}.
pub fn http_stream(id: u64, url: String, headers: HashMap<String, String>, body: String) -> Result<(), String> {
    let app = APP.get().ok_or("Pyx no está listo")?.clone();
    let (host, port, path) = split_url(&url)?;
    std::thread::spawn(move || {
        let res = (|| -> Result<(u16, String), String> {
            let mut s = connect_to(&host, port, Duration::from_secs(5)).map_err(|e| format!("No se pudo conectar con {host}:{port} ({e}). ¿Está el servidor en marcha?"))?;
            if let Ok(c) = s.try_clone() {
                open_streams().lock().unwrap().insert(id, c);
            }
            s.set_read_timeout(Some(Duration::from_secs(600))).ok();
            let mut extra = String::new();
            for (k, v) in &headers {
                if !k.contains(['\r', '\n']) && !v.contains(['\r', '\n']) {
                    extra.push_str(&format!("{k}: {v}\r\n"));
                }
            }
            write!(s, "POST {path} HTTP/1.1\r\nHost: {host}:{port}\r\nContent-Type: application/json\r\nAccept: text/event-stream, application/json\r\n{extra}Content-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).map_err(|e| e.to_string())?;
            let mut r = BufReader::new(s);
            let (status, h) = read_head(&mut r)?;
            let sse = h.get("content-type").map(|v| v.contains("event-stream")).unwrap_or(false);
            let mut whole = Vec::new();
            let mut pending: Vec<u8> = Vec::new();
            read_body(&mut r, &h, |b| {
                if sse && status < 300 {
                    pending.extend_from_slice(b);
                    while let Some(i) = pending.iter().position(|&c| c == b'\n') {
                        let line: Vec<u8> = pending.drain(..=i).collect();
                        let line = String::from_utf8_lossy(&line).trim().to_string();
                        if let Some(d) = line.strip_prefix("data:") {
                            let _ = app.emit_to("main", "ai:chunk", json!({ "id": id, "data": d.trim() }));
                        }
                    }
                } else {
                    whole.extend_from_slice(b);
                }
                whole.len() < 32 * 1024 * 1024
            })?;
            Ok((status, String::from_utf8_lossy(&whole).to_string()))
        })();
        open_streams().lock().unwrap().remove(&id);
        let _ = match res {
            Ok((status, body)) => app.emit_to("main", "ai:done", json!({ "id": id, "status": status, "body": body })),
            Err(e) => app.emit_to("main", "ai:done", json!({ "id": id, "status": 0, "error": e })),
        };
    });
    Ok(())
}

/// Stop a request (the «Detener» button of the chat).
pub fn http_cancel(id: u64) {
    if let Some(s) = open_streams().lock().unwrap().remove(&id) {
        let _ = s.shutdown(Shutdown::Both);
    }
}
