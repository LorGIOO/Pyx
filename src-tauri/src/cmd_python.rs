//! Commands: installing Tectonic and Python, the grammar server, the Python kernel.

use super::*;

/// Download Tectonic into Pyx's data folder (no LaTeX installed).
#[tauri::command]
pub(crate) async fn install_tectonic(app: tauri::AppHandle) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || runtime::install_tectonic(&setup_say(&app)))
        .await
        .map_err(|e| e.to_string())?
}

/// Create Pyx's own Python environment with the scientific stack (uv).
#[tauri::command]
pub(crate) async fn setup_python(app: tauri::AppHandle, packages: Option<Vec<String>>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || runtime::setup_python(&setup_say(&app), &packages.unwrap_or_default()))
        .await
        .map_err(|e| e.to_string())?
}

/// Install packages into the interpreter the kernel runs.
#[tauri::command]
pub(crate) async fn install_packages(app: tauri::AppHandle, python: String, packages: Vec<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || runtime::install_packages(&setup_say(&app), &python, &packages))
        .await
        .map_err(|e| e.to_string())?
}

/// Grammar check with a LanguageTool server (grammar.js): `server` is its base
/// URL. Through the system's curl, like the other downloads; the text goes on
/// stdin, never on a command line.
#[tauri::command]
pub(crate) async fn languagetool_check(server: String, language: String, text: String, disabled: String) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        use std::io::Write;
        use std::process::{Command, Stdio};
        let base = server.trim().trim_end_matches('/');
        if !(base.starts_with("http://") || base.starts_with("https://")) {
            return Err("La dirección del servidor debe empezar por http:// o https://".into());
        }
        let url = if base.ends_with("/v2/check") { base.to_string() } else { format!("{base}/v2/check") };
        let mut cmd = Command::new("curl");
        cmd.args(["-s", "--max-time", "20", "-X", "POST", &url,
                  "--data-urlencode", &format!("language={language}"),
                  "--data-urlencode", &format!("disabledRules={disabled}"),
                  "--data-urlencode", "text@-"])
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        quiet(&mut cmd);
        let mut child = cmd.spawn().map_err(|e| format!("No se pudo ejecutar curl: {e}"))?;
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(text.as_bytes());
        }
        let out = child.wait_with_output().map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err("LanguageTool no respondió.".into());
        }
        serde_json::from_slice(&out.stdout).map_err(|_| "Respuesta de LanguageTool no válida.".to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn kernel_start(state: tauri::State<'_, KernelState>) -> Result<serde_json::Value, String> {
    let k = state.handle();
    tauri::async_runtime::spawn_blocking(move || kernel::start(&k))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn kernel_exec(
    state: tauri::State<'_, KernelState>,
    req: serde_json::Value,
) -> Result<tauri::ipc::Response, String> {
    let k = state.handle();
    // The kernel's response frame crosses to the window as RAW BYTES (an
    // ArrayBuffer there, parsed once by platform.js) — never re-parsed and
    // re-serialized on the way, which doubled the cost of every big result.
    let raw = tauri::async_runtime::spawn_blocking(move || kernel::exec_raw(&k, req))
        .await
        .map_err(|e| e.to_string())??;
    Ok(tauri::ipc::Response::new(raw.into_bytes()))
}

#[tauri::command]
pub(crate) async fn kernel_reset(state: tauri::State<'_, KernelState>) -> Result<serde_json::Value, String> {
    let k = state.handle();
    tauri::async_runtime::spawn_blocking(move || kernel::reset(&k))
        .await
        .map_err(|e| e.to_string())?
}


/// Set the interpreter the kernel uses (None = automatic) and respawn it.
#[tauri::command]
pub(crate) async fn kernel_set_python(
    state: tauri::State<'_, KernelState>,
    path: Option<String>,
) -> Result<serde_json::Value, String> {
    kernel::set_python_override(path);
    let k = state.handle();
    tauri::async_runtime::spawn_blocking(move || {
        let _ = kernel::shutdown(&k);
        kernel::start(&k)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Interrupt a running cell.
///
/// `hard = false` (the default path) is a Jupyter-style SOFT interrupt: the
/// kernel raises `KeyboardInterrupt` inside the running cell and the session's
/// variables survive. `hard = true` kills the process, for the rare cell that
/// never yields to Python (a C extension in a tight loop).
#[tauri::command]
pub(crate) async fn kernel_interrupt(hard: Option<bool>) -> Result<(), String> {
    let hard = hard.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        if hard {
            kernel::interrupt_hard();
        } else {
            kernel::interrupt_soft();
        }
    })
    .await
    .map_err(|e| e.to_string())
}

/// List usable Python interpreters for the picker.
#[tauri::command]
pub(crate) async fn list_pythons() -> Result<Vec<kernel::PyProbe>, String> {
    tauri::async_runtime::spawn_blocking(kernel::list_interpreters)
        .await
        .map_err(|e| e.to_string())
}
