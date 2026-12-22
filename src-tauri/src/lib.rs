mod cmd_files;
pub(crate) use cmd_files::*;
mod cmd_python;
pub(crate) use cmd_python::*;
mod cmd_paths;
pub(crate) use cmd_paths::*;
mod cmd_system;
pub(crate) use cmd_system::*;
mod cmd_ai;
pub(crate) use cmd_ai::*;

mod kernel;
mod latex;
mod pltx;
mod runtime;
mod synctex;
mod update;
mod workspace;
mod config;
mod history;
mod sheets;
mod ai;
mod mcp;

use kernel::KernelState;
use tauri::{Emitter, Manager};

/// Configure a child process so it never flashes a console window on Windows
/// GUI builds (python probes, the kernel, TeX passes, cmd /C…).
pub(crate) fn quiet(cmd: &mut std::process::Command) -> &mut std::process::Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd
}

/// Why a child process could not be STARTED, in words the user can act on.
///
/// The case that matters is Windows error 267, which reached the log as
/// "os error 267" and told nobody anything. It means the working directory
/// handed to CreateProcess is longer than MAX_PATH (260 characters), and it is
/// not a limitation Pyx can work around: the `\\?\` prefix lifts the length
/// limit for FILE paths, not for the directory a process is started in, and
/// neither the long-path registry switch nor the application manifest changes
/// that. The engine simply cannot be run from a folder that deep, so the only
/// real answer is to say so and name the folder.
pub(crate) fn spawn_error(what: &str, dir: Option<&std::path::Path>, e: &std::io::Error) -> String {
    #[cfg(windows)]
    {
        if e.raw_os_error() == Some(267) {
            if let Some(dir) = dir {
                let n = dir.as_os_str().len();
                return format!(
                    "No se pudo ejecutar {what}: la carpeta de trabajo tiene {n} caracteres y \
                     Windows no permite arrancar un programa en una carpeta de más de 260, \
                     aunque las rutas largas estén activadas.\n\n\
                     Mueve el proyecto a una ruta más corta (por ejemplo C:\\Proyectos\\…) \
                     y vuelve a compilar.\n\n\
                     Carpeta: {}",
                    dir.display()
                );
            }
            return format!(
                "No se pudo ejecutar {what}: la carpeta de trabajo supera el límite de 260 \
                 caracteres de Windows. Mueve el proyecto a una ruta más corta."
            );
        }
    }
    let _ = dir;
    format!("No se pudo ejecutar {what}: {e}")
}

// HEAVY commands are `async` + `spawn_blocking`: synchronous Tauri commands
// run ON THE MAIN THREAD, so a 2-second xelatex pass or a long Python cell
// used to freeze the whole UI (typing blocked until the compile finished).
// Off the main thread, editing stays fluid while compiles run in background.

