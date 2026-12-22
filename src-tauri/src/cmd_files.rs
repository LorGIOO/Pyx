//! Commands: reading and writing the user's files (bytes, text, folders, sources, notebooks).

use super::*;

/// Read a file's raw bytes. Used to load the compiled PDF into PDF.js without
/// the plugin-fs scope restrictions (the PDF can live in any folder).
///
/// Answers with `tauri::ipc::Response`, which crosses the bridge as RAW BYTES
/// (an ArrayBuffer on the JS side). Returning a plain `Vec<u8>` makes Tauri
/// serialize the file as a JSON array of numbers: a 20 MB PDF turned into
/// roughly 70 MB of text to format, transfer and parse — and this runs on
/// every compile, including the background ones a typing pause triggers.
#[tauri::command]
pub(crate) async fn read_file_bytes(path: String) -> Result<tauri::ipc::Response, String> {
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        std::fs::read(&path).map_err(|e| format!("No se pudo leer {path}: {e}"))
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Write a text file, in any folder.
///
/// The frontend used plugin-fs for this, whose scope only reaches the user's
/// home folders. A project on another drive (`E:\…`), a USB stick or a network
/// share could not be written at all — and worse, `exists` answered "no" for
/// every file there, so the compiler never found the chapters a document
/// `\input`s and handed the engine a raw `.pltx` zip. Opening, packing and
/// compiling already went through Rust commands with no such limit; reading,
/// writing and probing a source file now do too.
#[tauri::command]
pub(crate) async fn write_text(path: String, content: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        history::tracked(&path, || content.clone(), || write_atomic(std::path::Path::new(&path), content.as_bytes()))
            .map_err(|e| format!("No se pudo escribir {path}: {e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Write raw bytes (a document in a non-UTF-8 encoding, an exported image).
///
/// The bytes arrive as the request BODY, not as JSON — the same reason
/// `read_file_bytes` answers with raw bytes — and the path in a header,
/// percent-encoded because header values are ASCII.
#[tauri::command]
pub(crate) async fn write_bytes(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("write_bytes espera los bytes en el cuerpo de la petición".into());
    };
    let path = request
        .headers()
        .get("path")
        .and_then(|v| v.to_str().ok())
        .map(percent_decode)
        .ok_or("write_bytes necesita la cabecera «path»")?;
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || {
        history::tracked(&path, || decode_text(bytes.clone()), || write_atomic(std::path::Path::new(&path), &bytes))
            .map_err(|e| format!("No se pudo escribir {path}: {e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Replace a file's contents so that it is never seen half-written.
///
/// `std::fs::write` truncates the file and then writes it. A crash, a power
/// cut or a full disk in between left the author's `.tex` empty or cut short —
/// and the compiler writes the source on compile, so that window opened often.
/// Here the bytes go to a temporary file beside the target, are flushed to
/// disk, and only then take its place with a rename, which the OS performs as
/// one step: the file is either the old version or the new one.
///
/// Falls back to a plain write when that cannot work: the target is a symlink
/// (a rename would replace the link with a file), or the rename is refused
/// (on Windows, while another program holds the file open without sharing
/// delete access — an antivirus scan, a sync client).
pub(crate) fn write_atomic(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    // One writer per file at a time. Two at once on the same path (Ctrl+S
    // while the compiler saves that source) can make Windows refuse one of
    // the renames, and the plain-write fallback below is exactly the
    // non-atomic write this function exists to avoid — two of those
    // interleaving leave a mix of both versions.
    let _one_writer = write_stripe(path).lock().unwrap_or_else(|e| e.into_inner());
    let is_link = std::fs::symlink_metadata(path).map(|m| m.file_type().is_symlink()).unwrap_or(false);
    let (Some(dir), Some(name)) = (path.parent(), path.file_name()) else {
        return std::fs::write(path, bytes);
    };
    if is_link {
        return std::fs::write(path, bytes);
    }
    // A read-only file is not writable, and the plain write says so with the
    // system's own error. Going on would create a temporary that inherits the
    // read-only bit below — one that then cannot replace the target on
    // Windows and may not even be removable, left as litter beside the
    // document on every attempt — or, elsewhere, would quietly replace a
    // file the user had protected.
    if std::fs::metadata(path).map(|m| m.permissions().readonly()).unwrap_or(false) {
        return std::fs::write(path, bytes);
    }
    let tmp = atomic_tmp_path(dir, name);
    let written = (|| {
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        // Keep the original's permissions (an executable script, a read-only
        // group bit): the new file would otherwise get the defaults.
        if let Ok(md) = std::fs::metadata(path) {
            let _ = std::fs::set_permissions(&tmp, md.permissions());
        }
        Ok::<(), std::io::Error>(())
    })();
    if written.is_err() {
        let _ = std::fs::remove_file(&tmp);
        // No room for a second copy, a folder that refuses new files…: the
        // plain write still has a chance, and reports its own error.
        return std::fs::write(path, bytes);
    }
    match std::fs::rename(&tmp, path) {
        Ok(()) => Ok(()),
        Err(_) => {
            let _ = std::fs::remove_file(&tmp);
            std::fs::write(path, bytes)
        }
    }
}

/// The lock that serializes writes to `path`: one of a few, picked by the
/// path's hash (compared without case, as Windows names files), so the same
/// file always gets the same lock and unrelated files almost never wait for
/// each other.
pub(crate) fn write_stripe(path: &std::path::Path) -> &'static std::sync::Mutex<()> {
    use std::hash::{Hash, Hasher};
    #[allow(clippy::declare_interior_mutable_const)]
    const UNLOCKED: std::sync::Mutex<()> = std::sync::Mutex::new(());
    static STRIPES: [std::sync::Mutex<()>; 16] = [UNLOCKED; 16];
    let mut h = std::collections::hash_map::DefaultHasher::new();
    path.to_string_lossy().to_lowercase().replace('\\', "/").hash(&mut h);
    &STRIPES[(h.finish() % 16) as usize]
}

/// The temporary file `write_atomic` writes before the rename: beside the
/// target, hidden, and UNIQUE per call.
///
/// It was named after the target and the process only, so two writes of the
/// same file at once — a save landing on the compiler's own write of that
/// source — shared one temporary: both truncated and filled the same file,
/// and whichever renamed first could put a mix of the two in place of the
/// document (the other then failed on a temporary that was already gone).
pub(crate) fn atomic_tmp_path(dir: &std::path::Path, name: &std::ffi::OsStr) -> std::path::PathBuf {
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    dir.join(format!(".{}.pyx-{}-{}.tmp", name.to_string_lossy(), std::process::id(), n))
}

/// Undo `encodeURIComponent`: `%XX` escapes are UTF-8 bytes.
pub(crate) fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let hex = |c: u8| (c as char).to_digit(16);
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Does a file or folder exist? In any folder (see `write_text`).
#[tauri::command]
pub(crate) async fn path_exists(path: String) -> bool {
    tauri::async_runtime::spawn_blocking(move || std::path::Path::new(&path).exists())
        .await
        .unwrap_or(false)
}

/// Modification stamp of a file: (mtime in ms, size in bytes). `-1` for a file
/// that does not exist or cannot be read.
#[derive(serde::Serialize)]
pub struct FileStamp {
    pub(crate) mtime: i64,
    pub(crate) size: i64,
}

pub(crate) fn stamp_of(path: &std::path::Path) -> FileStamp {
    match std::fs::metadata(path) {
        Ok(md) => {
            let mtime = md
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64)
                .unwrap_or(-1);
            FileStamp { mtime, size: md.len() as i64 }
        }
        Err(_) => FileStamp { mtime: -1, size: -1 },
    }
}

/// Stamp several files in ONE call.
///
/// The compiler walks the `\input` tree on every compile (including the live,
/// type-triggered ones). Re-reading every chapter of a large project from disk
/// each time is what made big multi-file documents crawl. With a stamp it can
/// reuse the text it already has and only re-read what actually changed on
/// disk — and one batched command beats N round-trips across the IPC bridge.
#[tauri::command]
pub(crate) async fn file_stamps(paths: Vec<String>) -> Result<Vec<FileStamp>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        paths
            .iter()
            .map(|p| stamp_of(std::path::Path::new(p)))
            .collect()
    })
    .await
    .map_err(|e| e.to_string())
}

#[derive(serde::Serialize)]
pub(crate) struct DirItem {
    pub(crate) name: String,
    pub(crate) path: String,
    pub(crate) is_dir: bool,
}

/// List a directory's entries (folders first, then files, alphabetical). Used
/// by the side panel's "Archivos" view to browse the document's folder.
///
/// Async like every other filesystem command: a synchronous Tauri command runs
/// ON THE MAIN THREAD, so listing a slow folder (a network share, a cold
/// external drive) froze the whole interface.
#[tauri::command]
pub(crate) async fn read_dir(path: String) -> Result<Vec<DirItem>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut out = Vec::new();
        let rd = std::fs::read_dir(&path).map_err(|e| format!("No se pudo leer {path}: {e}"))?;
        for entry in rd.flatten() {
            let is_dir = entry.metadata().map(|m| m.is_dir()).unwrap_or(false);
            out.push(DirItem {
                name: entry.file_name().to_string_lossy().to_string(),
                path: entry.path().to_string_lossy().to_string(),
                is_dir,
            });
        }
        out.sort_by(|a, b| match (a.is_dir, b.is_dir) {
            (true, false) => std::cmp::Ordering::Less,
            (false, true) => std::cmp::Ordering::Greater,
            _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
        });
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The document source of several files at once (null where unreadable): a
/// `.pltx` gives only its `source.tex` (pltx::read_source), anything else its
/// text. One round trip for the whole batch — the root-document search reads
/// every candidate in a folder.
#[tauri::command]
pub(crate) async fn read_sources(paths: Vec<String>) -> Result<Vec<Option<String>>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        paths
            .iter()
            .map(|p| {
                let is_pltx = p.to_lowercase().ends_with(".pltx");
                let source = if is_pltx { pltx::read_source(p).ok()? } else { None };
                match source {
                    Some(s) => Some(s),
                    // UTF-8, or else the Windows code page the app's own
                    // reader falls back to (accents in a cp1252 file must
                    // survive: `\input{_Preámbulo}` has to match).
                    None => std::fs::read(p).ok().map(|b| match String::from_utf8(b) {
                        Ok(s) => s,
                        Err(e) => e.into_bytes().iter().map(|&c| c as char).collect(),
                    }),
                }
            })
            .collect()
    })
    .await
    .map_err(|e| e.to_string())
}

