//! Commands: the MCP server (mcp.rs) and «Conectar una IA» (ai.rs).

use super::*;

/* ---------------- MCP: an AI assistant inside Pyx (mcp.rs) ---------------- */

#[tauri::command]
pub(crate) fn mcp_start(port: u16, token: String) -> Result<u16, String> {
    mcp::start(port, token)
}
#[tauri::command]
pub(crate) fn mcp_stop() {
    mcp::stop()
}
#[tauri::command]
pub(crate) fn mcp_status() -> serde_json::Value {
    mcp::status()
}
#[tauri::command]
pub(crate) fn mcp_reply(id: u64, result: serde_json::Value) {
    mcp::reply(id, result)
}
#[tauri::command]
pub(crate) fn mcp_new_token() -> String {
    mcp::new_token()
}
#[tauri::command]
pub(crate) fn mcp_cache_tools(tools: serde_json::Value) {
    mcp::cache_tools(tools)
}

/* ---------------- «Conectar una IA» (ai.rs) ---------------- */

#[tauri::command]
pub(crate) async fn ai_clients() -> serde_json::Value {
    tauri::async_runtime::spawn_blocking(ai::clients).await.unwrap_or_default()
}
#[tauri::command]
pub(crate) fn ai_connect(id: String) -> Result<Vec<String>, String> {
    ai::connect(&id)
}
#[tauri::command]
pub(crate) fn ai_disconnect(id: String) -> Result<Vec<String>, String> {
    ai::disconnect(&id)
}
#[tauri::command]
pub(crate) async fn ai_running(id: String) -> bool {
    tauri::async_runtime::spawn_blocking(move || ai::running(&id)).await.unwrap_or(false)
}
#[tauri::command]
pub(crate) async fn ai_quit(id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || ai::quit(&id)).await.map_err(|e| e.to_string())?
}
#[tauri::command]
pub(crate) fn ai_launch(id: String, folder: Option<String>) -> Result<bool, String> {
    ai::launch(&id, folder)
}
#[tauri::command]
pub(crate) async fn ai_probe_local() -> serde_json::Value {
    ai::probe_local().await
}
#[tauri::command]
pub(crate) async fn ai_models(base: String, key: String) -> Result<Vec<String>, String> {
    ai::models(&base, &key, std::time::Duration::from_secs(15)).await.map_err(|(_, why)| why)
}
#[tauri::command]
pub(crate) async fn ai_local_installed() -> serde_json::Value {
    tauri::async_runtime::spawn_blocking(ai::local_installed).await.unwrap_or_default()
}
#[tauri::command]
pub(crate) async fn ai_start_local(id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || ai::start_local(&id)).await.map_err(|e| e.to_string())?
}
#[tauri::command]
pub(crate) fn ai_http_stream(id: u64, url: String, headers: std::collections::HashMap<String, String>, body: String) -> Result<(), String> {
    ai::http_stream(id, url, headers, body)
}
#[tauri::command]
pub(crate) fn ai_http_cancel(id: u64) {
    ai::http_cancel(id)
}
#[tauri::command]
pub(crate) fn mcp_exe_path() -> String {
    std::env::current_exe().map(|p| p.to_string_lossy().to_string()).unwrap_or_default()
}
