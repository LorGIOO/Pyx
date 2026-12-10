//! Pyx as an MCP server: an AI assistant (Claude Desktop, Claude Code,
//! ChatGPT, Cursor, VS Code…) works inside the app — reads and edits the
//! documents, compiles, runs Python, reads Excel, looks at the PDF.
//!
//! Two doors, both to the SAME running Pyx:
//!   * HTTP on 127.0.0.1 («Streamable HTTP», the MCP transport for local
//!     servers): POST /mcp with JSON-RPC, answered with JSON. Only this
//!     computer can reach it, and every request must carry the token
//!     (Authorization: Bearer …) that Pyx shows in «Conectar IA». A request
//!     from a web page (an Origin that is not localhost) is refused, so a
//!     site cannot talk to it through the browser.
//!   * stdio: `Pyx --mcp-stdio` (what Claude Desktop launches) reads JSON-RPC
//!     lines on stdin and passes each one to the HTTP door; it never opens a
//!     window. Pyx must be open, with the server on.
//!
//! The tools live in the app's JavaScript (js/mcp/tools.js), where the
//! documents are: a call travels as the event «mcp:call» and comes back with
//! `mcp_reply`.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::Emitter;

static APP: OnceLock<tauri::AppHandle> = OnceLock::new();
static RUNNING: AtomicBool = AtomicBool::new(false);
static GENERATION: AtomicU64 = AtomicU64::new(0);
static NEXT_ID: AtomicU64 = AtomicU64::new(1);
static PENDING: OnceLock<Mutex<HashMap<u64, mpsc::Sender<Value>>>> = OnceLock::new();
static SETTINGS: Mutex<Option<(u16, String)>> = Mutex::new(None);
/// The app behind each session (its `clientInfo` at initialize): the name
/// the AI's cursor carries in the editor («Claude», «Cursor»…).
static CLIENTS: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();

fn clients() -> &'static Mutex<HashMap<String, String>> {
    CLIENTS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// What every assistant is told about Pyx when it connects.
const INSTRUCTIONS: &str = "Pyx es un editor LaTeX con celdas de Python tipo Jupyter (documentos .pltx) que compila a PDF; también lee Excel con \\hoja y \\celda. Trabajas DENTRO de la app, a la vez que la persona: tus cambios se ven al momento, con tu cursor y marcados para que los acepte o revierta. Forma de trabajar: 1) pyx_context: qué documento tiene abierto, la línea del cursor, el TEXTO SELECCIONADO, la celda y la sección donde está, los errores de la última compilación. 2) Antes de escribir Pyx por primera vez, pyx_guide (resumen; luego sintaxis o funciones si hace falta): reglas que evitan errores (imports en las celdas, raw strings, \\py evaluado al final). 3) Lee el documento entero con read_document para entender el contexto, y cambia SOLO lo que se pide con edit_document (texto exacto); si te piden mejorar lo seleccionado, edita esas líneas y nada más. 4) Compila con compile y comprueba: get_problems, get_log (errors_only) y list_cells te dicen qué falló y dónde; señala con point_at y corrige. 5) pyx_app dice dónde están el manual, los ejemplos y la carpeta de configuración (ajustes, tema, plantillas, macros), que también puedes leer y, si te lo piden, editar. Responde en el idioma de la persona.";

const PROTOCOLS: &[&str] = &["2025-06-18", "2025-03-26", "2024-11-05"];

pub fn set_app(app: tauri::AppHandle) {
    let _ = APP.set(app);
}

fn pending() -> &'static Mutex<HashMap<u64, mpsc::Sender<Value>>> {
    PENDING.get_or_init(|| Mutex::new(HashMap::new()))
}

/// A new secret: 256 bits from the system's randomness (std's RandomState
/// seeds each hasher from the OS), as hex.
pub fn new_token() -> String {
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hasher};
    (0..4)
        .map(|i| {
            let mut h = RandomState::new().build_hasher();
            h.write_u64(i);
            format!("{:016x}", h.finish())
        })
        .collect()
}

/// Where the stdio door finds the running server.
fn door_file() -> std::path::PathBuf {
    crate::config::user_dir().join("mcp.json")
}

/// The tools, as the app last listed them: the stdio door answers
/// tools/list with them while Pyx is still closed, and opens Pyx at the first
/// call.
fn tools_file() -> std::path::PathBuf {
    crate::config::user_dir().join("mcp-tools.json")
}

pub fn cache_tools(tools: Value) {
    let _ = std::fs::create_dir_all(crate::config::user_dir());
    let _ = std::fs::write(tools_file(), tools.to_string());
}

