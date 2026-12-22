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

/// The models named in a `/models` answer that can hold a conversation.
pub(crate) fn model_ids(body: &str) -> Vec<String> {
    const OTHER: &[&str] = &["embed", "whisper", "tts", "dall-e", "imagen", "moderation", "rerank", "transcribe", "realtime"];
    let v: Value = serde_json::from_str(body).unwrap_or_default();
    let list = v.get("data").or_else(|| v.get("models")).and_then(|x| x.as_array()).cloned().unwrap_or_default();
    list.iter()
        .filter_map(|m| ["id", "name", "model"].iter().find_map(|k| m.get(k)?.as_str()).map(String::from))
        .filter(|id| !OTHER.iter().any(|o| id.to_ascii_lowercase().contains(o)))
        .collect()
}

/// The models of an endpoint (`…/v1`), or why not: the HTTP status (0: nobody
/// answers) and the reason.
pub async fn models(base: &str, key: &str, wait: Duration) -> Result<Vec<String>, (u16, String)> {
    let failed = |e: reqwest::Error| (0, why(&e, base));
    let mut req = client(base).get(format!("{base}/models")).timeout(wait);
    if base.contains("api.anthropic.com") {
        req = req.header("x-api-key", key).header("anthropic-version", "2023-06-01");
    } else if !key.is_empty() {
        req = req.bearer_auth(key);
    }
    let res = req.send().await.map_err(failed)?;
    let status = res.status().as_u16();
    let body = res.text().await.map_err(failed)?;
    let known = serde_json::from_str::<Value>(&body).is_ok_and(|v| v.get("data").is_some() || v.get("models").is_some());
    match status {
        200 if known => Ok(model_ids(&body)),
        200 => Err((404, "Esa dirección responde, pero no es la de un servidor de IA (suele acabar en /v1).".into())),
        401 | 403 => Err((status, format!("El servicio pide una clave válida ({status})."))),
        _ => Err((status, format!("{status}: {}", body.chars().take(300).collect::<String>()))),
    }
}

/// Local AI services answering now on this computer (in parallel, ~0.5 s).
/// One that asks for a key (Jan does) is listed too, without its models.
pub async fn probe_local() -> Value {
    let probes: Vec<_> = LOCAL
        .iter()
        .map(|(id, name, port)| {
            tauri::async_runtime::spawn(async move {
                let base = format!("http://127.0.0.1:{port}/v1");
                let found = models(&base, "", Duration::from_millis(1500)).await;
                let needs_key = matches!(found, Err((401 | 403, _)));
                (needs_key || found.is_ok()).then(|| json!({ "id": id, "name": name, "base": base, "models": found.unwrap_or_default(), "needsKey": needs_key }))
            })
        })
        .collect();
    let mut out = vec![];
    for p in probes {
        out.extend(p.await.ok().flatten());
    }
    Value::Array(out)
}

fn ollama() -> Option<PathBuf> {
    which("ollama").or_else(|| first_existing(&[localappdata().join("Programs").join("Ollama").join("ollama.exe"), PathBuf::from("/usr/local/bin/ollama")]))
}
fn lms() -> Option<PathBuf> {
    which("lms").or_else(|| first_existing(&[home().join(".lmstudio").join("bin").join(if cfg!(windows) { "lms.exe" } else { "lms" })]))
}

/// Local AI apps installed but not serving: Pyx can start their server.
pub fn local_installed() -> Value {
    let found = [(ollama(), "ollama", "Ollama"), (lms(), "lmstudio", "LM Studio")];
    found.iter().filter(|(p, ..)| p.is_some()).map(|(_, id, name)| json!({ "id": id, "name": name })).collect()
}

/// Start a local server: `ollama serve`, `lms server start`.
pub fn start_local(id: &str) -> Result<(), String> {
    use std::process::{Command, Stdio};
    match id {
        "ollama" => {
            let p = ollama().ok_or("Ollama no está instalado.")?;
            hidden(Command::new(p).arg("serve")).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map(|_| ()).map_err(|e| e.to_string())
        }
        "lmstudio" => {
            let p = lms().ok_or("No se encontró «lms» de LM Studio.")?;
            hidden(Command::new(p).args(["server", "start"])).output().map(|_| ()).map_err(|e| e.to_string())
        }
        _ => Err(format!("No sé iniciar {id}")),
    }
}
