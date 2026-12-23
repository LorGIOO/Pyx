//! Commands: opening things outside Pyx (apps, windows, the explorer), the terminal,
//! and the documents the system asked Pyx to open.

use super::*;

/// Open a file in its default application as a separate window (the PDF viewer's
/// "floating window" tool opens the compiled PDF this way).
#[tauri::command]
pub(crate) fn open_external(path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        // A link (https://…, mailto:…) goes as it is; a file path with the
        // backslashes Explorer expects.
        let is_url = path.contains("://") || path.to_ascii_lowercase().starts_with("mailto:");
        let target = if is_url { path.clone() } else { path.replace('/', "\\") };
        explorer(format!("\"{}\"", target.replace('"', "")))?;
    }
    #[cfg(unix)]
    {
        std::process::Command::new("xdg-open")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Chromium switches of every window. Tauri's own defaults (the first one),
/// plus smooth scrolling off: the PDF viewer scrolls natively now — on the
/// compositor, never waiting for the main thread — and a wheel notch must
/// move the page at once, the way a native reader does, not glide to it.
/// Keep in sync with `additionalBrowserArgs` in tauri.conf.json.
pub(crate) const BROWSER_ARGS: &str =
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --disable-smooth-scrolling";

/// The main window, built here from tauri.conf.json (`create: false`) because
/// `on_new_window` can only be set on a builder.
///
/// A tab taken out of Pyx is a `window.open("/detached.html#doc-N")` of the
/// main window: an empty page of the app's own origin where the main window
/// draws an editor, so both share one document, one kernel and one compile
/// (js/solid/stores/detachStore.js). Every other `window.open` is refused.
pub(crate) fn open_main_window(app: &tauri::AppHandle) -> tauri::Result<()> {
    use tauri::webview::NewWindowResponse;
    use tauri::{WebviewUrl, WebviewWindowBuilder};
    let config = app.config().app.windows[0].clone();
    let handle = app.clone();
    WebviewWindowBuilder::from_config(app, &config)?
        // The version in the window's own title: the taskbar and Alt+Tab
        // say which Pyx is running, not only the title bar drawn inside.
        .title(format!("Pyx {}", env!("CARGO_PKG_VERSION")))
        .on_new_window(move |url, features| {
            let label = url.fragment().unwrap_or_default();
            let ours = matches!(url.host_str(), Some("localhost" | "tauri.localhost"))
                && url.path() == "/detached.html";
            if !ours || !label.starts_with("doc-") {
                return NewWindowResponse::Deny;
            }
            WebviewWindowBuilder::new(&handle, label, WebviewUrl::App("detached.html".into()))
                .additional_browser_args(BROWSER_ARGS)
                .window_features(features)
                .min_inner_size(360.0, 240.0)
                .decorations(false) // its bar is drawn too (TitleBar.jsx, PaneTitleBar)
                .title("Pyx")
                .build()
                .map(|window| NewWindowResponse::Create { window })
                .unwrap_or(NewWindowResponse::Deny)
        })
        .build()?;
    Ok(())
}

/// Detach the app's OWN PDF viewer into an auxiliary window: a second webview
/// running the same bundle, which renders only the viewer UI and loads the PDF.
///
/// MUST be `async`: creating a webview window from a synchronous command
/// deadlocks on Windows (known wry/WebView2 issue) — the window appeared but
/// its content never initialized (blank, no toolbar). Async commands run off
/// the main thread, avoiding the deadlock.
#[tauri::command]
pub(crate) async fn open_viewer_window(app: tauri::AppHandle, path: String) -> Result<(), String> {
    use tauri::{WebviewUrl, WebviewWindowBuilder};
    // Reuse a live viewer window: point it at the (possibly new) PDF and bring
    // it to front. Also avoids the close()/build() race on the same label.
    if let Some(w) = app.get_webview_window("pdf-viewer") {
        let _ = w.emit("viewer:load", &path);
        let _ = w.set_focus();
        return Ok(());
    }
    // NOTE: WebviewUrl::App treats its argument as a PATH, so a query string
    // gets percent-encoded and the page never loads (blank window). The PDF
    // path travels via an init script instead; it arrives percent-encoded
    // from the frontend, so it is safe inside a JS string literal.
    WebviewWindowBuilder::new(&app, "pdf-viewer", WebviewUrl::App("index.html".into()))
        .title("Pyx — Visor PDF")
        // The SAME browser arguments as the main window (tauri.conf.json):
        // WebView2 shares one environment per user-data folder and refuses a
        // second window that asks for different ones.
        .additional_browser_args(BROWSER_ARGS)
        .inner_size(920.0, 1000.0)
        .min_inner_size(420.0, 480.0)
        .decorations(true)
        // Serialized, not pasted: the path is a JS string literal here, and a
        // quote or backslash in it must not end the literal.
        .initialization_script(format!(
            "window.__PYX_VIEWER__={{pdf:{}}};",
            serde_json::to_string(&path).map_err(|e| e.to_string())?
        ))
        .build()
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Reveal a file in the OS file manager (used to open the compiled PDF folder).
#[tauri::command]
pub(crate) fn reveal_in_explorer(path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        // Explorer only selects a path written with backslashes.
        explorer(format!("/select,\"{}\"", path.replace('"', "").replace('/', "\\")))?;
    }
    #[cfg(unix)]
    {
        // No portable "select in file manager" on Linux — open the folder.
        let dir = std::path::Path::new(&path)
            .parent()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or(path.clone());
        std::process::Command::new("xdg-open")
            .arg(&dir)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Decide how to launch a terminal command. `pip`/`python` are run with the
/// same interpreter the kernel uses (so installs are visible to the cells),
/// launched directly to avoid shell-quoting pitfalls; anything else goes
/// through the OS shell so pipes, builtins, etc. work.
///
/// `python` is the interpreter the kernel is running, as the window knows it
/// (the one chosen in Configuración, or the detected one). The terminal used
/// to detect its own, so with a chosen interpreter `pip install` put the
/// package into a DIFFERENT Python than the cells import from — the install
/// "worked" and the cell still said the module was missing.
pub(crate) fn build_invocation(input: &str, python: Option<&str>) -> (String, Vec<String>) {
    let parts: Vec<String> = input.split_whitespace().map(|s| s.to_string()).collect();
    let first = parts.first().map(|s| s.as_str()).unwrap_or("");
    let interpreter = || {
        python
            .filter(|p| !p.trim().is_empty() && std::path::Path::new(p).exists())
            .map(str::to_string)
            .or_else(kernel::find_python)
    };
    if matches!(first, "pip" | "pip3") {
        if let Some(py) = interpreter() {
            let mut args = vec!["-m".to_string(), "pip".to_string()];
            args.extend(parts.iter().skip(1).cloned());
            return (py, args);
        }
    } else if matches!(first, "python" | "python3" | "py") {
        if let Some(py) = interpreter() {
            return (py, parts.iter().skip(1).cloned().collect());
        }
    }
    #[cfg(target_os = "windows")]
    {
        ("cmd".to_string(), vec!["/C".to_string(), input.to_string()])
    }
    #[cfg(not(target_os = "windows"))]
    {
        ("sh".to_string(), vec!["-c".to_string(), input.to_string()])
    }
}

/// PID of the terminal command in flight, for `terminal_stop`. One at a time:
/// the panel does not take another command while one runs.
pub(crate) static TERMINAL_PID: std::sync::Mutex<Option<u32>> = std::sync::Mutex::new(None);

/// Run a command for the in-app terminal, streaming stdout/stderr to the UI as
/// `terminal:line` events and the exit code as `terminal:done`.
///
/// `async` + `spawn_blocking` like every other heavy command: this one was
/// synchronous, i.e. on the MAIN thread, and resolving `pip`/`python` probes
/// the interpreters on the machine by running them — the whole window froze
/// for as long as that took, before the command had even started.
#[tauri::command]
pub(crate) async fn run_command(
    app: tauri::AppHandle,
    command: String,
    cwd: Option<String>,
    python: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || start_terminal_command(app, command, cwd, python))
        .await
        .map_err(|e| e.to_string())?
}

/// Stop the terminal command in flight, and everything it started (`cmd /C`
/// is only the parent of what the user actually ran). The waiting thread
/// then reports its exit through `terminal:done` as usual.
#[tauri::command]
pub(crate) async fn terminal_stop() -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let pid = TERMINAL_PID.lock().ok().and_then(|g| *g);
        let Some(pid) = pid else { return false };
        #[cfg(windows)]
        {
            let mut c = std::process::Command::new("taskkill");
            c.args(["/PID", &pid.to_string(), "/F", "/T"]);
            quiet(&mut c);
            let _ = c.status();
        }
        #[cfg(not(windows))]
        {
            let _ = std::process::Command::new("kill").arg("-9").arg(pid.to_string()).status();
        }
        true
    })
    .await
    .map_err(|e| e.to_string())
}

