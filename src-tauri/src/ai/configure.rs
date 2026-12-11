//! Writing Pyx's MCP server into an app's configuration (and taking it out).

use super::*;

/* ---------------- writing Pyx into a configuration ---------------- */

pub(crate) fn entry(format: Format, command: &str) -> Value {
    match format {
        Format::VsCode | Format::ClaudeCode => json!({ "type": "stdio", "command": command, "args": ["--mcp-stdio"] }),
        Format::Jan => json!({ "command": command, "args": ["--mcp-stdio"], "env": {}, "active": true }),
        _ => json!({ "command": command, "args": ["--mcp-stdio"] }),
    }
}

pub(crate) fn json_key(format: Format) -> &'static str {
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

pub(crate) fn json_has_pyx(text: &str, format: Format) -> bool {
    serde_json::from_str::<Value>(text).ok().and_then(|v| v.get(json_key(format)).and_then(|s| s.get("pyx")).cloned()).is_some()
}

pub(crate) fn toml_str(s: &str) -> String {
    format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""))
}

/// Is this line the header of Pyx's table (or one of its sub-tables)?
pub(crate) fn toml_is_pyx_header(line: &str) -> bool {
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

pub(crate) fn toml_has_pyx(text: &str) -> bool {
    text.lines().any(|l| l.trim_start().starts_with('[') && toml_is_pyx_header(l))
}

pub(crate) fn write_file(file: &Path, text: &str) -> Result<(), String> {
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

pub(crate) fn set_pyx(c: &Client, on: bool) -> Result<Vec<String>, String> {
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

pub(crate) fn connected(c: &Client) -> bool {
    c.files.iter().any(|f| {
        std::fs::read_to_string(f)
            .map(|t| match c.format {
                Format::Toml => toml_has_pyx(&t),
                fmt => json_has_pyx(&t, fmt),
            })
            .unwrap_or(false)
    })
}