#[tauri::command]
async fn detect_env() -> Result<latex::EnvInfo, String> {
    tauri::async_runtime::spawn_blocking(latex::detect_env)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn compile_latex(
    path: String,
    project_dir: String,
    engine: String,
    passes: u32,
    jobname: Option<String>,
    search_dirs: Option<Vec<String>>,
    clean: Option<bool>,
    warm: Option<bool>,
    prewarm: Option<bool>,
    gen: Option<u64>,
    fast_pdf: Option<bool>,
) -> Result<latex::CompileResult, String> {
    // Absent = fast: what every caller that predates the option gets.
    latex::set_fast_pdf(fast_pdf.unwrap_or(true));
    let (res, next) = tauri::async_runtime::spawn_blocking(move || {
        let opts = latex::CompileOpts {
            jobname,
            search_dirs: search_dirs.unwrap_or_default(),
            clean_first: clean.unwrap_or(false),
            use_warm: warm.unwrap_or(false),
            // Absent = as before this argument existed: follows `warm`.
            prewarm: if prewarm.or(warm).unwrap_or(false) { latex::Prewarm::Later } else { latex::Prewarm::No },
            gen: gen.unwrap_or(0),
        };
        latex::compile_with(&path, &project_dir, &engine, passes, opts)
    })
    .await
    .map_err(|e| e.to_string())??;
    // The next compile's engine starts once this result is on its way to the
    // window, not before (latex.rs, PrewarmJob).
    if let Some(job) = next {
        job.start_later();
    }
    Ok(res)
}

/// Shared session hosted from this window: lock the TeX engines down (no
/// shell escape, no reading outside the project). See latex.rs.
#[tauri::command]
fn collab_restrict(on: bool, paranoid: Option<bool>) {
    latex::set_restricted(on, paranoid.unwrap_or(true));
}

/// ChkTeX style warnings for the text on screen (opt-in, latex-lint-ext.js).
#[tauri::command]
async fn chktex_lint(text: String) -> Result<Vec<latex::ChkHit>, String> {
    tauri::async_runtime::spawn_blocking(move || latex::chktex(&text))
        .await
        .map_err(|e| e.to_string())?
}

/// The clipboard's text, read by Pyx itself: the WebView's own
/// navigator.clipboard.readText() made Edge ask «allow this site to see the
/// clipboard?» at every right-click paste.
#[cfg(windows)]
fn read_clipboard_text() -> Option<String> {
    use windows_sys::Win32::System::DataExchange::{CloseClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard};
    use windows_sys::Win32::System::Memory::{GlobalLock, GlobalUnlock};
    const CF_UNICODETEXT: u32 = 13;
    unsafe {
        if IsClipboardFormatAvailable(CF_UNICODETEXT) == 0 {
            return Some(String::new());
        }
        // another program may hold it for a moment
        let mut opened = false;
        for _ in 0..20 {
            if OpenClipboard(std::ptr::null_mut()) != 0 {
                opened = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        if !opened {
            return None;
        }
        let h = GetClipboardData(CF_UNICODETEXT);
        let mut out = None;
        if !h.is_null() {
            let p = GlobalLock(h) as *const u16;
            if !p.is_null() {
                let mut len = 0usize;
                while *p.add(len) != 0 {
                    len += 1;
                }
                out = Some(String::from_utf16_lossy(std::slice::from_raw_parts(p, len)));
                GlobalUnlock(h);
            }
        }
        CloseClipboard();
        out
    }
}
#[cfg(not(windows))]
fn read_clipboard_text() -> Option<String> {
    None
}

/// The clipboard's text for the editor's context menu (None: ask the WebView).
#[tauri::command]
async fn clipboard_read_text() -> Option<String> {
    tauri::async_runtime::spawn_blocking(read_clipboard_text).await.ok().flatten()
}

/// The latest release on GitHub, and the installer for this system.
#[tauri::command]
async fn update_check(channel: Option<String>) -> Result<update::UpdateInfo, String> {
    let channel = channel.unwrap_or_else(|| "auto".into());
    tauri::async_runtime::spawn_blocking(move || update::check(&channel))
        .await
        .map_err(|e| e.to_string())?
}

/// Download the installer and verify it against the published SHA-256. Pyx
/// stays open: nothing is run until `update_install`.
#[tauri::command]
async fn update_download(asset: update::Asset) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || update::download(asset))
        .await
        .map_err(|e| e.to_string())?
}

/// Start the installer `update_download` verified, then close Pyx (the
/// installer replaces it and opens the new version). `app.exit` does not go
/// through the window's close request, so the window asks about unsaved
/// documents itself, right before calling this — after the download, not
/// before it, because the user keeps working while it runs.
#[tauri::command]
async fn update_install(app: tauri::AppHandle, reopen: Option<bool>) -> Result<(), String> {
    let reopen = reopen.unwrap_or(true);
    tauri::async_runtime::spawn_blocking(move || update::launch(reopen))
        .await
        .map_err(|e| e.to_string())??;
    app.exit(0);
    Ok(())
}

/// Stop the LaTeX run in flight (and the PDF driver it started).
///
/// `async`: a synchronous command runs on the UI thread, and stopping a
/// compile can mean running `taskkill` and waiting for it — with the window
/// frozen meanwhile, on the one click whose whole point is to get it back.
#[tauri::command]
async fn compile_cancel() -> bool {
    tauri::async_runtime::spawn_blocking(latex::cancel).await.unwrap_or(false)
}

/// The bytes of a compiled PDF, for the viewers.
///
/// Read from the copy made when the compile ended (latex.rs, "A PDF nobody is
/// writing"), never from the file the engine may be rewriting at this very
/// moment — the next compile starts as soon as the last one ends, while the
/// viewer is still loading. For any other PDF this is `read_file_bytes`.
#[tauri::command]
async fn read_pdf(path: String) -> Result<tauri::ipc::Response, String> {
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        let src = latex::pdf_source(&path);
        std::fs::read(&src).map_err(|e| format!("No se pudo leer {path}: {e}"))
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Open a compiled PDF in the system's PDF application — a COPY of it, kept up
/// to date after every compile. Handing over the engine's own file let a
/// reader that locks what it shows (Acrobat) block every later compile.
#[tauri::command]
async fn open_pdf_external(path: String) -> Result<(), String> {
    let copy = tauri::async_runtime::spawn_blocking(move || latex::external_pdf(&path))
        .await
        .map_err(|e| e.to_string())??;
    open_external(copy)
}

/// Copy a file. Used to export the compiled PDF out of the project's working
/// directory, which is the only way it leaves: the build output no longer sits
/// next to the document, so "save a copy" has to be an explicit action.
#[tauri::command]
async fn copy_file(from: String, to: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        // A compiled PDF is exported from the copy made when its compile ended
        // (latex.rs): the engine's own file may be half-written by the next.
        let src = if from.to_ascii_lowercase().ends_with(".pdf") {
            latex::pdf_source(&from)
        } else {
            std::path::PathBuf::from(&from)
        };
        std::fs::copy(&src, &to)
            .map(|_| ())
            .map_err(|e| format!("No se pudo copiar el archivo: {e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The working directory for a project, created if needed.
///
/// Everything the build produces lives here, outside the user's folder: the
/// `.build.tex` copies, the engine's scratch, the PDF and the SyncTeX index.
#[tauri::command]
async fn build_dir(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        workspace::ensure_build_dir(&path).map(|p| p.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Values of an Excel workbook or a CSV for \\celda (sheets.rs).
#[tauri::command]
async fn sheet_values(path: String, sheet: Option<String>, refs: Vec<String>) -> Result<Vec<sheets::Cells>, String> {
    tauri::async_runtime::spawn_blocking(move || sheets::values(&path, sheet, &refs)).await.map_err(|e| e.to_string())?
}

/// Where the cells a project places went since the last look (inserted or
/// deleted rows and columns in Excel); `commit` takes a new look (sheets.rs).
#[tauri::command]
async fn sheet_track(project: String, path: String, sheet: Option<String>, refs: Vec<String>, commit: bool) -> Result<Vec<sheets::Track>, String> {
    tauri::async_runtime::spawn_blocking(move || sheets::track(&project, &path, sheet, &refs, commit)).await.map_err(|e| e.to_string())?
}

/// Ctrl+click on a \\celda{D18}: the workbook in Excel, on that sheet and
/// cell. A workbook already open in Excel is brought forward and moved there;
/// otherwise Excel opens it. Without Excel (or off Windows) the file opens in
/// whatever program the system has for it.
#[tauri::command]
async fn open_excel_at(path: String, sheet: String, cell: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "windows")]
        {
            // Excel's own automation (the same as a macro would use). The
            // values travel in environment variables, never inside the script.
            const SCRIPT: &str = "$ErrorActionPreference='Stop';\
                $p=[IO.Path]::GetFullPath($env:PYX_XL_PATH); $s=$env:PYX_XL_SHEET; $c=$env:PYX_XL_CELL;\
                $xl=$null; try { $xl=[Runtime.InteropServices.Marshal]::GetActiveObject('Excel.Application') } catch {}\
                $wb=$null; if ($xl) { foreach ($w in $xl.Workbooks) { if ($w.FullName -ieq $p) { $wb=$w } } }\
                if (-not $wb) { if (-not $xl) { $xl=New-Object -ComObject Excel.Application }; $wb=$xl.Workbooks.Open($p) }\
                $xl.Visible=$true; $xl.WindowState=-4137;\
                $ws=$wb.ActiveSheet; if ($s) { $ws=$wb.Worksheets.Item($s) }; $ws.Activate();\
                if ($c) { try { $r=$ws.Range($c) } catch { $r=$wb.Names.Item($c).RefersToRange }; $xl.Goto($r, $true); $r.Select() | Out-Null }";
            let mut cmd = std::process::Command::new("powershell");
            cmd.args(["-NoProfile", "-NonInteractive", "-STA", "-Command", SCRIPT])
                .env("PYX_XL_PATH", path.replace('/', "\\"))
                .env("PYX_XL_SHEET", &sheet)
                .env("PYX_XL_CELL", cell.replace('$', ""));
            quiet(&mut cmd);
            let ok = cmd.output().map(|o| o.status.success()).unwrap_or(false);
            if !ok {
                // No Excel: the file in its usual program, at least.
                return open_external(path);
            }
            Ok(())
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = (&sheet, &cell);
            open_external(path)
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The desktop shortcut the installer made is «Pyx.lnk» (Tauri names it after
/// the product, and the product name cannot carry the version without each
/// version installing into a folder of its own). Renamed here to «Pyx 2.2.1»,
/// so the version is seen at a glance; one left by an older version
/// («Pyx 2.2.0.lnk») is renamed too. Only shortcuts called exactly that.
#[cfg(windows)]
fn versioned_desktop_shortcut(desk: &std::path::Path) {
    let want = format!("Pyx {}.lnk", env!("CARGO_PKG_VERSION"));
    let Ok(list) = std::fs::read_dir(desk) else { return };
    let ours = |n: &str| {
        n == "Pyx.lnk"
            || n.strip_prefix("Pyx ").and_then(|r| r.strip_suffix(".lnk")).is_some_and(|v| {
                let parts: Vec<&str> = v.split('.').collect();
                parts.len() == 3 && parts.iter().all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))
            })
    };
    let target = desk.join(&want);
    for e in list.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if name == want || !ours(&name) {
            continue;
        }
        if target.exists() {
            let _ = std::fs::remove_file(e.path());
        } else {
            let _ = std::fs::rename(e.path(), &target);
        }
    }
}

/// The sheets of a workbook, for the «Insertar archivo» dialog (sheets.rs).
#[tauri::command]
async fn sheet_names(path: String) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || sheets::sheet_names(&path)).await.map_err(|e| e.to_string())?
}

/// The UI language, for messages written by the Rust side.
#[tauri::command]
fn set_ui_lang(lang: String) {
    sheets::set_english(lang == "en");
}

/// The settings file (config.rs): its text, or null when there is none.
#[tauri::command]
async fn config_read() -> Option<String> {
    tauri::async_runtime::spawn_blocking(config::read).await.ok().flatten()
}

/// Write the settings file (config.rs).
#[tauri::command]
async fn config_write(text: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || config::write(&text)).await.map_err(|e| e.to_string())?
}

/// Where the settings file is (for «Abrir la carpeta de la configuración»).
#[tauri::command]
fn config_path() -> String {
    config::config_file().to_string_lossy().to_string()
}

/// Pyx's own files next to config.json: theme.css, templates/…, macros.json,
/// symbols.json (config.rs). `name` is relative to that folder.
#[tauri::command]
async fn userfile_read(name: String) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || config::read_file(&name)).await.ok().flatten()
}
#[tauri::command]
async fn userfile_write(name: String, text: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || config::write_file(&name, &text)).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn userfile_delete(name: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || config::delete_file(&name)).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn userfile_list(dir: String) -> Vec<String> {
    tauri::async_runtime::spawn_blocking(move || config::list_files(&dir)).await.unwrap_or_default()
}
/// The folder itself (absolute), to open it or to open one of its files.
#[tauri::command]
fn userfile_dir() -> String {
    config::config_dir().to_string_lossy().to_string()
}