pub(crate) fn start_terminal_command(
    app: tauri::AppHandle,
    command: String,
    cwd: Option<String>,
    python: Option<String>,
) -> Result<(), String> {
    use std::io::{BufRead, BufReader};
    use std::process::{Command, Stdio};

    let input = command.trim().to_string();
    if input.is_empty() {
        let _ = app.emit("terminal:done", 0);
        return Ok(());
    }

    let (program, args) = build_invocation(&input, python.as_deref());
    let mut cmd = Command::new(&program);
    cmd.args(&args);
    if let Some(dir) = cwd.as_ref() {
        if !dir.is_empty() {
            cmd.current_dir(dir);
        }
    }
    cmd.env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUTF8", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    quiet(&mut cmd);

    let mut child = cmd.spawn().map_err(|e| {
        let d = cwd.as_ref().filter(|s| !s.is_empty()).map(std::path::Path::new);
        spawn_error(&format!("«{program}»"), d, &e)
    })?;

    if let Some(out) = child.stdout.take() {
        let a = app.clone();
        std::thread::spawn(move || {
            // Bytes, not `lines()`: a line in the console's code page (not
            // UTF-8, as Windows tools print accents) was dropped; and an I/O
            // error ends the loop instead of spinning on it.
            for line in BufReader::new(out).split(b'\n').map_while(Result::ok) {
                let text = String::from_utf8_lossy(&line);
                let _ = a.emit("terminal:line", text.trim_end_matches('\r').to_string());
            }
        });
    }
    if let Some(err) = child.stderr.take() {
        let a = app.clone();
        std::thread::spawn(move || {
            // Bytes, not `lines()`: a line in the console's code page (not
            // UTF-8, as Windows tools print accents) was dropped; and an I/O
            // error ends the loop instead of spinning on it.
            for line in BufReader::new(err).split(b'\n').map_while(Result::ok) {
                let text = String::from_utf8_lossy(&line);
                let _ = a.emit("terminal:line", text.trim_end_matches('\r').to_string());
            }
        });
    }
    let pid = child.id();
    if let Ok(mut g) = TERMINAL_PID.lock() {
        *g = Some(pid);
    }
    let a = app.clone();
    std::thread::spawn(move || {
        let code = child.wait().ok().and_then(|s| s.code()).unwrap_or(-1);
        // Only this command's own entry: a later one may already be running.
        if let Ok(mut g) = TERMINAL_PID.lock() {
            if *g == Some(pid) {
                *g = None;
            }
        }
        let _ = a.emit("terminal:done", code);
    });

    Ok(())
}