/// One code cell of a Jupyter notebook: its id (nbformat ≥ 4.5) and source.
#[derive(serde::Serialize)]
pub(crate) struct NotebookCell {
    pub(crate) id: Option<String>,
    pub(crate) source: String,
}

#[derive(serde::Deserialize)]
pub(crate) struct NbFile {
    #[serde(default)]
    pub(crate) cells: Vec<NbCellIn>,
    #[serde(default)]
    pub(crate) nbformat: u32,
}

#[derive(serde::Deserialize)]
pub(crate) struct NbCellIn {
    #[serde(default)]
    pub(crate) cell_type: String,
    #[serde(default)]
    pub(crate) id: Option<String>,
    #[serde(default)]
    pub(crate) source: NbSource,
}

/// A cell's source: a list of lines (what Jupyter writes) or one string.
#[derive(serde::Deserialize)]
#[serde(untagged)]
pub(crate) enum NbSource {
    Lines(Vec<String>),
    Text(String),
}

impl Default for NbSource {
    fn default() -> Self {
        NbSource::Text(String::new())
    }
}

/// The CODE cells of a Jupyter notebook (`\pynotebook{…}`), in order.
///
/// Parsed here so only the code crosses to the window: a notebook keeps its
/// outputs — figures as base64, long tables — and is often tens of MB of
/// which the code is a few KB. Outputs and metadata are skipped by the parser
/// without being built.
#[tauri::command]
pub(crate) async fn read_notebook(path: String) -> Result<Vec<NotebookCell>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = std::fs::read(&path).map_err(|e| format!("No se pudo leer {path}: {e}"))?;
        notebook_code_cells(&bytes, &path)
    })
    .await
    .map_err(|e| e.to_string())?
}