/// Start (or restart) the HTTP door on `port` with `token`.
pub fn start(port: u16, token: String) -> Result<u16, String> {
    stop();
    let listener = TcpListener::bind(("127.0.0.1", port)).map_err(|e| format!("No se pudo abrir el puerto {port}: {e}"))?;
    let port = listener.local_addr().map(|a| a.port()).unwrap_or(port);
    *SETTINGS.lock().unwrap() = Some((port, token.clone()));
    RUNNING.store(true, Ordering::SeqCst);
    let gen = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    let _ = std::fs::create_dir_all(crate::config::user_dir());
    let _ = std::fs::write(door_file(), json!({ "port": port, "token": token }).to_string());
    listener.set_nonblocking(true).ok();
    std::thread::spawn(move || {
        while RUNNING.load(Ordering::SeqCst) && GENERATION.load(Ordering::SeqCst) == gen {
            match listener.accept() {
                Ok((stream, _)) => {
                    let token = token.clone();
                    std::thread::spawn(move || {
                        let _ = stream.set_nonblocking(false);
                        let _ = handle(stream, &token);
                    });
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(60)),
                Err(_) => std::thread::sleep(Duration::from_millis(200)),
            }
        }
    });
    Ok(port)
}

pub fn stop() {
    RUNNING.store(false, Ordering::SeqCst);
    GENERATION.fetch_add(1, Ordering::SeqCst);
    *SETTINGS.lock().unwrap() = None;
    let _ = std::fs::remove_file(door_file());
}

pub fn status() -> Value {
    match SETTINGS.lock().unwrap().as_ref() {
        Some((port, _)) if RUNNING.load(Ordering::SeqCst) => json!({ "running": true, "port": port, "url": format!("http://127.0.0.1:{port}/mcp") }),
        _ => json!({ "running": false }),
    }
}

/// The answer of a tool call from the app (js/mcp/tools.js).
pub fn reply(id: u64, result: Value) {
    if let Some(tx) = pending().lock().unwrap().remove(&id) {
        let _ = tx.send(result);
    }
}

/// Ask the app to run `method` (tools/list or tools/call) and wait for it.
fn ask_app(method: &str, params: Value, client: &str) -> Result<Value, String> {
    let app = APP.get().ok_or("Pyx no está listo")?;
    let id = NEXT_ID.fetch_add(1, Ordering::SeqCst);
    let (tx, rx) = mpsc::channel();
    pending().lock().unwrap().insert(id, tx);
    app.emit_to("main", "mcp:call", json!({ "id": id, "method": method, "params": params, "client": client })).map_err(|e| e.to_string())?;
    let r = rx.recv_timeout(Duration::from_secs(300));
    pending().lock().unwrap().remove(&id);
    r.map_err(|_| "Pyx no respondió a tiempo (5 min).".to_string())
}

/// One JSON-RPC message → its answer (None for a notification).
#[allow(dead_code)]
pub fn dispatch(msg: &Value) -> Option<Value> {
    dispatch_in(msg, "")
}

/// The same, knowing the session (so a tool call carries its app's name).
pub fn dispatch_in(msg: &Value, session: &str) -> Option<Value> {
    let id = msg.get("id").cloned();
    let method = msg.get("method").and_then(|m| m.as_str()).unwrap_or("");
    let params = msg.get("params").cloned().unwrap_or(json!({}));
    id.as_ref()?;
    let result: Result<Value, (i64, String)> = match method {
        "initialize" => {
            let info = params.get("clientInfo");
            let name = info.and_then(|i| i.get("title").or_else(|| i.get("name"))).and_then(|n| n.as_str()).unwrap_or("IA");
            if !session.is_empty() {
                clients().lock().unwrap().insert(session.to_string(), client_label(name));
            }
            let asked = params.get("protocolVersion").and_then(|v| v.as_str()).unwrap_or(PROTOCOLS[0]);
            let version = if PROTOCOLS.contains(&asked) { asked } else { PROTOCOLS[0] };
            Ok(json!({
                "protocolVersion": version,
                "capabilities": { "tools": { "listChanged": false } },
                "serverInfo": { "name": "pyx", "title": "Pyx", "version": env!("CARGO_PKG_VERSION") },
                "instructions": INSTRUCTIONS
            }))
        }
        "ping" => Ok(json!({})),
        "tools/list" => ask_app("tools/list", params, "").map_err(|e| (-32603, e)),
        "tools/call" => {
            let who = clients().lock().unwrap().get(session).cloned().unwrap_or_else(|| "IA".into());
            ask_app("tools/call", params, &who).map_err(|e| (-32603, e))
        }
        "resources/list" => Ok(json!({ "resources": [] })),
        "prompts/list" => Ok(json!({ "prompts": [] })),
        _ => Err((-32601, format!("Método desconocido: {method}"))),
    };
    Some(match result {
        Ok(r) => json!({ "jsonrpc": "2.0", "id": id, "result": r }),
        Err((code, m)) => json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": m } }),
    })
}