/// Document paths handed to us on the command line.
///
/// The bundle registers `.pltx` as a file type, so double-clicking a document
/// launches the app with its path in argv. Nothing read it, which meant the
/// association opened Pyx on an empty, untitled document instead of the file
/// the user asked for.
pub(crate) fn documents_in(args: impl IntoIterator<Item = String>) -> Vec<String> {
    args.into_iter()
        .skip(1) // argv[0] is the executable
        .filter(|a| !a.starts_with('-'))
        .filter(|a| {
            let low = a.to_lowercase();
            low.ends_with(".pltx") || low.ends_with(".tex") || low.ends_with(".txt")
        })
        .filter(|a| std::path::Path::new(a).exists())
        .collect()
}

/// Hand a list of documents to the frontend, once it is listening.
pub(crate) fn emit_open(app: &tauri::AppHandle, paths: Vec<String>) {
    if paths.is_empty() {
        return;
    }
    let app = app.clone();
    // The webview may still be booting when a cold start delivers argv; the
    // frontend replays whatever arrived before it subscribed via `take_pending_open`.
    //
    // Only UNTIL it has asked: from then on it is listening, and the event
    // below is the delivery. The list kept growing with every document
    // opened from Explorer for the rest of the session, and nobody read it.
    if !OPEN_TAKEN.load(std::sync::atomic::Ordering::SeqCst) {
        if let Ok(mut g) = pending_open().lock() {
            g.extend(paths.clone());
        }
    }
    let _ = app.emit("app:open-files", paths);
}

/// Set once the frontend has collected the documents queued before it was up.
pub(crate) static OPEN_TAKEN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub(crate) static PENDING_OPEN: std::sync::OnceLock<std::sync::Mutex<Vec<String>>> =
    std::sync::OnceLock::new();
pub(crate) fn pending_open() -> &'static std::sync::Mutex<Vec<String>> {
    PENDING_OPEN.get_or_init(|| std::sync::Mutex::new(Vec::new()))
}

/// Documents that arrived before the frontend was ready to hear about them.
#[tauri::command]
pub(crate) fn take_pending_open() -> Vec<String> {
    OPEN_TAKEN.store(true, std::sync::atomic::Ordering::SeqCst);
    pending_open()
        .lock()
        .map(|mut g| std::mem::take(&mut *g))
        .unwrap_or_default()
}
