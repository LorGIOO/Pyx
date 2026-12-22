//! Commands: renaming, trashing, removing and creating files and folders.

#[allow(unused_imports)] // only Windows code uses the module's helpers here
use super::*;

/// File-explorer operations (side panel): rename / delete / create. All async
/// so a slow volume can never block the UI thread.
#[tauri::command]
pub(crate) async fn rename_path(from: String, to: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (from, to) = (std::path::Path::new(&from), std::path::Path::new(&to));
        history::renamed(from, to, || rename_guarded(from, to))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Rename a file or folder, refusing to land on something that exists.
///
/// `std::fs::rename` REPLACES the destination: renaming `borrador.tex` to the
/// name of the chapter next to it destroyed that chapter, with no question
/// and nothing in the recycle bin. The one destination that may exist is the
/// source itself under another spelling — `informe.tex` → `Informe.tex` on a
/// case-insensitive volume — which is a rename of the same file, not a clash.
pub(crate) fn rename_guarded(from: &std::path::Path, to: &std::path::Path) -> Result<(), String> {
    if std::fs::symlink_metadata(from).is_err() {
        return Err("No se pudo renombrar: el archivo ya no existe.".into());
    }
    if std::fs::symlink_metadata(to).is_ok() {
        // Same file on disk? Canonical paths carry the real spelling, so two
        // names that differ only in case resolve to one path there.
        let same = match (std::fs::canonicalize(from), std::fs::canonicalize(to)) {
            (Ok(a), Ok(b)) => a == b,
            _ => false,
        };
        if !same {
            let name = to.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            return Err(format!("Ya existe «{name}» en esta carpeta. Elige otro nombre."));
        }
    }
    std::fs::rename(from, to).map_err(|e| format!("No se pudo renombrar: {e}"))
}

/// Send a file or folder to the system's recycle bin (Windows).
///
/// Deleting from the side panel was permanent — `remove_dir_all` on a folder
/// picked by mistake, with no way back. The shell's own "delete to the
/// recycle bin" is reached through the .NET wrapper PowerShell ships with, so
/// no extra dependency is needed; the path travels in an environment
/// variable, never inside the script text. Where there is no recycle bin for
/// the volume (most network shares) the shell deletes for good.
///
/// Anything that goes wrong is an error and NOTHING is deleted: the window
/// then asks whether to delete permanently (`remove_path`).
#[tauri::command]
pub(crate) async fn trash_path(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = std::path::Path::new(&path);
        history::scan(p);
        move_to_recycle_bin(p)?;
        history::scan(p);
        Ok(())
    })
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(target_os = "windows")]
pub(crate) fn move_to_recycle_bin(path: &std::path::Path) -> Result<(), String> {
    if std::fs::symlink_metadata(path).is_err() {
        return Err("El archivo ya no existe.".into());
    }
    let script = "$ErrorActionPreference = 'Stop'; \
        Add-Type -AssemblyName Microsoft.VisualBasic; \
        $p = $env:PYX_TRASH_PATH; \
        $ui = [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs; \
        $bin = [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin; \
        if (Test-Path -LiteralPath $p -PathType Container) { \
            [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, $ui, $bin) \
        } else { \
            [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, $ui, $bin) \
        }";
    let mut cmd = std::process::Command::new("powershell");
    cmd.args(["-NoProfile", "-NonInteractive", "-Command", script])
        .env("PYX_TRASH_PATH", path);
    quiet(&mut cmd);
    let out = cmd
        .output()
        .map_err(|e| format!("No se pudo usar la papelera de reciclaje: {e}"))?;
    if !out.status.success() || std::fs::symlink_metadata(path).is_ok() {
        let why = String::from_utf8_lossy(&out.stderr);
        let why = why.lines().find(|l| !l.trim().is_empty()).unwrap_or("").trim().to_string();
        return Err(format!("No se pudo enviar a la papelera de reciclaje. {why}").trim().to_string());
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn move_to_recycle_bin(_path: &std::path::Path) -> Result<(), String> {
    Err("En este sistema Pyx no usa la papelera.".into())
}

/// Delete a file or folder PERMANENTLY (see `trash_path` for the recycle bin).
#[tauri::command]
pub(crate) async fn remove_path(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = std::path::Path::new(&path);
        history::scan(p);
        if p.is_dir() {
            std::fs::remove_dir_all(p).map_err(|e| format!("No se pudo eliminar la carpeta: {e}"))?;
        } else {
            std::fs::remove_file(p).map_err(|e| format!("No se pudo eliminar el archivo: {e}"))?;
        }
        history::scan(p);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn create_file(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if std::path::Path::new(&path).exists() {
            return Err("Ya existe un archivo con ese nombre.".to_string());
        }
        std::fs::write(&path, "").map_err(|e| format!("No se pudo crear el archivo: {e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn create_dir(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::create_dir_all(&path).map_err(|e| format!("No se pudo crear la carpeta: {e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Start Explorer with its argument written VERBATIM, the path in quotes.
///
/// Explorer splits its command line at COMMAS, and Rust only quotes an
/// argument that contains a space: `C:\Obras\Puente,v2\informe.pdf` reached
/// Explorer bare, was cut at the comma, and "Mostrar en el Explorador" opened
/// the Documents folder instead (and "abrir" did nothing useful). Quoted, a
/// comma is part of the path. (A Windows path cannot contain a quote.)
#[cfg(target_os = "windows")]
pub(crate) fn explorer(raw: String) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    std::process::Command::new("explorer")
        .raw_arg(raw)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}