/// Where Pyx keeps its things, for an AI that has to find its way around the
/// app (the manual, the examples, the guide for AIs, the settings folder).
#[tauri::command]
fn app_paths(app: tauri::AppHandle) -> serde_json::Value {
    let s = |p: &std::path::Path| p.to_string_lossy().to_string();
    let exe = std::env::current_exe().ok();
    let exe_dir = exe.as_ref().and_then(|e| e.parent().map(|d| d.to_path_buf()));
    let res = app.path().resource_dir().ok();
    let pick = |rel: &str| -> Option<String> {
        let r = res.as_ref()?.join(rel);
        r.exists().then(|| s(&r))
    };
    serde_json::json!({
        "version": env!("CARGO_PKG_VERSION"),
        "os": std::env::consts::OS,
        "exe_dir": exe_dir.as_deref().map(s),
        "resources": res.as_deref().map(s),
        "config": s(&config::config_dir()),
        "config_user": s(&config::user_dir()),
        "manual_es": pick("manual/Manual de usuario de Pyx.pdf"),
        "manual_en": pick("manual/Pyx user manual.pdf"),
        "examples_es": pick("ejemplos"),
        "examples_en": pick("examples"),
        "skill": pick("skill"),
    })
}

/// List the font FAMILIES installed on the system, for the editor's font
/// picker (so it shows every installed typeface, like Word — not a fixed few).
#[tauri::command]
async fn list_fonts() -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        #[cfg(target_os = "windows")]
        {
            let mut cmd = std::process::Command::new("powershell");
            cmd.args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Add-Type -AssemblyName System.Drawing; \
                 [System.Drawing.FontFamily]::Families | ForEach-Object { $_.Name }",
            ]);
            quiet(&mut cmd);
            let out = cmd.output().map_err(|e| e.to_string())?;
            let text = String::from_utf8_lossy(&out.stdout);
            let mut v: Vec<String> = text
                .lines()
                .map(|l| l.trim().to_string())
                .filter(|l| !l.is_empty())
                .collect();
            v.sort_by_key(|s| s.to_lowercase());
            v.dedup();
            Ok(v)
        }
        #[cfg(not(target_os = "windows"))]
        {
            Ok(Vec::new())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// SyncTeX inverse search: PDF point → source file + line (Ctrl+click).
#[tauri::command]
async fn synctex_edit(
    pdf: String,
    page: u32,
    x: f64,
    y: f64,
) -> Result<latex::SyncTexHit, String> {
    // The PDF and its SyncTeX index live side by side in the project's working
    // directory, which is where the CLI looks — nothing to stage first.
    tauri::async_runtime::spawn_blocking(move || latex::synctex_edit(&pdf, page, x, y))
    .await
    .map_err(|e| e.to_string())?
}

/// The table cells around a point of the PDF, innermost first (synctex.rs).
#[tauri::command]
async fn synctex_table(pdf: String, page: u32, x: f64, y: f64) -> Result<Vec<synctex::TableHit>, String> {
    tauri::async_runtime::spawn_blocking(move || synctex::index_for(&pdf).map(|i| i.tables_at(page, x, y)).unwrap_or_default())
        .await
        .map_err(|e| e.to_string())
}

/// SyncTeX forward search: source file + line → PDF page/position.
#[tauri::command]
async fn synctex_view(
    tex: String,
    line: u32,
    pdf: String,
) -> Result<latex::SyncTexLoc, String> {
    tauri::async_runtime::spawn_blocking(move || latex::synctex_view(&tex, line, &pdf))
    .await
    .map_err(|e| e.to_string())?
}

/// Open a `.pltx` container (ZIP). Returns `{is_zip, source, outputs}`; when it
/// is a zip the bundled build artifacts are extracted next to it. Legacy
/// plain-text `.pltx` reports `is_zip=false` (the JS side decodes it as text).
#[tauri::command]
async fn pltx_read(path: String, restore: Option<bool>) -> Result<pltx::PltxRead, String> {
    // Absent = a plain read. Only opening a document restores its working
    // directory (see pltx::read for what went wrong when every read did).
    let restore = restore.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || pltx::read(&path, restore))
        .await
        .map_err(|e| e.to_string())?
}

