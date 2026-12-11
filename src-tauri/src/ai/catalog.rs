//! The catalog of AI apps Pyx can connect.

use super::*;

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
pub(crate) enum Launch {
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
pub(crate) struct Client {
    pub(crate) id: &'static str,
    pub(crate) files: Vec<PathBuf>,
    pub(crate) format: Format,
    pub(crate) installed: bool,
    pub(crate) launch: Launch,
    /// it reads its MCP list only when it starts: restart it if it is running
    pub(crate) restart: Option<&'static str>,
}

pub(crate) fn exe_launch(list: &[PathBuf], folder: bool) -> Option<Launch> {
    first_existing(list).map(|p| Launch::Exe(p, folder))
}

/// Claude Desktop from the Microsoft Store (MSIX) reads and writes its
/// settings in its own copy of %APPDATA%: write there too.
pub(crate) fn msix_dirs(prefix: &str, sub: &[&str]) -> Vec<PathBuf> {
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

pub(crate) fn catalog() -> Vec<Client> {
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

pub(crate) fn find(id: &str) -> Result<Client, String> {
    catalog().into_iter().find(|c| c.id == id).ok_or_else(|| format!("Aplicación desconocida: {id}"))
}
