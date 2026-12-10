//! «Conectar una IA»: the AI apps on this computer, and Pyx plugged into each
//! one with a click — no file for the user to find or edit.
//!
//! * Apps that speak MCP (Claude Desktop, Claude Code, ChatGPT's Codex,
//!   Gemini CLI, Cursor, VS Code, Windsurf, LM Studio, Jan, AnythingLLM):
//!   Pyx writes ITSELF into the app's own MCP configuration (a copy of the
//!   previous file is kept beside it), as a stdio server: the app launches
//!   `Pyx --mcp-stdio`, which talks to the Pyx that is open (mcp.rs). No
//!   token in any file. Then Pyx opens the app (in the project's folder for
//!   the editors and the terminal assistants).
//! * Local AI services (Ollama, LM Studio's server, Jan, llama.cpp, vLLM,
//!   KoboldCpp, GPT4All, LocalAI…): found by asking the usual local ports for
//!   their models (OpenAI-compatible `/v1/models`). Pyx chats with them itself
//!   (js/ai/local-chat.js) through `http_stream`, a small HTTP client — the
//!   page cannot reach http://localhost (CSP) and some servers send no CORS.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::net::{Shutdown, TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::Emitter;

/* ---------------- places ---------------- */

fn home() -> PathBuf {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
}

/// Where apps keep their settings: %APPDATA% (Windows), Application Support
/// (macOS), $XDG_CONFIG_HOME or ~/.config (Linux).
fn appdata() -> PathBuf {
    if cfg!(windows) {
        std::env::var_os("APPDATA").map(PathBuf::from).unwrap_or_else(|| home().join("AppData").join("Roaming"))
    } else if cfg!(target_os = "macos") {
        home().join("Library").join("Application Support")
    } else {
        std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from).unwrap_or_else(|| home().join(".config"))
    }
}

/// %LOCALAPPDATA% (Windows only: where per-user programs are installed).
fn localappdata() -> PathBuf {
    std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(|| home().join("AppData").join("Local"))
}

