//! «Conectar una IA»: the AI apps on this computer, and Pyx plugged into each
//! one with a click — no file for the user to find or edit.
//!
//! * Apps that speak MCP (Claude Desktop, Claude Code, ChatGPT's Codex,
//!   Gemini CLI, Cursor, VS Code, Windsurf, LM Studio, Jan, AnythingLLM):
//!   Pyx writes ITSELF into the app's own MCP configuration (a copy of the
//!   previous file is kept beside it), as a stdio server: the app launches
//!   `Pyx --mcp-stdio`, which talks to the Pyx that is open (mcp.rs). No
//!   token in any file. Then Pyx opens the app (in the project's folder for
//!   the editors and the terminal assistants).
//! * Local AI services (Ollama, LM Studio's server, Jan, llama.cpp, vLLM,
//!   KoboldCpp, GPT4All, LocalAI…): found by asking the usual local ports for
//!   their models (OpenAI-compatible `/v1/models`). Pyx chats with them itself
//!   (js/ai/local-chat.js) through `http_stream`, a small HTTP client — the
//!   page cannot reach http://localhost (CSP) and some servers send no CORS.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::net::{Shutdown, TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::Emitter;

mod places;
pub(crate) use places::*;
mod catalog;
pub(crate) use catalog::*;
mod configure;
pub(crate) use configure::*;
mod apps;
pub(crate) use apps::*;
mod local;
pub(crate) use local::*;
mod stream;
pub(crate) use stream::*;

#[cfg(test)]
mod tests;