/// A short, recognisable name for the app («claude-ai» → «Claude»).
pub fn client_label(raw: &str) -> String {
    let l = raw.to_ascii_lowercase();
    let known = [
        ("claude-code", "Claude Code"), ("claude code", "Claude Code"), ("claude", "Claude"), ("codex", "Codex"),
        ("chatgpt", "ChatGPT"), ("openai", "ChatGPT"), ("gemini", "Gemini"), ("cursor", "Cursor"),
        ("visual studio code", "Copilot"), ("vscode", "Copilot"), ("copilot", "Copilot"), ("windsurf", "Windsurf"),
        ("lm studio", "LM Studio"), ("lmstudio", "LM Studio"), ("jan", "Jan"), ("anythingllm", "AnythingLLM"),
    ];
    for (k, v) in known {
        if l.contains(k) {
            return v.to_string();
        }
    }
    let t: String = raw.chars().take(24).collect();
    if t.trim().is_empty() { "IA".into() } else { t }
}

fn respond(s: &mut TcpStream, code: u16, reason: &str, body: &str, extra: &str) -> std::io::Result<()> {
    write!(s, "HTTP/1.1 {code} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n{extra}\r\n{body}", body.len())?;
    s.flush()
}

/// Is `origin` this computer (or absent)? A page on the internet must not
/// reach the server through the user's browser (DNS rebinding).
pub fn origin_ok(origin: Option<&str>) -> bool {
    let Some(o) = origin else { return true };
    let o = o.trim().to_ascii_lowercase();
    if o == "null" {
        return true;
    }
    let Some((scheme, rest)) = o.split_once("://") else { return false };
    // the host exactly: up to the port or the path
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host = if let Some(h) = host.strip_prefix('[') { h.split(']').next().unwrap_or("") } else { host.split(':').next().unwrap_or("") };
    match scheme {
        "tauri" => host == "localhost",
        "http" | "https" => matches!(host, "127.0.0.1" | "localhost" | "tauri.localhost" | "::1"),
        _ => false,
    }
}

