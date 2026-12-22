//! Where each AI app keeps its configuration.

use super::*;

/* ---------------- places ---------------- */

pub(crate) fn home() -> PathBuf {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
}

/// Where apps keep their settings: %APPDATA% (Windows), $XDG_CONFIG_HOME or
/// ~/.config (Linux).
pub(crate) fn appdata() -> PathBuf {
    if cfg!(windows) {
        std::env::var_os("APPDATA").map(PathBuf::from).unwrap_or_else(|| home().join("AppData").join("Roaming"))
    } else {
        std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from).unwrap_or_else(|| home().join(".config"))
    }
}

/// %LOCALAPPDATA% (Windows only: where per-user programs are installed).
pub(crate) fn localappdata() -> PathBuf {
    std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(|| home().join("AppData").join("Local"))
}

/// A program on the PATH (with the Windows extensions), like `where`/`which`.
pub(crate) fn which(name: &str) -> Option<PathBuf> {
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

pub(crate) fn first_existing(list: &[PathBuf]) -> Option<PathBuf> {
    list.iter().find(|p| p.exists()).cloned()
}

/// Pyx itself. An AppImage runs from a folder that changes every time: its
/// own file is the one that lasts.
pub(crate) fn exe() -> String {
    if let Ok(image) = std::env::var("APPIMAGE") {
        return image;
    }
    std::env::current_exe().map(|p| p.to_string_lossy().to_string()).unwrap_or_else(|_| "Pyx".into())
}
