//! Pyx's own files: settings, theme, templates, macros and symbols.
//!
//! Everything a person may want to read, edit, back up or copy to another
//! computer lives in ONE folder, as plain files:
//!
//!   config.json                 every setting (written a second after each
//!                               change, and again when the window closes)
//!   theme.css                   the «Personalizado» theme: one stylesheet
//!   templates/tables/*.tex      table templates (the library of the table assistant)
//!   templates/figures/*.tex     figure templates
//!   templates/files/*.tex       how a dropped or inserted file is called
//!   macros.json                 the user's macros
//!   symbols.json                the user's own symbols for the symbol panel
//!
//! Where: the `config` folder NEXT TO THE EXECUTABLE that the Windows
//! installer creates (per-user install, %LOCALAPPDATA%\Pyx), so the settings
//! sit in the app's own folder. Otherwise (an install under Program
//! Files, /usr/bin on Linux) the user's settings folder:
//!
//!   Windows  %APPDATA%\Pyx
//!   Linux    $XDG_CONFIG_HOME/Pyx (~/.config/Pyx)
//!
//! Every write goes to BOTH places when they differ: an update or a reinstall
//! that replaces the app's folder never takes the settings with it — the next
//! start reads them back from the user folder and fills the app folder again.

use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;

/// The user's settings folder (always writable).
pub fn user_dir() -> PathBuf {
    #[cfg(windows)]
    let base = std::env::var_os("APPDATA").map(PathBuf::from);
    #[cfg(unix)]
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")));
    base.unwrap_or_else(std::env::temp_dir).join("Pyx")
}

/// `<folder of the executable>/config`, when the installer made it.
///
/// The Windows installer (per-user, in %LOCALAPPDATA%\Pyx, which the user
/// can write) creates that folder (nsis-hooks.nsh). Pyx never probes the
/// program folder by writing into it: writing next to one's own executable is
/// what antivirus heuristics watch for. An install without the folder (the
/// MSI under Program Files, Linux packages in /usr) uses the user folder.
fn app_dir() -> Option<PathBuf> {
    static DIR: OnceLock<Option<PathBuf>> = OnceLock::new();
    DIR.get_or_init(|| {
        if cfg!(debug_assertions) && std::env::var_os("PYX_CONFIG_IN_APP").is_none() {
            return None; // `tauri dev`: the exe sits in target/, not worth a folder
        }
        let exe = std::env::current_exe().ok()?;
        let dir = exe.parent()?.join("config");
        dir.is_dir().then_some(dir)
    })
    .clone()
}

/// The folder shown to the user (and read first).
pub fn config_dir() -> PathBuf {
    app_dir().unwrap_or_else(user_dir)
}

pub fn config_file() -> PathBuf {
    config_dir().join("config.json")
}

/// A relative name inside the folder ("templates/tables/booktabs.tex"):
/// no absolute paths, no `..`.
fn safe(name: &str) -> Result<PathBuf, String> {
    let p = Path::new(name);
    if name.is_empty() || p.is_absolute() || p.components().any(|c| !matches!(c, Component::Normal(_))) {
        return Err(format!("Nombre no válido: {name}"));
    }
    Ok(p.to_path_buf())
}

fn places() -> Vec<PathBuf> {
    let mut v = vec![config_dir()];
    let u = user_dir();
    if !v.contains(&u) {
        v.push(u);
    }
    v
}

/// A file's text; None when there is none. The NEWEST copy wins, and the
/// other place is brought up to date with it: a file edited by hand (or from
/// Pyx's own editor, which writes only the file it opened) in the app folder
/// used to be overwritten at the next update by the older copy kept in the
/// user folder.
pub fn read_file(name: &str) -> Option<String> {
    let rel = safe(name).ok()?;
    let all = places();
    let newest = all
        .iter()
        .filter_map(|d| {
            let p = d.join(&rel);
            let m = std::fs::metadata(&p).ok()?.modified().ok()?;
            Some((m, p))
        })
        .max_by_key(|(m, _)| *m)?;
    let text = std::fs::read_to_string(&newest.1).ok()?;
    for dir in &all {
        let dst = dir.join(&rel);
        if dst != newest.1 && std::fs::read_to_string(&dst).ok().as_deref() != Some(text.as_str()) {
            if let Some(parent) = dst.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            let _ = crate::write_atomic(&dst, text.as_bytes());
        }
    }
    Some(text)
}