fn handle(stream: TcpStream, token: &str) -> std::io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(30))).ok();
    let mut out = stream.try_clone()?;
    let mut r = BufReader::new(stream);
    let mut line = String::new();
    r.read_line(&mut line)?;
    let mut parts = line.split_whitespace();
    let method = parts.next().unwrap_or("").to_string();
    let path = parts.next().unwrap_or("").to_string();
    let mut headers: HashMap<String, String> = HashMap::new();
    loop {
        let mut h = String::new();
        if r.read_line(&mut h)? == 0 || h == "\r\n" || h == "\n" {
            break;
        }
        if let Some((k, v)) = h.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }
    if !origin_ok(headers.get("origin").map(|s| s.as_str())) {
        return respond(&mut out, 403, "Forbidden", r#"{"error":"origin"}"#, "");
    }
    if !path.starts_with("/mcp") {
        return respond(&mut out, 404, "Not Found", r#"{"error":"not found"}"#, "");
    }
    let auth = headers.get("authorization").cloned().unwrap_or_default();
    let given = auth.strip_prefix("Bearer ").or_else(|| auth.strip_prefix("bearer ")).unwrap_or("").trim();
    if given.is_empty() || !constant_eq(given.as_bytes(), token.as_bytes()) {
        return respond(&mut out, 401, "Unauthorized", r#"{"error":"Falta el token de Pyx (Authorization: Bearer …). Lo tienes en Pyx → Inicio → Conectar IA."}"#, "WWW-Authenticate: Bearer\r\n");
    }
    match method.as_str() {
        "GET" => return respond(&mut out, 405, "Method Not Allowed", "", "Allow: POST, DELETE\r\n"),
        "DELETE" => return respond(&mut out, 200, "OK", "", ""),
        "POST" => {}
        _ => return respond(&mut out, 405, "Method Not Allowed", "", "Allow: POST\r\n"),
    }
    let len: usize = headers.get("content-length").and_then(|v| v.parse().ok()).unwrap_or(0);
    if len > 32 * 1024 * 1024 {
        return respond(&mut out, 413, "Payload Too Large", "", "");
    }
    let mut body = vec![0u8; len];
    r.read_exact(&mut body)?;
    let Ok(msg) = serde_json::from_slice::<Value>(&body) else {
        return respond(&mut out, 400, "Bad Request", &json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": "JSON no válido" } }).to_string(), "");
    };
    let session = headers.get("mcp-session-id").cloned().unwrap_or_else(|| new_token()[..32].to_string());
    let extra = format!("Mcp-Session-Id: {session}\r\n");
    let answer = match &msg {
        Value::Array(list) => {
            let v: Vec<Value> = list.iter().filter_map(|m| dispatch_in(m, &session)).collect();
            if v.is_empty() { None } else { Some(Value::Array(v)) }
        }
        one => dispatch_in(one, &session),
    };
    match answer {
        Some(a) => respond(&mut out, 200, "OK", &a.to_string(), &extra),
        None => respond(&mut out, 202, "Accepted", "", &extra),
    }
}

fn constant_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/* ---------------- the stdio door (`Pyx --mcp-stdio`) ---------------- */

/// POST one message to the running server; the answer body ('' for 202).
fn post(port: u16, token: &str, session: &mut Option<String>, body: &str) -> Result<String, String> {
    let mut s = TcpStream::connect(("127.0.0.1", port)).map_err(|_| "Pyx no está abierto, o su servidor MCP está apagado (Pyx → Inicio → Conectar IA).".to_string())?;
    s.set_read_timeout(Some(Duration::from_secs(320))).ok();
    let sid = session.as_ref().map(|x| format!("Mcp-Session-Id: {x}\r\n")).unwrap_or_default();
    write!(s, "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nAccept: application/json, text/event-stream\r\nAuthorization: Bearer {token}\r\n{sid}Content-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).map_err(|e| e.to_string())?;
    let mut raw = Vec::new();
    s.read_to_end(&mut raw).map_err(|e| e.to_string())?;
    let text = String::from_utf8_lossy(&raw).to_string();
    let (head, rest) = text.split_once("\r\n\r\n").unwrap_or((&text, ""));
    for h in head.lines() {
        if let Some(v) = h.strip_prefix("Mcp-Session-Id:").or_else(|| h.strip_prefix("mcp-session-id:")) {
            *session = Some(v.trim().to_string());
        }
    }
    let status = head.split_whitespace().nth(1).unwrap_or("");
    if status == "401" {
        return Err("El token guardado no coincide: abre Pyx → Inicio → Conectar IA y vuelve a conectar la aplicación.".into());
    }
    Ok(rest.to_string())
}

fn read_door() -> Option<(u16, String)> {
    std::fs::read_to_string(door_file())
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .and_then(|v| Some((v.get("port")?.as_u64()? as u16, v.get("token")?.as_str()?.to_string())))
        .filter(|(port, _)| TcpStream::connect_timeout(&std::net::SocketAddr::from(([127, 0, 0, 1], *port)), Duration::from_millis(400)).is_ok())
}

/// Pyx closed when the assistant needs it: open it, and wait for its server.
fn open_pyx_and_wait() -> Option<(u16, String)> {
    let exe = std::env::current_exe().ok()?;
    let _ = std::process::Command::new(exe).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).spawn();
    for _ in 0..90 {
        std::thread::sleep(Duration::from_millis(500));
        if let Some(d) = read_door() {
            return Some(d);
        }
    }
    None
}

const CLOSED: &str = "Pyx no está abierto, o el conector de IA está desactivado en Pyx (Configuración → General).";

/// Run as the stdio door until stdin closes. Never opens a window of its own
/// (it opens Pyx when a tool is called and Pyx is closed).
pub fn stdio_bridge() {
    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout();
    let mut session: Option<String> = None;
    let mut last_init: Option<String> = None;
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let msg: Value = match serde_json::from_str(&line) {
            Ok(v) => v,
            Err(_) => continue,
        };
        let method = msg.get("method").and_then(|m| m.as_str()).unwrap_or("").to_string();
        let mut door = read_door();
        if door.is_none() && method == "tools/call" {
            door = open_pyx_and_wait();
        }
        // a new Pyx: its server has never seen this client
        if door.is_some() && session.is_none() && method != "initialize" {
            if let Some(init) = &last_init {
                if let Some((port, token)) = &door {
                    let _ = post(*port, token, &mut session, init);
                }
            }
        }
        if method == "initialize" {
            last_init = Some(line.clone());
        }
        let answer = match door {
            Some((port, token)) => post(port, &token, &mut session, &line),
            None => Err(CLOSED.to_string()),
        };
        match answer {
            Ok(body) if !body.trim().is_empty() => {
                let _ = writeln!(stdout, "{}", body.trim());
            }
            Ok(_) => {}
            Err(e) => {
                if let Some(id) = msg.get("id") {
                    // initialize must still succeed, or the client gives up
                    // before the user can open Pyx; the tools then say why
                    let ans = if msg.get("method").and_then(|m| m.as_str()) == Some("initialize") {
                        {
                        let asked = msg.pointer("/params/protocolVersion").and_then(|v| v.as_str()).unwrap_or(PROTOCOLS[0]);
                        let version = if PROTOCOLS.contains(&asked) { asked } else { PROTOCOLS[0] };
                        json!({ "jsonrpc": "2.0", "id": id, "result": { "protocolVersion": version, "capabilities": { "tools": { "listChanged": false } }, "serverInfo": { "name": "pyx", "title": "Pyx", "version": env!("CARGO_PKG_VERSION") }, "instructions": INSTRUCTIONS } })
                    }
                    } else if msg.get("method").and_then(|m| m.as_str()) == Some("tools/list") {
                        // the list Pyx gave last time: the assistant sees the tools, and
                        // the first call opens Pyx
                        let tools = std::fs::read_to_string(tools_file()).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).unwrap_or_else(|| json!([]));
                        json!({ "jsonrpc": "2.0", "id": id, "result": { "tools": tools } })
                    } else {
                        json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32000, "message": e } })
                    };
                    let _ = writeln!(stdout, "{ans}");
                }
            }
        }
        let _ = stdout.flush();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_this_computer_and_with_the_token() {
        assert!(origin_ok(None));
        assert!(origin_ok(Some("http://localhost:3000")));
        assert!(!origin_ok(Some("https://ejemplo.com")));
        assert!(!origin_ok(Some("http://127.0.0.1.ejemplo.com")));
        assert!(!origin_ok(Some("http://localhost.ejemplo.com:80")));
        assert!(origin_ok(Some("http://127.0.0.1:39327")));
        assert!(origin_ok(Some("http://[::1]:39327")));
        assert!(constant_eq(b"abc", b"abc"));
        assert!(!constant_eq(b"abc", b"abd"));
        let t = new_token();
        assert_eq!(t.len(), 64);
        assert_ne!(t, new_token());
    }

    #[test]
    fn initialize_and_unknown_methods() {
        let r = dispatch(&json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-03-26" } })).unwrap();
        assert_eq!(r["result"]["protocolVersion"], "2025-03-26");
        assert_eq!(r["result"]["serverInfo"]["name"], "pyx");
        assert!(dispatch(&json!({ "jsonrpc": "2.0", "method": "notifications/initialized" })).is_none());
        let e = dispatch(&json!({ "jsonrpc": "2.0", "id": 2, "method": "nada" })).unwrap();
        assert_eq!(e["error"]["code"], -32601);
    }

    fn raw(port: u16, req: &str) -> String {
        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        s.write_all(req.as_bytes()).unwrap();
        let mut out = String::new();
        s.read_to_string(&mut out).unwrap();
        out
    }

    #[test]
    fn the_http_door_asks_for_the_token_and_refuses_web_pages() {
        let port = start(0, "secreto".into()).unwrap();
        let body = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}"#;
        let no = raw(port, &format!("POST /mcp HTTP/1.1\r\nContent-Length: {}\r\n\r\n{body}", body.len()));
        assert!(no.starts_with("HTTP/1.1 401"), "{no}");
        let web = raw(port, &format!("POST /mcp HTTP/1.1\r\nOrigin: https://ejemplo.com\r\nAuthorization: Bearer secreto\r\nContent-Length: {}\r\n\r\n{body}", body.len()));
        assert!(web.starts_with("HTTP/1.1 403"), "{web}");
        let ok = raw(port, &format!("POST /mcp HTTP/1.1\r\nAuthorization: Bearer secreto\r\nContent-Length: {}\r\n\r\n{body}", body.len()));
        assert!(ok.starts_with("HTTP/1.1 200"), "{ok}");
        assert!(ok.contains("Mcp-Session-Id:") && ok.contains("\"serverInfo\""), "{ok}");
        let note = r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#;
        let acc = raw(port, &format!("POST /mcp HTTP/1.1\r\nAuthorization: Bearer secreto\r\nContent-Length: {}\r\n\r\n{note}", note.len()));
        assert!(acc.starts_with("HTTP/1.1 202"), "{acc}");
        stop();
    }
}