pub(crate) fn notebook_code_cells(bytes: &[u8], path: &str) -> Result<Vec<NotebookCell>, String> {
    let nb: NbFile = serde_json::from_slice(bytes)
        .map_err(|e| format!("{path} no es un cuaderno de Jupyter válido: {e}"))?;
    if nb.nbformat > 0 && nb.nbformat < 4 {
        return Err(format!(
            "{path} usa el formato antiguo de Jupyter (v{}): ábrelo y guárdalo con Jupyter actual.",
            nb.nbformat
        ));
    }
    Ok(nb
        .cells
        .into_iter()
        .filter(|c| c.cell_type == "code")
        .map(|c| NotebookCell {
            id: c.id,
            source: match c.source {
                NbSource::Lines(l) => l.concat(),
                NbSource::Text(t) => t,
            },
        })
        .collect())
}

/// Decode a text file the way the editor opens one (js/core/encoding.js):
/// UTF-8 with its BOM dropped, and otherwise Windows-1252.
///
/// The project search read everything with `from_utf8_lossy`, which turns
/// each accent of a Latin-1 chapter into U+FFFD: the search could not find
/// "sección" in it, and the text it showed was not the text of the file.
pub(crate) fn decode_text(bytes: Vec<u8>) -> String {
    match String::from_utf8(bytes) {
        Ok(s) => match s.strip_prefix('\u{feff}') {
            Some(rest) => rest.to_string(),
            None => s,
        },
        Err(e) => e.into_bytes().iter().map(|&b| cp1252(b)).collect(),
    }
}

