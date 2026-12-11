//! Finding the TeX distribution and its engines, and SyncTeX in both directions.

use super::*;

#[derive(Serialize)]
pub struct EnvInfo {
    pub python: Option<String>,
    pub latex: Option<String>,
    pub engines: Vec<String>,
}

pub(crate) fn runs(cmd: &str) -> bool {
    let mut c = Command::new(cmd);
    c.arg("--version").stdout(Stdio::null()).stderr(Stdio::null());
    crate::quiet(&mut c);
    c.status().map(|s| s.success()).unwrap_or(false)
}

/// Directories where a TeX engine binary commonly lives on Windows. GUI
/// processes don't always inherit the user PATH (where a per-user MiKTeX adds
/// itself), so we scan these as a fallback.
pub(crate) fn tex_dirs() -> Vec<PathBuf> {
    // The Tectonic Pyx downloads itself when no LaTeX is installed (runtime.rs).
    let mut dirs = vec![crate::runtime::tectonic_dir()];
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        dirs.push(PathBuf::from(&local).join(r"Programs\MiKTeX\miktex\bin\x64"));
    }
    if let Ok(up) = std::env::var("USERPROFILE") {
        dirs.push(PathBuf::from(&up).join(r"AppData\Local\Programs\MiKTeX\miktex\bin\x64"));
    }
    if let Ok(pf) = std::env::var("ProgramFiles") {
        dirs.push(PathBuf::from(&pf).join(r"MiKTeX\miktex\bin\x64"));
    }
    dirs.push(PathBuf::from(r"C:\Program Files\MiKTeX\miktex\bin\x64"));
    dirs.push(PathBuf::from(r"C:\Program Files (x86)\MiKTeX\miktex\bin\x64"));
    for year in ["2026", "2025", "2024", "2023"] {
        dirs.push(PathBuf::from(format!(r"C:\texlive\{year}\bin\windows")));
        dirs.push(PathBuf::from(format!(r"C:\texlive\{year}\bin\win32")));
    }
    // macOS: GUI apps launched from Finder get a MINIMAL PATH that excludes
    // MacTeX and Homebrew — resolve them by their canonical locations.
    #[cfg(target_os = "macos")]
    {
        dirs.push(PathBuf::from("/Library/TeX/texbin")); // MacTeX symlinks
        dirs.push(PathBuf::from("/opt/homebrew/bin"));
        dirs.push(PathBuf::from("/usr/local/bin"));
    }
    // Linux: TeX Live from the distro or from tug.org's installer.
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        dirs.push(PathBuf::from("/usr/bin"));
        dirs.push(PathBuf::from("/usr/local/bin"));
        for year in ["2026", "2025", "2024", "2023"] {
            dirs.push(PathBuf::from(format!("/usr/local/texlive/{year}/bin/x86_64-linux")));
        }
    }
    dirs
}

/// Where each tool was found, for the life of the process.
///
/// Answering "is xelatex on PATH?" means STARTING it (`xelatex --version`),
/// and that ran on every compile and on every SyncTeX Ctrl+click. With MiKTeX
/// on Windows one such probe costs 100–500 ms — paid before the engine even
/// began, on the compile a typing pause fires. Only hits are kept: a TeX
/// distribution installed while Pyx is open is still found on the next try.
pub(crate) static RESOLVED: std::sync::Mutex<Option<std::collections::HashMap<String, String>>> =
    std::sync::Mutex::new(None);

/// Resolve a TeX engine to a runnable command: the bare name if it's on PATH,
/// otherwise a full path from a known install location. Returns None if absent.
pub fn resolve_engine(name: &str) -> Option<String> {
    if let Some(hit) = RESOLVED.lock().ok().and_then(|g| g.as_ref().and_then(|m| m.get(name).cloned())) {
        return Some(hit);
    }
    let found = probe_engine(name)?;
    if let Ok(mut g) = RESOLVED.lock() {
        g.get_or_insert_with(Default::default).insert(name.to_string(), found.clone());
    }
    Some(found)
}

/// Forget a resolved tool (it could not be started from where it was found).
pub(crate) fn forget_engine(name: &str) {
    if let Ok(mut g) = RESOLVED.lock() {
        if let Some(m) = g.as_mut() {
            m.remove(name);
        }
    }
}

pub(crate) fn probe_engine(name: &str) -> Option<String> {
    if runs(name) {
        return Some(name.to_string());
    }
    let exe = if cfg!(windows) { format!("{name}.exe") } else { name.to_string() };
    for dir in tex_dirs() {
        let p = dir.join(&exe);
        if p.exists() {
            return Some(p.to_string_lossy().to_string());
        }
    }
    None
}

pub(crate) fn engine_works(name: &str) -> bool {
    resolve_engine(name).is_some()
}