/// Save a `.pltx` container: pack source + cell results + loose build artifacts
/// into the zip (PDF excluded) and clean the loose files from the folder.
#[tauri::command]
async fn pltx_write(
    path: String,
    source: String,
    outputs: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        history::tracked(&path, || source.clone(), || pltx::write(&path, &source, outputs.as_deref()))
    })
        .await
        .map_err(|e| e.to_string())?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // `Pyx --mcp-stdio`: the door an AI client (Claude Desktop) launches. It
    // talks to the Pyx that is already open and must not start a second app
    // (nor reach the single-instance check, which would hand it to the
    // running window and exit).
    if std::env::args().any(|a| a == "--mcp-stdio") {
        mcp::stdio_bridge();
        return;
    }
    tauri::Builder::default()
        // A second launch (double-clicking another .pltx) must open that
        // document in the RUNNING window, not start a second copy of the app
        // with its own Python kernel.
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
            emit_open(app, documents_in(argv));
        }))
        .plugin(tauri_plugin_dialog::init())
        .manage(KernelState::default())
        .setup(|app| {
            mcp::set_app(app.handle().clone());
            ai::set_app(app.handle().clone());
            // Pyx's own files the same in the app folder and the user folder
            // (config.rs: what was edited in one is not lost to an update).
            std::thread::spawn(config::sync_all);
            // Data that earlier versions kept in the program folder moves to
            // the data folder, before anything reads it (runtime.rs).
            runtime::migrate_old_data();
            // What a session that did not end cleanly left in the working
            // directories (aux files, logs, PDFs): gone before anything compiles.
            workspace::purge_stale();
            // Old kernel scripts, off the main thread.
            std::thread::spawn(runtime::tidy_data);
            cmd_system::open_main_window(app.handle())?;
            // …and on the desktop: its shortcut is called «Pyx 2.2.1».
            #[cfg(windows)]
            if let Ok(desk) = app.path().desktop_dir() {
                std::thread::spawn(move || versioned_desktop_shortcut(&desk));
            }
            // Cold start: the document the OS launched us with.
            emit_open(app.handle(), documents_in(std::env::args()));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            detect_env,
            compile_latex,
            compile_cancel,
            read_pdf,
            open_pdf_external,
            chktex_lint,
            collab_restrict,
            build_dir,
            config_read,
            sheet_values,
            sheet_track,
            mcp_start,
            mcp_stop,
            mcp_status,
            mcp_reply,
            mcp_new_token,
            mcp_cache_tools,
            ai_clients,
            ai_connect,
            ai_disconnect,
            ai_running,
            ai_quit,
            ai_launch,
            ai_probe_local,
            ai_models,
            ai_local_installed,
            ai_start_local,
            ai_http_stream,
            ai_http_cancel,
            mcp_exe_path,
            sheet_names,
            open_excel_at,
            set_ui_lang,
            config_write,
            config_path,
            userfile_read,
            userfile_write,
            userfile_delete,
            userfile_list,
            userfile_dir,
            app_paths,
            copy_file,
            synctex_edit,
            synctex_table,
            synctex_view,
            pltx_read,
            pltx_write,
            history::history_list,
            history::history_text,
            history::history_look,
            history::history_note,
            list_fonts,
            read_file_bytes,
            write_text,
            write_bytes,
            path_exists,
            read_dir,
            project_texts,
            languagetool_check,
            install_tectonic,
            setup_python,
            install_packages,
            file_stamps,
            read_sources,
            read_notebook,
            kernel_start,
            kernel_exec,
            kernel_reset,
            kernel_set_python,
            kernel_interrupt,
            list_pythons,
            reveal_in_explorer,
            open_external,
            open_viewer_window,
            rename_path,
            remove_path,
            trash_path,
            create_file,
            create_dir,
            run_command,
            terminal_stop,
            take_pending_open,
            update_check,
            clipboard_read_text,
            update_download,
            update_install,
        ])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                match window.label() {
                    // The kernel dies with the MAIN window only — closing the
                    // auxiliary PDF viewer must never kill the interpreter
                    // (it used to: this handler ran for EVERY window).
                    "main" => {
                        // The engine paused for the next compile goes too.
                        latex::drop_warm();
                        if let Some(state) = window.try_state::<KernelState>() {
                            let _ = kernel::shutdown(&state.handle());
                        }
                        // The PDF viewer and the detached tabs: nothing of
                        // Pyx stays open without its main window.
                        for w in window.app_handle().webview_windows().values() {
                            let _ = w.destroy();
                        }
                        // The session's LaTeX working files go with it.
                        workspace::purge_all();
                    }
                    // Tell the main window so it can bring its own pane back.
                    "pdf-viewer" => {
                        let _ = window.app_handle().emit("viewer:closed", ());
                    }
                    _ => {}
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running Pyx");
}

#[cfg(test)]
mod tests;