/// A program on the PATH (with the Windows extensions), like `where`/`which`.
fn which(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    let exts: Vec<String> = if cfg!(windows) {
        std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into()).split(';').map(|s| s.to_ascii_lowercase()).collect()
    } else {
        vec![String::new()]
    };
    for dir in std::env::split_paths(&path) {
        for e in &exts {
            let p = dir.join(format!("{name}{e}"));
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

fn first_existing(list: &[PathBuf]) -> Option<PathBuf> {
    list.iter().find(|p| p.exists()).cloned()
}

fn exe() -> String {
    std::env::current_exe().map(|p| p.to_string_lossy().to_string()).unwrap_or_else(|_| "Pyx".into())
}

/* ---------------- the catalog ---------------- */

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Format {
    /// `{ <key>: { "pyx": { command, args } } }` (the usual MCP file)
    Json(&'static str),
    /// VS Code: `{ "servers": { "pyx": { type: "stdio", command, args } } }`
    VsCode,
    /// Claude Code's ~/.claude.json (user scope): type "stdio" too
    ClaudeCode,
    /// Jan: each server also says whether it is on
    Jan,
    /// Codex: `[mcp_servers.pyx]` in config.toml
    Toml,
}

#[derive(Clone, Debug)]
enum Launch {
    /// a program, given the project folder (editors)
    Exe(PathBuf, bool),
    /// a macOS app by name
    MacApp(&'static str),
    /// a command line assistant, in a terminal opened in the project folder
    Terminal(&'static str),
    /// a link the app registered (claude://)
    Url(&'static str),
    None,
}

#[derive(Clone, Debug)]
struct Client {
    id: &'static str,
    files: Vec<PathBuf>,
    format: Format,
    installed: bool,
    launch: Launch,
    /// it reads its MCP list only when it starts: restart it if it is running
    restart: Option<&'static str>,
}

fn exe_launch(list: &[PathBuf], folder: bool) -> Option<Launch> {
    first_existing(list).map(|p| Launch::Exe(p, folder))
}

/// Claude Desktop from the Microsoft Store (MSIX) reads and writes its
/// settings in its own copy of %APPDATA%: write there too.
fn msix_dirs(prefix: &str, sub: &[&str]) -> Vec<PathBuf> {
    let mut out = vec![];
    if !cfg!(windows) {
        return out;
    }
    if let Ok(rd) = std::fs::read_dir(localappdata().join("Packages")) {
        for e in rd.flatten() {
            let n = e.file_name().to_string_lossy().to_string();
            if n.starts_with(prefix) {
                let mut p = e.path().join("LocalCache").join("Roaming");
                for s in sub {
                    p = p.join(s);
                }
                out.push(p);
            }
        }
    }
    out
}

fn catalog() -> Vec<Client> {
    let h = home();
    let ad = appdata();
    let la = localappdata();
    let mut v = vec![];

    // Claude Desktop
    {
        let mut files = vec![ad.join("Claude").join("claude_desktop_config.json")];
        let msix = msix_dirs("Claude_", &["Claude"]);
        let has_msix = !msix.is_empty();
        files.extend(msix.into_iter().map(|d| d.join("claude_desktop_config.json")));
        let (installed, launch) = if cfg!(windows) {
            let exes = [la.join("AnthropicClaude").join("claude.exe"), la.join("Programs").join("Claude").join("Claude.exe")];
            let l = exe_launch(&exes, false).unwrap_or(Launch::Url("claude://"));
            (has_msix || first_existing(&exes).is_some() || ad.join("Claude").exists(), l)
        } else if cfg!(target_os = "macos") {
            (Path::new("/Applications/Claude.app").exists() || ad.join("Claude").exists(), Launch::MacApp("Claude"))
        } else {
            let w = which("claude-desktop");
            (w.is_some() || ad.join("Claude").exists(), w.map(|p| Launch::Exe(p, false)).unwrap_or(Launch::Url("claude://")))
        };
        v.push(Client { id: "claude-desktop", files, format: Format::Json("mcpServers"), installed, launch, restart: Some("claude") });
    }
    // Claude Code (the terminal assistant)
    {
        let installed = which("claude").is_some() || h.join(".local").join("bin").join(if cfg!(windows) { "claude.exe" } else { "claude" }).exists() || h.join(".claude").exists();
        v.push(Client { id: "claude-code", files: vec![h.join(".claude.json")], format: Format::ClaudeCode, installed, launch: Launch::Terminal("claude"), restart: None });
    }
    // ChatGPT through Codex (its app, CLI and IDE extension share config.toml)
    {
        let dir = std::env::var_os("CODEX_HOME").map(PathBuf::from).unwrap_or_else(|| h.join(".codex"));
        let cli = which("codex").is_some();
        let launch = if cli { Launch::Terminal("codex") } else { Launch::None };
        v.push(Client { id: "codex", files: vec![dir.join("config.toml")], format: Format::Toml, installed: cli || dir.exists(), launch, restart: None });
    }
    // Gemini CLI
    {
        let cli = which("gemini").is_some();
        v.push(Client {
            id: "gemini",
            files: vec![h.join(".gemini").join("settings.json")],
            format: Format::Json("mcpServers"),
            installed: cli || h.join(".gemini").exists(),
            launch: if cli { Launch::Terminal("gemini") } else { Launch::None },
            restart: None,
        });
    }
    // Cursor
    {
        let exes = if cfg!(windows) { vec![la.join("Programs").join("cursor").join("Cursor.exe")] } else { which("cursor").into_iter().collect() };
        let launch = if cfg!(target_os = "macos") { Launch::MacApp("Cursor") } else { exe_launch(&exes, true).unwrap_or(Launch::None) };
        let installed = h.join(".cursor").exists() || first_existing(&exes).is_some() || (cfg!(target_os = "macos") && Path::new("/Applications/Cursor.app").exists());
        v.push(Client { id: "cursor", files: vec![h.join(".cursor").join("mcp.json")], format: Format::Json("mcpServers"), installed, launch, restart: None });
    }
    // VS Code (GitHub Copilot, agent mode)
    {
        let exes = if cfg!(windows) {
            vec![la.join("Programs").join("Microsoft VS Code").join("Code.exe"), PathBuf::from(r"C:\Program Files\Microsoft VS Code\Code.exe")]
        } else {
            which("code").into_iter().collect()
        };
        let launch = if cfg!(target_os = "macos") { Launch::MacApp("Visual Studio Code") } else { exe_launch(&exes, true).unwrap_or(Launch::None) };
        let installed = ad.join("Code").exists() || first_existing(&exes).is_some();
        v.push(Client { id: "vscode", files: vec![ad.join("Code").join("User").join("mcp.json")], format: Format::VsCode, installed, launch, restart: None });
    }
    // Windsurf
    {
        let exes = if cfg!(windows) { vec![la.join("Programs").join("Windsurf").join("Windsurf.exe")] } else { which("windsurf").into_iter().collect() };
        let launch = if cfg!(target_os = "macos") { Launch::MacApp("Windsurf") } else { exe_launch(&exes, true).unwrap_or(Launch::None) };
        let dir = h.join(".codeium").join("windsurf");
        v.push(Client { id: "windsurf", files: vec![dir.join("mcp_config.json")], format: Format::Json("mcpServers"), installed: dir.exists() || first_existing(&exes).is_some(), launch, restart: None });
    }
    // LM Studio (local models, with MCP since 0.3.17)
    {
        let exes = if cfg!(windows) {
            vec![la.join("Programs").join("LM Studio").join("LM Studio.exe"), la.join("Programs").join("lm-studio").join("LM Studio.exe")]
        } else {
            vec![]
        };
        let launch = if cfg!(target_os = "macos") { Launch::MacApp("LM Studio") } else { exe_launch(&exes, false).unwrap_or(Launch::None) };
        let dir = h.join(".lmstudio");
        v.push(Client { id: "lmstudio", files: vec![dir.join("mcp.json")], format: Format::Json("mcpServers"), installed: dir.exists() || first_existing(&exes).is_some(), launch, restart: Some("lmstudio") });
    }
    // Jan (local models)
    {
        let exes = if cfg!(windows) { vec![la.join("Programs").join("Jan").join("Jan.exe"), la.join("Programs").join("jan").join("Jan.exe")] } else { vec![] };
        let launch = if cfg!(target_os = "macos") { Launch::MacApp("Jan") } else { exe_launch(&exes, false).unwrap_or(Launch::None) };
        let dir = ad.join("Jan");
        v.push(Client { id: "jan", files: vec![dir.join("data").join("mcp_config.json")], format: Format::Jan, installed: dir.exists() || first_existing(&exes).is_some(), launch, restart: Some("jan") });
    }
    // AnythingLLM Desktop (local models and documents)
    {
        let exes = if cfg!(windows) { vec![la.join("Programs").join("AnythingLLM").join("AnythingLLM.exe"), la.join("Programs").join("anythingllm-desktop").join("AnythingLLM.exe")] } else { vec![] };
        let launch = if cfg!(target_os = "macos") { Launch::MacApp("AnythingLLM") } else { exe_launch(&exes, false).unwrap_or(Launch::None) };
        let dir = ad.join("anythingllm-desktop");
        v.push(Client {
            id: "anythingllm",
            files: vec![dir.join("storage").join("plugins").join("anythingllm_mcp_servers.json")],
            format: Format::Json("mcpServers"),
            installed: dir.exists() || first_existing(&exes).is_some(),
            launch,
            restart: Some("anythingllm"),
        });
    }
    v
}

fn find(id: &str) -> Result<Client, String> {
    catalog().into_iter().find(|c| c.id == id).ok_or_else(|| format!("Aplicación desconocida: {id}"))
}

/* ---------------- writing Pyx into a configuration ---------------- */

fn entry(format: Format, command: &str) -> Value {
    match format {
        Format::VsCode | Format::ClaudeCode => json!({ "type": "stdio", "command": command, "args": ["--mcp-stdio"] }),
        Format::Jan => json!({ "command": command, "args": ["--mcp-stdio"], "env": {}, "active": true }),
        _ => json!({ "command": command, "args": ["--mcp-stdio"] }),
    }
}

fn json_key(format: Format) -> &'static str {
    match format {
        Format::Json(k) => k,
        Format::VsCode => "servers",
        _ => "mcpServers",
    }
}

/// The text of a JSON configuration with Pyx added (or `None` to remove it),
/// every other server and setting kept.
pub fn json_with_pyx(old: Option<&str>, format: Format, command: Option<&str>) -> Result<String, String> {
    let mut cfg: Value = match old.map(str::trim) {
        Some(t) if !t.is_empty() => serde_json::from_str(t).map_err(|e| format!("El archivo no es JSON válido ({e}): no lo toco."))?,
        _ => json!({}),
    };
    let obj = cfg.as_object_mut().ok_or("El archivo no es un objeto JSON: no lo toco.")?;
    let key = json_key(format);
    let servers = obj.entry(key).or_insert_with(|| json!({}));
    if !servers.is_object() {
        *servers = json!({});
    }
    let s = servers.as_object_mut().unwrap();
    match command {
        Some(c) => {
            s.insert("pyx".into(), entry(format, c));
        }
        None => {
            s.remove("pyx");
        }
    }
    serde_json::to_string_pretty(&cfg).map_err(|e| e.to_string())
}

fn json_has_pyx(text: &str, format: Format) -> bool {
    serde_json::from_str::<Value>(text).ok().and_then(|v| v.get(json_key(format)).and_then(|s| s.get("pyx")).cloned()).is_some()
}

fn toml_str(s: &str) -> String {
    format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""))
}

/// Is this line the header of Pyx's table (or one of its sub-tables)?
fn toml_is_pyx_header(line: &str) -> bool {
    let t = line.trim();
    let t = t.trim_start_matches('[').trim_end_matches(']').trim();
    t == "mcp_servers.pyx" || t.starts_with("mcp_servers.pyx.") || t == "mcp_servers.\"pyx\""
}

/// config.toml without Pyx's table.
pub fn toml_without_pyx(text: &str) -> String {
    let mut out: Vec<&str> = vec![];
    let mut skipping = false;
    for line in text.lines() {
        let t = line.trim_start();
        if t.starts_with('[') {
            skipping = toml_is_pyx_header(t);
        }
        if !skipping {
            out.push(line);
        }
    }
    while out.last().map(|l| l.trim().is_empty()).unwrap_or(false) {
        out.pop();
    }
    let mut s = out.join("\n");
    if !s.is_empty() {
        s.push('\n');
    }
    s
}

/// config.toml with Pyx's table (replacing an older one).
pub fn toml_with_pyx(text: &str, command: &str) -> String {
    let mut s = toml_without_pyx(text);
    if !s.is_empty() {
        s.push('\n');
    }
    s.push_str(&format!("[mcp_servers.pyx]\ncommand = {}\nargs = [\"--mcp-stdio\"]\n", toml_str(command)));
    s
}

fn toml_has_pyx(text: &str) -> bool {
    text.lines().any(|l| l.trim_start().starts_with('[') && toml_is_pyx_header(l))
}

fn write_file(file: &Path, text: &str) -> Result<(), String> {
    if let Some(d) = file.parent() {
        std::fs::create_dir_all(d).map_err(|e| format!("{}: {e}", d.display()))?;
    }
    // the user's previous file, once per change (a second click keeps the first copy)
    if file.exists() {
        let bak = PathBuf::from(format!("{}.antes-de-pyx", file.display()));
        if !bak.exists() {
            let _ = std::fs::copy(file, &bak);
        }
    }
    let tmp = PathBuf::from(format!("{}.pyx-tmp", file.display()));
    std::fs::write(&tmp, text).map_err(|e| format!("{}: {e}", file.display()))?;
    std::fs::rename(&tmp, file).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("{}: {e}", file.display())
    })
}

fn set_pyx(c: &Client, on: bool) -> Result<Vec<String>, String> {
    let command = exe();
    let mut written = vec![];
    for (i, f) in c.files.iter().enumerate() {
        // the extra copies (MSIX) only where the app already has its folder
        if i > 0 && !f.parent().map(|p| p.exists()).unwrap_or(false) {
            continue;
        }
        let old = std::fs::read_to_string(f).ok();
        if !on && old.is_none() {
            continue;
        }
        let text = match c.format {
            Format::Toml => {
                let o = old.as_deref().unwrap_or("");
                if on { toml_with_pyx(o, &command) } else { toml_without_pyx(o) }
            }
            fmt => json_with_pyx(old.as_deref(), fmt, if on { Some(command.as_str()) } else { None })?,
        };
        write_file(f, &text)?;
        written.push(f.to_string_lossy().to_string());
    }
    Ok(written)
}

fn connected(c: &Client) -> bool {
    c.files.iter().any(|f| {
        std::fs::read_to_string(f)
            .map(|t| match c.format {
                Format::Toml => toml_has_pyx(&t),
                fmt => json_has_pyx(&t, fmt),
            })
            .unwrap_or(false)
    })
}

/* ---------------- running, opening and closing apps ---------------- */

#[cfg(windows)]
fn hidden(cmd: &mut std::process::Command) -> &mut std::process::Command {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(0x0800_0000) // CREATE_NO_WINDOW
}
#[cfg(not(windows))]
fn hidden(cmd: &mut std::process::Command) -> &mut std::process::Command {
    cmd
}

/// The process names of an app that has to be restarted to see Pyx.
fn process_names(tag: &str) -> &'static [&'static str] {
    match (tag, cfg!(windows), cfg!(target_os = "macos")) {
        ("claude", true, _) => &["claude.exe"],
        ("claude", _, true) => &["Claude"],
        ("claude", _, _) => &["claude-desktop", "Claude"],
        ("lmstudio", true, _) => &["LM Studio.exe"],
        ("lmstudio", _, _) => &["LM Studio"],
        ("jan", true, _) => &["Jan.exe"],
        ("jan", _, _) => &["Jan"],
        ("anythingllm", true, _) => &["AnythingLLM.exe"],
        ("anythingllm", _, _) => &["AnythingLLM"],
        _ => &[],
    }
}