/// Every file of the folder, in both places, made the same: the newest copy
/// of each goes to the other place. Run at start-up and right before an
/// update is installed, so whatever was edited in the app's folder is safe in
/// the user folder when the installer replaces the app's.
pub fn sync_all() {
    // Only its owner enters the user folder: it holds the token of the MCP
    // door and the AI keys. (On Windows %APPDATA% already is private.)
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let dir = user_dir();
        let _ = std::fs::create_dir_all(&dir);
        let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
    }
    let all = places();
    if all.len() < 2 {
        return;
    }
    fn walk(base: &Path, dir: &Path, out: &mut Vec<PathBuf>) {
        let Ok(rd) = std::fs::read_dir(dir) else { return };
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                walk(base, &p, out);
            } else if let Ok(r) = p.strip_prefix(base) {
                if !r.to_string_lossy().contains(".tmp") {
                    out.push(r.to_path_buf());
                }
            }
        }
    }
    let mut rels = Vec::new();
    for d in &all {
        walk(d, d, &mut rels);
    }
    rels.sort();
    rels.dedup();
    for rel in rels {
        let copies: Vec<(std::time::SystemTime, PathBuf)> = all
            .iter()
            .filter_map(|d| {
                let p = d.join(&rel);
                Some((std::fs::metadata(&p).ok()?.modified().ok()?, p))
            })
            .collect();
        let Some((_, src)) = copies.iter().max_by_key(|(m, _)| *m).cloned() else { continue };
        let Ok(bytes) = std::fs::read(&src) else { continue };
        for d in &all {
            let dst = d.join(&rel);
            if dst == src || std::fs::read(&dst).ok().as_deref() == Some(bytes.as_slice()) {
                continue;
            }
            if let Some(parent) = dst.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            let _ = crate::write_atomic(&dst, &bytes);
        }
    }
}

/// Write a file in every place (atomically: a crash never leaves half a file).
pub fn write_file(name: &str, text: &str) -> Result<(), String> {
    let rel = safe(name)?;
    let mut first_err = None;
    let mut ok = false;
    for dir in places() {
        let dst = dir.join(&rel);
        let res = dst
            .parent()
            .map(|p| std::fs::create_dir_all(p).map_err(|e| e.to_string()))
            .unwrap_or(Ok(()))
            .and_then(|_| crate::write_atomic(&dst, text.as_bytes()).map_err(|e| e.to_string()));
        match res {
            Ok(()) => ok = true,
            Err(e) => {
                first_err.get_or_insert(format!("No se pudo guardar {}: {e}", dst.display()));
            }
        }
    }
    if ok { Ok(()) } else { Err(first_err.unwrap_or_default()) }
}

/// Delete a file from every place.
pub fn delete_file(name: &str) -> Result<(), String> {
    let rel = safe(name)?;
    for dir in places() {
        let _ = std::fs::remove_file(dir.join(&rel));
    }
    Ok(())
}

/// The files directly inside a sub-folder ("templates/tables"), names only,
/// from every place (the union), sorted.
pub fn list_files(sub: &str) -> Vec<String> {
    let Ok(rel) = safe(sub) else { return vec![] };
    let mut names: Vec<String> = places()
        .iter()
        .filter_map(|d| std::fs::read_dir(d.join(&rel)).ok())
        .flat_map(|it| it.flatten())
        .filter(|e| e.path().is_file())
        .map(|e| e.file_name().to_string_lossy().to_string())
        .filter(|n| !n.starts_with('.'))
        .collect();
    names.sort_by_key(|n| n.to_lowercase());
    names.dedup();
    names
}

/// The settings file's text, or None when there is none yet.
pub fn read() -> Option<String> {
    read_file("config.json")
}

/// Replace the settings file. Only valid JSON is written.
pub fn write(text: &str) -> Result<(), String> {
    serde_json::from_str::<serde_json::Value>(text).map_err(|e| format!("Configuración no válida: {e}"))?;
    write_file("config.json", text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_names_that_leave_the_folder() {
        assert!(safe("config.json").is_ok());
        assert!(safe("templates/tables/a.tex").is_ok());
        assert!(safe("../x").is_err());
        assert!(safe("/etc/passwd").is_err());
        assert!(safe("templates/../../x").is_err());
        assert!(safe("").is_err());
    }
}