/// One Windows-1252 byte as the WHATWG decoder maps it (0x80–0x9F are not
/// Latin-1: 0x80 is the euro sign, 0x93/0x94 the curly quotes…).
pub(crate) fn cp1252(b: u8) -> char {
    const HIGH: [u16; 32] = [
        0x20AC, 0x0081, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, 0x02C6, 0x2030, 0x0160,
        0x2039, 0x0152, 0x008D, 0x017D, 0x008F, 0x0090, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022,
        0x2013, 0x2014, 0x02DC, 0x2122, 0x0161, 0x203A, 0x0153, 0x009D, 0x017E, 0x0178,
    ];
    match b {
        0x80..=0x9F => char::from_u32(HIGH[(b - 0x80) as usize] as u32).unwrap_or('\u{fffd}'),
        _ => b as char,
    }
}

/// One searchable file of a project: its path and its text.
#[derive(serde::Serialize)]
pub(crate) struct ProjectText {
    pub(crate) path: String,
    pub(crate) text: String,
}

/// LaTeX and Python sources, bibliographies, styles and notes.
pub(crate) const SOURCE_EXTS: &[&str] = &[
    "tex", "ltx", "sty", "cls", "bib", "bbx", "cbx", "dtx", "ins", "cfg", "py", "md", "txt",
];

/// The files under `root` (or `root` itself, a file) that `wanted` accepts.
///
/// Hidden folders, build folders and anything larger than 4 MB are skipped,
/// and the walk stops at 3000 files and 12 levels, so a project opened from
/// the wrong folder (a whole home directory) cannot hang the caller.
pub(crate) fn source_files(root: &std::path::Path, wanted: impl Fn(&std::path::Path) -> bool) -> Vec<std::path::PathBuf> {
    const SKIP: &[&str] = &["node_modules", "__pycache__", "target", "build", "dist"];
    if root.is_file() {
        return if wanted(root) { vec![root.to_path_buf()] } else { Vec::new() };
    }
    let mut out = Vec::new();
    let mut stack = vec![(root.to_path_buf(), 0usize)];
    while let Some((dir, depth)) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        for entry in rd.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            let Ok(meta) = entry.metadata() else { continue };
            let path = entry.path();
            if meta.is_dir() {
                if depth < 12 && !SKIP.contains(&name.as_str()) && !name.ends_with("_calc_figs") {
                    stack.push((path, depth + 1));
                }
            } else if meta.len() <= 4 * 1024 * 1024 && wanted(&path) {
                out.push(path);
                if out.len() >= 3000 {
                    return out;
                }
            }
        }
    }
    out
}

/// The text of every source file under `root`, for "Buscar en el proyecto";
/// a .pltx gives its document source.
#[tauri::command]
pub(crate) async fn project_texts(root: String) -> Result<Vec<ProjectText>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let ext = |p: &std::path::Path| p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
        let files = source_files(std::path::Path::new(&root), |p| {
            let e = ext(p);
            e == "pltx" || (SOURCE_EXTS.contains(&e.as_str()) && !p.file_name().is_some_and(|n| n.to_string_lossy().contains(".build.")))
        });
        let mut out: Vec<ProjectText> = files
            .into_iter()
            .filter_map(|f| {
                let path = f.to_string_lossy().to_string();
                // Only the source: the container's results and build artifacts
                // are never inflated for a search.
                let source = if ext(&f) == "pltx" { pltx::read_source(&path).ok()? } else { None };
                let text = match source {
                    Some(s) => s,
                    None => decode_text(std::fs::read(&f).ok()?),
                };
                Some(ProjectText { path, text })
            })
            .collect();
        out.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Progress of a set-up, as `setup:line` events for the window.
pub(crate) fn setup_say(app: &tauri::AppHandle) -> impl Fn(String) + Sync {
    let app = app.clone();
    move |line: String| {
        let _ = app.emit("setup:line", line);
    }
}
