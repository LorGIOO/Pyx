//! HTTP to the language models: local servers and the providers on the internet.

use super::*;

pub(crate) static APP: OnceLock<tauri::AppHandle> = OnceLock::new();
/// The requests in flight; dropping one closes its connection, and the server
/// stops writing.
static FLYING: Mutex<Option<HashMap<u64, tauri::async_runtime::JoinHandle<()>>>> = Mutex::new(None);

pub fn set_app(app: tauri::AppHandle) {
    let _ = APP.set(app);
}

/// The client for an address. A local server is never behind the system's proxy.
pub(crate) fn client(url: &str) -> &'static reqwest::Client {
    static CLIENTS: OnceLock<[reqwest::Client; 2]> = OnceLock::new();
    let all = CLIENTS.get_or_init(|| {
        let new = || reqwest::Client::builder().connect_timeout(Duration::from_secs(10));
        [new().no_proxy().build().unwrap_or_default(), new().build().unwrap_or_default()]
    });
    &all[usize::from(url.starts_with("https:"))]
}

/// A failed request in words.
pub(crate) fn why(e: &reqwest::Error, url: &str) -> String {
    let host = reqwest::Url::parse(url).ok().and_then(|u| u.host_str().map(|h| format!("{h}:{}", u.port_or_known_default().unwrap_or(0)))).unwrap_or_else(|| url.into());
    if e.is_connect() || e.is_timeout() {
        format!("No se pudo conectar con {host}. ¿Está el servidor en marcha?")
    } else if e.is_builder() {
        format!("La dirección «{url}» no es válida.")
    } else {
        format!("Se cortó la conexión con {host} ({e}).")
    }
}

/// POST `body` and hand over the answer: `each` gets every line of a streamed
/// one; any other comes back whole.
pub(crate) async fn post(url: &str, headers: &HashMap<String, String>, body: String, mut each: impl FnMut(&str)) -> Result<(u16, String), reqwest::Error> {
    let mut req = client(url).post(url).header("Content-Type", "application/json");
    for (k, v) in headers {
        req = req.header(k, v);
    }
    let mut res = req.body(body).send().await?;
    let status = res.status().as_u16();
    let kind = res.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    if status >= 300 || !(kind.contains("event-stream") || kind.contains("ndjson")) {
        return Ok((status, res.text().await?));
    }
    let mut pending: Vec<u8> = vec![];
    while let Some(piece) = res.chunk().await? {
        pending.extend_from_slice(&piece);
        // up to the last whole line: a character cut in two waits for the rest
        if let Some(end) = pending.iter().rposition(|&c| c == b'\n') {
            let whole: Vec<u8> = pending.drain(..=end).collect();
            String::from_utf8_lossy(&whole).lines().filter(|l| !l.trim().is_empty()).for_each(&mut each);
        }
    }
    each(&String::from_utf8_lossy(&pending));
    Ok((status, String::new()))
}

/// `post` in the background. The lines come as «ai:chunk» {id, data}; the end
/// as «ai:done» {id, status, body} or {id, error}.
pub fn http_stream(id: u64, url: String, headers: HashMap<String, String>, body: String) -> Result<(), String> {
    let app = APP.get().ok_or("Pyx no está listo")?.clone();
    let mut flying = FLYING.lock().unwrap();
    let task = tauri::async_runtime::spawn(async move {
        let res = post(&url, &headers, body, |line| {
            let _ = app.emit_to("main", "ai:chunk", json!({ "id": id, "data": line }));
        })
        .await;
        let end = match res {
            Ok((status, body)) => json!({ "id": id, "status": status, "body": body }),
            Err(e) => json!({ "id": id, "error": why(&e, &url) }),
        };
        let _ = app.emit_to("main", "ai:done", end);
        http_cancel(id);
    });
    flying.get_or_insert_with(HashMap::new).insert(id, task);
    Ok(())
}

/// Stop a request (the «Detener» button of the chat), or forget it once done.
pub fn http_cancel(id: u64) {
    if let Some(task) = FLYING.lock().unwrap().as_mut().and_then(|f| f.remove(&id)) {
        task.abort();
    }
}
