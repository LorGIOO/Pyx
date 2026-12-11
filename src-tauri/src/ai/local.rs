//! Local AI services (Ollama, LM Studio…): finding, installing and starting them.

use super::*;

/* ---------------- local AI services ---------------- */

pub(crate) const LOCAL: &[(&str, &str, u16)] = &[
    ("ollama", "Ollama", 11434),
    ("lmstudio", "LM Studio", 1234),
    ("jan", "Jan", 1337),
    ("gpt4all", "GPT4All", 4891),
    ("koboldcpp", "KoboldCpp", 5001),
    ("textgen", "text-generation-webui", 5000),
    ("vllm", "vLLM", 8000),
    ("llamacpp", "llama.cpp · LocalAI · llamafile", 8080),
    ("litellm", "LiteLLM", 4000),
    ("msty", "Msty", 10000),
];

/// The parts of an http:// URL: host, port, path.
pub(crate) fn split_url(url: &str) -> Result<(String, u16, String), String> {
    let rest = url.strip_prefix("http://").ok_or("Solo http:// (para https, Pyx usa la conexión del sistema).")?;
    let (hostport, path) = match rest.find('/') {
        Some(i) => (&rest[..i], rest[i..].to_string()),
        None => (rest, "/".to_string()),
    };
    let (host, port) = if let Some(h) = hostport.strip_prefix('[') {
        let (h, p) = h.split_once(']').ok_or("URL no válida")?;
        (h.to_string(), p.trim_start_matches(':').parse().unwrap_or(80))
    } else {
        match hostport.rsplit_once(':') {
            Some((h, p)) => (h.to_string(), p.parse().map_err(|_| "Puerto no válido")?),
            None => (hostport.to_string(), 80),
        }
    };
    Ok((host, port, path))
}

pub(crate) fn connect_to(host: &str, port: u16, timeout: Duration) -> Result<TcpStream, String> {
    let addrs: Vec<_> = (host, port).to_socket_addrs().map_err(|e| e.to_string())?.collect();
    let mut last = String::from("sin dirección");
    for a in addrs {
        match TcpStream::connect_timeout(&a, timeout) {
            Ok(s) => return Ok(s),
            Err(e) => last = e.to_string(),
        }
    }
    Err(last)
}

/// A small GET (for /v1/models), with timeouts: (status, body).
pub(crate) fn get(url: &str, timeout: Duration) -> Result<(u16, String), String> {
    let (host, port, path) = split_url(url)?;
    let mut s = connect_to(&host, port, timeout)?;
    s.set_read_timeout(Some(timeout * 3)).ok();
    write!(s, "GET {path} HTTP/1.1\r\nHost: {host}:{port}\r\nAccept: application/json\r\nConnection: close\r\n\r\n").map_err(|e| e.to_string())?;
    let mut r = BufReader::new(s);
    let (status, headers) = read_head(&mut r)?;
    let mut body = Vec::new();
    read_body(&mut r, &headers, |b| {
        body.extend_from_slice(b);
        body.len() < 4 * 1024 * 1024
    })?;
    Ok((status, String::from_utf8_lossy(&body).to_string()))
}

pub(crate) fn read_head<R: BufRead>(r: &mut R) -> Result<(u16, HashMap<String, String>), String> {
    let mut line = String::new();
    r.read_line(&mut line).map_err(|e| e.to_string())?;
    let status: u16 = line.split_whitespace().nth(1).and_then(|s| s.parse().ok()).ok_or("Respuesta HTTP no válida")?;
    let mut headers = HashMap::new();
    loop {
        let mut h = String::new();
        if r.read_line(&mut h).map_err(|e| e.to_string())? == 0 || h == "\r\n" || h == "\n" {
            break;
        }
        if let Some((k, v)) = h.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }
    Ok((status, headers))
}

/// The body, piece by piece (chunked, with a length, or to the end):
/// `each` returns false to stop.
pub(crate) fn read_body<R: BufRead>(r: &mut R, headers: &HashMap<String, String>, mut each: impl FnMut(&[u8]) -> bool) -> Result<(), String> {
    let chunked = headers.get("transfer-encoding").map(|v| v.to_ascii_lowercase().contains("chunked")).unwrap_or(false);
    if chunked {
        loop {
            let mut size = String::new();
            if r.read_line(&mut size).map_err(|e| e.to_string())? == 0 {
                return Ok(());
            }
            let n = usize::from_str_radix(size.trim().split(';').next().unwrap_or("0"), 16).unwrap_or(0);
            if n == 0 {
                return Ok(());
            }
            let mut buf = vec![0u8; n];
            r.read_exact(&mut buf).map_err(|e| e.to_string())?;
            let mut crlf = [0u8; 2];
            let _ = r.read_exact(&mut crlf);
            if !each(&buf) {
                return Ok(());
            }
        }
    } else if let Some(len) = headers.get("content-length").and_then(|v| v.parse::<usize>().ok()) {
        let mut left = len;
        let mut buf = [0u8; 16384];
        while left > 0 {
            let n = r.read(&mut buf[..left.min(16384)]).map_err(|e| e.to_string())?;
            if n == 0 || !each(&buf[..n]) {
                break;
            }
            left -= n;
        }
        Ok(())
    } else {
        let mut buf = [0u8; 16384];
        loop {
            let n = r.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 || !each(&buf[..n]) {
                return Ok(());
            }
        }
    }
}