fn is_running_name(name: &str) -> bool {
    if cfg!(windows) {
        let out = hidden(std::process::Command::new("tasklist").args(["/FI", &format!("IMAGENAME eq {name}"), "/NH", "/FO", "CSV"])).output();
        out.map(|o| String::from_utf8_lossy(&o.stdout).to_ascii_lowercase().contains(&format!("\"{}\"", name.to_ascii_lowercase()))).unwrap_or(false)
    } else {
        std::process::Command::new("pgrep").args(["-x", name]).output().map(|o| o.status.success()).unwrap_or(false)
    }
}

pub fn running(id: &str) -> bool {
    let Ok(c) = find(id) else { return false };
    c.restart.map(|t| process_names(t).iter().any(|n| is_running_name(n))).unwrap_or(false)
}

/// Close an app that must restart to load Pyx. Asks it nicely first.
pub fn quit(id: &str) -> Result<(), String> {
    let c = find(id)?;
    let Some(tag) = c.restart else { return Ok(()) };
    for n in process_names(tag) {
        if !is_running_name(n) {
            continue;
        }
        if cfg!(windows) {
            let _ = hidden(std::process::Command::new("taskkill").args(["/IM", n])).output();
            for _ in 0..20 {
                if !is_running_name(n) {
                    break;
                }
                std::thread::sleep(Duration::from_millis(150));
            }
            if is_running_name(n) {
                let _ = hidden(std::process::Command::new("taskkill").args(["/IM", n, "/F"])).output();
            }
        } else if cfg!(target_os = "macos") {
            let _ = std::process::Command::new("osascript").args(["-e", &format!("quit app \"{n}\"")]).output();
        } else {
            let _ = std::process::Command::new("pkill").args(["-x", n]).output();
        }
    }
    // the app writes its settings while closing: give it a moment
    std::thread::sleep(Duration::from_millis(600));
    Ok(())
}

