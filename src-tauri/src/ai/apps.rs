//! Running, opening and closing the AI apps.

use super::*;

/* ---------------- running, opening and closing apps ---------------- */

#[cfg(windows)]
pub(crate) fn hidden(cmd: &mut std::process::Command) -> &mut std::process::Command {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(0x0800_0000) // CREATE_NO_WINDOW
}
#[cfg(not(windows))]
pub(crate) fn hidden(cmd: &mut std::process::Command) -> &mut std::process::Command {
    cmd
}

/// The process names of an app that has to be restarted to see Pyx.
pub(crate) fn process_names(tag: &str) -> &'static [&'static str] {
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

pub(crate) fn is_running_name(name: &str) -> bool {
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

pub(crate) fn open_terminal(command: &str, folder: &Path) -> Result<(), String> {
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