pub(crate) fn model_ids(body: &str) -> Vec<String> {
    let Ok(v) = serde_json::from_str::<Value>(body) else { return vec![] };
    let list = v.get("data").or_else(|| v.get("models")).and_then(|x| x.as_array()).cloned().unwrap_or_default();
    list.iter()
        .filter_map(|m| m.get("id").or_else(|| m.get("name")).or_else(|| m.get("model")).and_then(|x| x.as_str()).map(String::from))
        .collect()
}

/// The models a local server offers, or None if nothing answers there.
pub(crate) fn probe_base(base: &str) -> Option<Vec<String>> {
    let t = Duration::from_millis(500);
    if let Ok((200, body)) = get(&format!("{base}/models"), t) {
        let ids = model_ids(&body);
        if serde_json::from_str::<Value>(&body).map(|v| v.get("data").is_some() || v.get("models").is_some()).unwrap_or(false) {
            return Some(ids);
        }
    }
    None
}

/// Local AI services answering now on this computer (in parallel, ~0.5 s).
pub fn probe_local(extra: Vec<String>) -> Value {
    let mut handles = vec![];
    for (id, name, port) in LOCAL {
        let base = format!("http://127.0.0.1:{port}/v1");
        handles.push(std::thread::spawn(move || {
            let mut models = probe_base(&base);
            // Ollama without its OpenAI door: its own list
            if models.is_none() && *id == "ollama" {
                if let Ok((200, body)) = get(&format!("http://127.0.0.1:{port}/api/tags"), Duration::from_millis(500)) {
                    models = Some(model_ids(&body));
                }
            }
            models.map(|m| json!({ "id": id, "name": name, "base": base, "models": m }))
        }));
    }
    for base in extra {
        let b = base.trim_end_matches('/').to_string();
        if !b.starts_with("http://") {
            continue;
        }
        handles.push(std::thread::spawn(move || probe_base(&b).map(|m| json!({ "id": "custom", "name": b.clone(), "base": b, "models": m }))));
    }
    let mut found: Vec<Value> = handles.into_iter().filter_map(|h| h.join().ok().flatten()).collect();
    // one server on 8080 answering for several names: once
    let mut seen = std::collections::HashSet::new();
    found.retain(|v| seen.insert(v["base"].as_str().unwrap_or("").to_string()));
    Value::Array(found)
}

/// Local AI apps installed but not serving: Pyx can start their server.
pub fn local_installed() -> Value {
    let la = localappdata();
    let mut out = vec![];
    let ollama = which("ollama").or_else(|| first_existing(&[la.join("Programs").join("Ollama").join("ollama.exe"), PathBuf::from("/usr/local/bin/ollama"), PathBuf::from("/opt/homebrew/bin/ollama")]));
    if ollama.is_some() {
        out.push(json!({ "id": "ollama", "name": "Ollama" }));
    }
    let lms = which("lms").or_else(|| first_existing(&[home().join(".lmstudio").join("bin").join(if cfg!(windows) { "lms.exe" } else { "lms" })]));
    if lms.is_some() {
        out.push(json!({ "id": "lmstudio", "name": "LM Studio" }));
    }
    Value::Array(out)
}

/// Start a local server: `ollama serve`, `lms server start`.
pub fn start_local(id: &str) -> Result<(), String> {
    let la = localappdata();
    match id {
        "ollama" => {
            let p = which("ollama")
                .or_else(|| first_existing(&[la.join("Programs").join("Ollama").join("ollama.exe"), PathBuf::from("/usr/local/bin/ollama"), PathBuf::from("/opt/homebrew/bin/ollama")]))
                .ok_or("Ollama no está instalado.")?;
            hidden(std::process::Command::new(p).arg("serve")).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).spawn().map(|_| ()).map_err(|e| e.to_string())
        }
        "lmstudio" => {
            let p = which("lms").or_else(|| first_existing(&[home().join(".lmstudio").join("bin").join(if cfg!(windows) { "lms.exe" } else { "lms" })])).ok_or("No se encontró «lms» de LM Studio.")?;
            hidden(std::process::Command::new(p).args(["server", "start"])).output().map(|_| ()).map_err(|e| e.to_string())
        }
        _ => Err(format!("No sé iniciar {id}")),
    }
}