fn open_terminal(command: &str, folder: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        if which("wt").is_some() {
            return hidden(std::process::Command::new("wt").arg("-d").arg(folder).args(["cmd", "/k", command])).spawn().map(|_| ()).map_err(|e| e.to_string());
        }
        hidden(std::process::Command::new("cmd").args(["/c", "start", &format!("Pyx - {command}"), "/D"]).arg(folder).args(["cmd", "/k", command]))
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
    #[cfg(target_os = "macos")]
    {
        let dir = folder.to_string_lossy().replace('\\', "\\\\").replace('"', "\\\"");
        let script = format!("tell application \"Terminal\"\nactivate\ndo script \"cd \\\"{dir}\\\" && {command}\"\nend tell");
        std::process::Command::new("osascript").args(["-e", &script]).spawn().map(|_| ()).map_err(|e| e.to_string())
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let line = format!("cd \"{}\" && {command}; exec bash", folder.to_string_lossy().replace('"', "\\\""));
        for (term, flag) in [("x-terminal-emulator", "-e"), ("gnome-terminal", "--"), ("konsole", "-e"), ("xfce4-terminal", "-x"), ("xterm", "-e")] {
            if which(term).is_some() {
                return std::process::Command::new(term).args([flag, "bash", "-lc", &line]).spawn().map(|_| ()).map_err(|e| e.to_string());
            }
        }
        Err("No se encontró ninguna terminal.".into())
    }
}