/// Report which interpreters/engines are available so the UI can show status
/// and disable actions that cannot run.
pub fn detect_env() -> EnvInfo {
    let python = crate::kernel::find_python();

    let mut engines = Vec::new();
    for e in ["xelatex", "pdflatex", "lualatex", "tectonic"] {
        if engine_works(e) {
            engines.push(e.to_string());
        }
    }
    let latex = engines.first().cloned();

    EnvInfo {
        python,
        latex,
        engines,
    }
}

#[derive(Serialize)]
pub struct SyncTexHit {
    pub input: String,
    pub line: u32,
    pub column: i32,
}

#[derive(serde::Serialize)]
pub struct SyncTexLoc {
    pub page: u32,
    pub x: f64,
    pub y: f64,
}

/// Forward search (source line → PDF position) via `synctex view`.
/// Returns the first record: page + x/y in PDF points from the page's
/// top-left corner (the viewer scrolls there and flashes a marker).
pub fn synctex_view(tex: &str, line: u32, pdf: &str) -> Result<SyncTexLoc, String> {
    // The index itself first (synctex.rs): no process, and it works where no
    // `synctex` program exists (Tectonic).
    if let Some((page, x, y)) = crate::synctex::index_for(pdf).and_then(|i| i.view(tex, line)) {
        return Ok(SyncTexLoc { page, x, y });
    }
    let cmd = resolve_engine("synctex")
        .ok_or("No se encontró «synctex» (instala MiKTeX o TeX Live).")?;
    let mut c = Command::new(&cmd);
    c.arg("view")
        .arg("-i")
        .arg(format!("{line}:1:{tex}"))
        .arg("-o")
        .arg(pdf);
    crate::quiet(&mut c);
    let out = c
        .output()
        .map_err(|e| format!("No se pudo ejecutar synctex: {e}"))?;
    let text = String::from_utf8_lossy(&out.stdout);

    let mut page: Option<u32> = None;
    let mut x: Option<f64> = None;
    let mut y: Option<f64> = None;
    for l in text.lines() {
        if let Some(v) = l.strip_prefix("Page:") {
            if page.is_none() {
                page = v.trim().parse().ok();
            }
        } else if let Some(v) = l.strip_prefix("x:") {
            if x.is_none() {
                x = v.trim().parse().ok();
            }
        } else if let Some(v) = l.strip_prefix("y:") {
            if y.is_none() {
                y = v.trim().parse().ok();
            }
        }
        if page.is_some() && x.is_some() && y.is_some() {
            break;
        }
    }
    match page {
        Some(p) => Ok(SyncTexLoc { page: p, x: x.unwrap_or(0.0), y: y.unwrap_or(0.0) }),
        None => Err("SyncTeX no encontró esa línea (recompila el documento).".into()),
    }
}

/// Inverse search (PDF position → source line) via the `synctex` CLI that
/// ships with MiKTeX/TeX Live. `x`/`y` are PDF points from the page's
/// top-left corner — the same coordinate system synctex reports.
pub fn synctex_edit(pdf: &str, page: u32, x: f64, y: f64) -> Result<SyncTexHit, String> {
    if let Some((input, line)) = crate::synctex::index_for(pdf).and_then(|i| i.edit(page, x, y)) {
        return Ok(SyncTexHit { input, line, column: -1 });
    }
    let cmd = resolve_engine("synctex")
        .ok_or("No se encontró «synctex» (instala MiKTeX o TeX Live).")?;
    let mut c = Command::new(&cmd);
    c.arg("edit")
        .arg("-o")
        .arg(format!("{page}:{x:.2}:{y:.2}:{pdf}"));
    crate::quiet(&mut c);
    let out = c
        .output()
        .map_err(|e| format!("No se pudo ejecutar synctex: {e}"))?;
    let text = String::from_utf8_lossy(&out.stdout);

    let mut input: Option<String> = None;
    let mut line: Option<u32> = None;
    let mut column: i32 = -1;
    for l in text.lines() {
        if let Some(v) = l.strip_prefix("Input:") {
            if input.is_none() {
                input = Some(v.trim().to_string());
            }
        } else if let Some(v) = l.strip_prefix("Line:") {
            if line.is_none() {
                line = v.trim().parse().ok();
            }
        } else if let Some(v) = l.strip_prefix("Column:") {
            if column < 0 {
                column = v.trim().parse().unwrap_or(-1);
            }
        }
        if input.is_some() && line.is_some() {
            break;
        }
    }
    match (input, line) {
        (Some(i), Some(l)) => Ok(SyncTexHit { input: i, line: l, column }),
        _ => Err("SyncTeX no encontró esa posición (recompila el documento).".into()),
    }
}