/// Open the app; `folder` = the project, for editors and terminal assistants.
/// Ok(false): there is nothing Pyx can open (the user opens it).
pub fn launch(id: &str, folder: Option<String>) -> Result<bool, String> {
    let c = find(id)?;
    let dir = folder.map(PathBuf::from).filter(|p| p.is_dir()).unwrap_or_else(home);
    match c.launch {
        Launch::Exe(p, with_folder) => {
            let mut cmd = std::process::Command::new(&p);
            if with_folder {
                cmd.arg(&dir);
            }
            cmd.current_dir(&dir).spawn().map(|_| true).map_err(|e| format!("{}: {e}", p.display()))
        }
        Launch::MacApp(name) => {
            let mut cmd = std::process::Command::new("open");
            cmd.args(["-a", name]);
            if matches!(id, "cursor" | "vscode" | "windsurf") {
                cmd.arg(&dir);
            }
            cmd.spawn().map(|_| true).map_err(|e| e.to_string())
        }
        Launch::Terminal(command) => open_terminal(command, &dir).map(|_| true),
        Launch::Url(u) => crate::open_external(u.to_string()).map(|_| true),
        Launch::None => Ok(false),
    }
}

/// Every app of the catalog: is it here, is Pyx in it, where its file is.
pub fn clients() -> Value {
    Value::Array(
        catalog()
            .iter()
            .map(|c| {
                json!({
                    "id": c.id,
                    "installed": c.installed,
                    "connected": connected(c),
                    "file": c.files.first().map(|f| f.to_string_lossy().to_string()),
                    "canLaunch": !matches!(c.launch, Launch::None),
                    "restart": c.restart.is_some(),
                })
            })
            .collect(),
    )
}

pub fn connect(id: &str) -> Result<Vec<String>, String> {
    set_pyx(&find(id)?, true)
}

pub fn disconnect(id: &str) -> Result<Vec<String>, String> {
    set_pyx(&find(id)?, false)
}

/* ---------------- local AI services ---------------- */

const LOCAL: &[(&str, &str, u16)] = &[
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
fn split_url(url: &str) -> Result<(String, u16, String), String> {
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

fn connect_to(host: &str, port: u16, timeout: Duration) -> Result<TcpStream, String> {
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
fn get(url: &str, timeout: Duration) -> Result<(u16, String), String> {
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

fn read_head<R: BufRead>(r: &mut R) -> Result<(u16, HashMap<String, String>), String> {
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
fn read_body<R: BufRead>(r: &mut R, headers: &HashMap<String, String>, mut each: impl FnMut(&[u8]) -> bool) -> Result<(), String> {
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

fn model_ids(body: &str) -> Vec<String> {
    let Ok(v) = serde_json::from_str::<Value>(body) else { return vec![] };
    let list = v.get("data").or_else(|| v.get("models")).and_then(|x| x.as_array()).cloned().unwrap_or_default();
    list.iter()
        .filter_map(|m| m.get("id").or_else(|| m.get("name")).or_else(|| m.get("model")).and_then(|x| x.as_str()).map(String::from))
        .collect()
}

/// The models a local server offers, or None if nothing answers there.
fn probe_base(base: &str) -> Option<Vec<String>> {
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

/* ---------------- streaming HTTP for the chat ---------------- */

static APP: OnceLock<tauri::AppHandle> = OnceLock::new();
static OPEN: OnceLock<Mutex<HashMap<u64, TcpStream>>> = OnceLock::new();

pub fn set_app(app: tauri::AppHandle) {
    let _ = APP.set(app);
}
fn open_streams() -> &'static Mutex<HashMap<u64, TcpStream>> {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_keeps_the_other_servers_and_settings() {
        let old = r#"{"theme":"dark","mcpServers":{"otro":{"command":"x"}}}"#;
        let t = json_with_pyx(Some(old), Format::Json("mcpServers"), Some(r"C:\Program Files\Pyx\Pyx.exe")).unwrap();
        let v: Value = serde_json::from_str(&t).unwrap();
        assert_eq!(v["theme"], "dark");
        assert_eq!(v["mcpServers"]["otro"]["command"], "x");
        assert_eq!(v["mcpServers"]["pyx"]["command"], r"C:\Program Files\Pyx\Pyx.exe");
        assert_eq!(v["mcpServers"]["pyx"]["args"][0], "--mcp-stdio");
        assert!(json_has_pyx(&t, Format::Json("mcpServers")));
        let gone = json_with_pyx(Some(&t), Format::Json("mcpServers"), None).unwrap();
        assert!(!json_has_pyx(&gone, Format::Json("mcpServers")));
        assert!(gone.contains("otro"));
        // VS Code's own key and type; Jan's «active»
        let vs: Value = serde_json::from_str(&json_with_pyx(None, Format::VsCode, Some("p")).unwrap()).unwrap();
        assert_eq!(vs["servers"]["pyx"]["type"], "stdio");
        let jan: Value = serde_json::from_str(&json_with_pyx(Some(""), Format::Jan, Some("p")).unwrap()).unwrap();
        assert_eq!(jan["mcpServers"]["pyx"]["active"], true);
        // a file that is not JSON is never overwritten
        assert!(json_with_pyx(Some("{ roto"), Format::Json("mcpServers"), Some("p")).is_err());
        assert!(json_with_pyx(Some("[1,2]"), Format::Json("mcpServers"), Some("p")).is_err());
    }

    #[test]
    fn toml_replaces_only_pyx() {
        let old = "model = \"gpt-5\"\n\n[mcp_servers.pyx]\ncommand = \"viejo\"\nargs = []\n\n[mcp_servers.pyx.env]\nA = \"1\"\n\n[mcp_servers.otro]\ncommand = \"x\"\n";
        let t = toml_with_pyx(old, r"C:\Pyx\Pyx.exe");
        assert!(t.contains("model = \"gpt-5\""));
        assert!(t.contains("[mcp_servers.otro]\ncommand = \"x\""));
        assert!(!t.contains("viejo") && !t.contains("A = \"1\""));
        assert!(t.contains("command = \"C:\\\\Pyx\\\\Pyx.exe\""));
        assert_eq!(t.matches("[mcp_servers.pyx]").count(), 1);
        assert!(toml_has_pyx(&t));
        let gone = toml_without_pyx(&t);
        assert!(!toml_has_pyx(&gone));
        assert!(gone.contains("[mcp_servers.otro]"));
        assert_eq!(toml_with_pyx("", "p"), "[mcp_servers.pyx]\ncommand = \"p\"\nargs = [\"--mcp-stdio\"]\n");
    }

    #[test]
    fn urls_and_model_lists() {
        assert_eq!(split_url("http://127.0.0.1:11434/v1/chat/completions").unwrap(), ("127.0.0.1".into(), 11434, "/v1/chat/completions".into()));
        assert_eq!(split_url("http://localhost/v1").unwrap(), ("localhost".into(), 80, "/v1".into()));
        assert_eq!(split_url("http://[::1]:1234/x").unwrap(), ("::1".into(), 1234, "/x".into()));
        assert!(split_url("https://api.openai.com/v1").is_err());
        assert_eq!(model_ids(r#"{"object":"list","data":[{"id":"qwen3:8b"},{"id":"llama3.1"}]}"#), vec!["qwen3:8b", "llama3.1"]);
        assert_eq!(model_ids(r#"{"models":[{"name":"gemma3:4b"}]}"#), vec!["gemma3:4b"]);
    }

    #[test]
    fn a_local_server_is_found_and_streams() {
        use std::net::TcpListener;
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for s in l.incoming().take(1).flatten() {
                let mut r = BufReader::new(s.try_clone().unwrap());
                let mut line = String::new();
                while r.read_line(&mut line).unwrap_or(0) > 2 {
                    line.clear();
                }
                let body = r#"{"data":[{"id":"modelo-a"}]}"#;
                let mut w = s;
                write!(w, "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nContent-Type: application/json\r\n\r\n{:x}\r\n{body}\r\n0\r\n\r\n", body.len()).unwrap();
            }
        });
        let v = probe_local(vec![format!("http://127.0.0.1:{port}/v1")]);
        let found = v.as_array().unwrap().iter().find(|x| x["base"].as_str().unwrap().contains(&port.to_string())).cloned().unwrap();
        assert_eq!(found["models"][0], "modelo-a");
    }
}
