//! The history of changes: every version of every source file of a project
//! (.pltx, .tex, .sty, .bib, .py…), whoever wrote it — a save, the compiler,
//! the AI, a guest of a shared session — or another program.
//!
//! Every write of a file goes through `tracked`, so nothing else in the app
//! has to remember to record anything. What other programs changed is noticed
//! when Pyx next opens, writes or lists the file.
//!
//! The store MIRRORS the disk under the app's data folder:
//!   changes/<drive>/<folders…>/<file.tex>/log.json   the versions, in order
//!   changes/<drive>/<folders…>/<file.tex>/<id>.z     each one's text, deflated
//! so a project's history is one folder, and renaming a folder is one rename.
//!
//! Nothing here may ever get in the way of a save: every failure is swallowed.

use crate::{cmd_files, pltx, runtime};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

/// The live compile saves at every typing pause: saves by the same people
/// within this time are one version.
const MERGE_MS: i64 = 60_000;
/// Past this, the older half of a file's versions is thinned to every second one.
const MAX_VERSIONS: usize = 1000;
const MAX_BYTES: u64 = 4 * 1024 * 1024;
/// Text files besides the ones the project search reads.
const DATA_EXTS: &[&str] = &["tikz", "pgf", "csv", "tsv", "dat", "bst", "def"];

#[derive(Serialize, Deserialize, Clone, Default)]
pub struct Version {
    id: u32,
    /// When it was written, and when the first save merged into it was (ms).
    t: i64,
    start: i64,
    /// base (as Pyx first found it) | save | external | restored | deleted
    kind: String,
    /// Who, when it was not simply the person at this computer.
    by: Vec<String>,
    /// restored: the moment it went back to.
    of: Option<i64>,
    /// Lines added and removed, and the first one that changed.
    add: usize,
    del: usize,
    line: usize,
    text: String,
}

#[derive(Serialize, Deserialize, Default)]
struct Log {
    /// The file's stamp when last looked at: unchanged = nothing to read.
    mtime: i64,
    size: i64,
    next: u32,
    versions: Vec<Version>,
}

#[derive(Serialize)]
pub struct FileHistory {
    path: String,
    versions: Vec<Version>,
}

/// What the window says about the NEXT save of a file.
#[derive(Default)]
struct Note {
    by: BTreeSet<String>,
    restored: Option<i64>,
}

static LOCK: Mutex<()> = Mutex::new(());
static NOTES: Mutex<Option<HashMap<PathBuf, Note>>> = Mutex::new(None);

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn store() -> PathBuf {
    if cfg!(test) {
        return std::env::temp_dir().join(format!("pyx-history-{}", std::process::id())).join("changes");
    }
    runtime::tools_dir().join("changes")
}

/// Where a file's (or folder's) history lives.
fn mirror(path: &Path) -> PathBuf {
    // The longest part that exists, in its one canonical spelling; a deleted
    // file or folder keeps the rest as it was written.
    let mut real = path.to_path_buf();
    let mut rest = Vec::new();
    let full = loop {
        // Not the file itself: a link to it has its own history.
        if !rest.is_empty() || path.is_dir() {
            if let Ok(c) = std::fs::canonicalize(&real) {
                break rest.iter().rev().fold(c, |p, n| p.join(n));
            }
        }
        match (real.file_name().map(|n| n.to_os_string()), real.parent().map(Path::to_path_buf)) {
            (Some(n), Some(p)) => {
                rest.push(n);
                real = p;
            }
            _ => break path.to_path_buf(),
        }
    };
    let mut out = store();
    for c in full.components() {
        match c {
            Component::Prefix(p) => {
                out.push(p.as_os_str().to_string_lossy().chars().filter(|c| c.is_alphanumeric()).collect::<String>())
            }
            Component::Normal(n) => out.push(n),
            _ => {}
        }
    }
    out
}

fn wanted(path: &Path) -> bool {
    let ext = path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    (ext == "pltx" || cmd_files::SOURCE_EXTS.contains(&ext.as_str()) || DATA_EXTS.contains(&ext.as_str()))
        && !name.contains(".build.")
        && !path.parent().map(crate::workspace::in_cache).unwrap_or(true)
}

/// A file's text as the editor would show it.
fn read_text(path: &Path) -> Option<String> {
    let is_pltx = path.extension().map(|e| e.eq_ignore_ascii_case("pltx")).unwrap_or(false);
    if is_pltx {
        if let Some(s) = pltx::read_source(&path.to_string_lossy()).ok()? {
            return Some(clean(s));
        }
    }
    if std::fs::metadata(path).ok()?.len() > MAX_BYTES {
        return None;
    }
    let text = cmd_files::decode_text(std::fs::read(path).ok()?);
    (!text.contains('\0')).then(|| clean(text))
}

/// The editor's line endings: a CRLF file must not differ from its own text.
fn clean(s: String) -> String {
    if s.contains('\r') { s.replace("\r\n", "\n").replace('\r', "\n") } else { s }
}

fn stamp(path: &Path) -> (i64, i64) {
    let s = cmd_files::stamp_of(path);
    (s.mtime, s.size)
}

fn load(dir: &Path) -> Log {
    std::fs::read(dir.join("log.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn blob(dir: &Path, id: u32) -> Option<String> {
    let mut out = String::new();
    let f = std::fs::File::open(dir.join(format!("{id}.z"))).ok()?;
    flate2::read::DeflateDecoder::new(f).read_to_string(&mut out).ok()?;
    Some(out)
}

fn save_log(dir: &Path, log: &Log) -> Option<()> {
    let json = serde_json::to_vec(log).ok()?;
    let file = dir.join("log.json");
    // Flushed to disk except for a first look at a file (a whole project at
    // once): losing that costs nothing.
    if log.versions.len() > 1 { cmd_files::write_atomic(&file, &json) } else { std::fs::write(&file, json) }.ok()
}

/// (added, removed, first line that changed, its text) between two versions.
fn summary(old: &str, new: &str) -> (usize, usize, usize, String) {
    let (a, b): (Vec<&str>, Vec<&str>) = (old.lines().collect(), new.lines().collect());
    let p = a.iter().zip(&b).take_while(|(x, y)| x == y).count();
    let q = a[p..].iter().rev().zip(b[p..].iter().rev()).take_while(|(x, y)| x == y).count();
    let (a, b) = (&a[p..a.len() - q], &b[p..b.len() - q]);
    // Lines on both sides only moved.
    let mut left: HashMap<&str, usize> = HashMap::new();
    for l in a {
        *left.entry(l).or_default() += 1;
    }
    let mut added = Vec::new();
    for (i, l) in b.iter().enumerate() {
        match left.get_mut(l) {
            Some(n) if *n > 0 => *n -= 1,
            _ => added.push((p + i + 1, *l)),
        }
    }
    let first = added.iter().find(|(_, l)| !l.trim().is_empty()).copied().unwrap_or_else(|| {
        let gone = a.iter().find(|l| !l.trim().is_empty() && left.get(*l).is_some_and(|n| *n > 0));
        (p + 1, gone.copied().unwrap_or(""))
    });
    (added.len(), left.values().sum(), first.0, first.1.trim().chars().take(120).collect())
}

/// Add `text` as the newest version (unless it is what the newest one says).
fn push(dir: &Path, log: &mut Log, text: &str, mut v: Version) -> Option<()> {
    let mut merged = None;
    if let Some(last) = log.versions.last() {
        if v.kind != "deleted" && last.kind != "deleted" && blob(dir, last.id).as_deref() == Some(text) {
            return Some(());
        }
        if v.kind == "save" && last.kind == "save" && last.by == v.by && (0..MERGE_MS).contains(&(v.t - last.start)) {
            v.start = last.start;
            merged = log.versions.pop();
        }
    }
    let prev = log.versions.last().and_then(|l| blob(dir, l.id)).unwrap_or_default();
    // Typed and undone within one merged version: there is no change at all.
    if merged.is_none() || prev != text {
        v.id = log.next;
        log.next += 1;
        if v.kind == "base" {
            v.add = text.lines().count();
        } else {
            (v.add, v.del, v.line, v.text) = summary(&prev, text);
        }
        std::fs::create_dir_all(dir).ok()?;
        let f = std::fs::File::create(dir.join(format!("{}.z", v.id))).ok()?;
        let mut z = flate2::write::DeflateEncoder::new(f, flate2::Compression::default());
        z.write_all(text.as_bytes()).ok()?;
        z.finish().ok()?;
        log.versions.push(v);
    }
    let mut gone: Vec<u32> = merged.iter().map(|m| m.id).collect();
    if log.versions.len() > MAX_VERSIONS {
        gone.extend(thin(dir, log));
    }
    save_log(dir, log)?;
    for id in gone {
        let _ = std::fs::remove_file(dir.join(format!("{id}.z")));
    }
    Some(())
}

/// Drop every second version of the older half: its changes show in the next.
fn thin(dir: &Path, log: &mut Log) -> Vec<u32> {
    let half = log.versions.len() / 2;
    let mut gone = Vec::new();
    let mut i = 0;
    log.versions.retain(|v| {
        i += 1;
        let keep = i > half || i % 2 == 1;
        if !keep {
            gone.push(v.id);
        }
        keep
    });
    for i in 1..=(half / 2 + 1).min(log.versions.len() - 1) {
        if let (Some(a), Some(b)) = (blob(dir, log.versions[i - 1].id), blob(dir, log.versions[i].id)) {
            let v = &mut log.versions[i];
            (v.add, v.del, v.line, v.text) = summary(&a, &b);
        }
    }
    gone
}

/// Look at a file on disk: its first version, or what another program changed.
fn look(path: &Path, dir: &Path, log: &mut Log) {
    let (mtime, size) = stamp(path);
    if size < 0 || (mtime, size) == (log.mtime, log.size) {
        return;
    }
    let Some(text) = read_text(path) else { return };
    (log.mtime, log.size) = (mtime, size);
    let kind = if log.versions.is_empty() { "base" } else { "external" };
    let t = if mtime > 0 { mtime } else { now() };
    let known = log.versions.len();
    let _ = push(dir, log, &text, Version { t, start: t, kind: kind.into(), ..Default::default() });
    if log.versions.len() == known {
        let _ = save_log(dir, log); // only the stamp is new
    }
}

/// Write a file, keeping what it said before and what it says now.
pub fn tracked<T, E>(path: &str, text: impl FnOnce() -> String, write: impl FnOnce() -> Result<T, E>) -> Result<T, E> {
    let p = Path::new(path);
    if !wanted(p) {
        return write();
    }
    let _one = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let dir = mirror(p);
    let mut log = load(&dir);
    look(p, &dir, &mut log);
    let done = write()?;
    let note = NOTES.lock().ok().and_then(|mut n| n.as_mut()?.remove(&dir)).unwrap_or_default();
    let text = clean(text());
    if text.len() as u64 <= MAX_BYTES && !text.contains('\0') {
        let t = now();
        (log.mtime, log.size) = stamp(p);
        let kind = if note.restored.is_some() { "restored" } else { "save" };
        let v = Version { t, start: t, kind: kind.into(), by: note.by.into_iter().collect(), of: note.restored, ..Default::default() };
        if log.versions.is_empty() {
            // A new file: everything in it is new.
            let _ = push(&dir, &mut log, "", Version { t, start: t, kind: "base".into(), ..Default::default() });
        }
        let _ = push(&dir, &mut log, &text, v);
    }
    Ok(done)
}

/// Every log under a mirrored folder, with the path below it.
fn logs(dir: &Path, rel: &Path, out: &mut Vec<(PathBuf, PathBuf)>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        if e.file_name() == "log.json" {
            out.push((dir.to_path_buf(), rel.to_path_buf()));
        } else if e.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            logs(&e.path(), &rel.join(e.file_name()), out);
        }
    }
}

fn logs_under(path: &Path) -> Vec<(PathBuf, PathBuf)> {
    let mut out = Vec::new();
    logs(&mirror(path), Path::new(""), &mut out);
    // `join("")` would end a file's own path in a separator.
    out.into_iter().map(|(d, r)| (d, if r.as_os_str().is_empty() { path.to_path_buf() } else { path.join(r) })).collect()
}

/// Look at every source file under `path` (or at that file), and note the
/// ones that are gone. The lock is per file: a save never waits for a scan.
pub fn scan(path: &Path) {
    for f in cmd_files::source_files(path, wanted) {
        let _one = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = mirror(&f);
        look(&f, &dir, &mut load(&dir));
    }
    for (dir, file) in logs_under(path) {
        let _one = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        if !matches!(file.try_exists(), Ok(false)) {
            continue;
        }
        let mut log = load(&dir);
        if log.versions.last().is_some_and(|v| v.kind != "deleted") {
            (log.mtime, log.size) = (0, 0);
            let t = now();
            let _ = push(&dir, &mut log, "", Version { t, start: t, kind: "deleted".into(), ..Default::default() });
        }
    }
}

/// The history follows a renamed file or folder. (Where the new name already
/// had one, that one goes on.)
pub fn renamed<E>(from: &Path, to: &Path, rename: impl FnOnce() -> Result<(), E>) -> Result<(), E> {
    let _one = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let a = mirror(from);
    rename()?;
    let b = mirror(to);
    if let Some(parent) = b.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::rename(a, b);
    Ok(())
}

/// The history of every file under `root`, as (path, versions). `look` = first
/// read what other programs changed.
#[tauri::command]
pub(crate) async fn history_list(root: String, look: bool) -> Result<Vec<FileHistory>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = Path::new(&root);
        // A drive that is not there now has not lost its files.
        if look && root.exists() {
            scan(root);
        }
        logs_under(root)
            .into_iter()
            .map(|(dir, file)| FileHistory { path: file.to_string_lossy().into(), versions: load(&dir).versions })
            .collect()
    })
    .await
    .map_err(|e| e.to_string())
}

/// The text of one version (null when it is no longer kept).
#[tauri::command]
pub(crate) async fn history_text(path: String, id: u32) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || blob(&mirror(Path::new(&path)), id)).await.ok()?
}

/// A document was opened: keep it as it is now.
#[tauri::command]
pub(crate) async fn history_look(path: String) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        if Path::new(&path).is_file() {
            scan(Path::new(&path));
        }
    })
    .await;
}

/// The next save of `path` carries changes by `by`, or restores the version of
/// the moment `restored`.
#[tauri::command]
pub(crate) async fn history_note(path: String, by: Option<String>, restored: Option<i64>) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let dir = mirror(Path::new(&path));
        if let Ok(mut notes) = NOTES.lock() {
            let n = notes.get_or_insert_with(HashMap::new).entry(dir).or_default();
            n.by.extend(by);
            n.restored = restored.or(n.restored);
        }
    })
    .await;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project(name: &str) -> PathBuf {
        let dir = store().with_file_name(name);
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }
    fn write(p: &Path, text: &str) {
        tracked(&p.to_string_lossy(), || text.to_string(), || std::fs::write(p, text)).unwrap();
    }
    fn versions(p: &Path) -> Vec<Version> {
        load(&mirror(p)).versions
    }
    fn kinds(p: &Path) -> Vec<String> {
        versions(p).into_iter().map(|v| v.kind).collect()
    }
    fn note(p: &Path, by: Option<&str>, restored: Option<i64>) {
        tauri::async_runtime::block_on(history_note(p.to_string_lossy().into(), by.map(Into::into), restored));
    }

    #[test]
    fn a_save_keeps_what_was_there_and_what_is_there_now() {
        let f = project("save").join("estilo.sty");
        std::fs::write(&f, "uno\r\ndos\r\n").unwrap();
        write(&f, "uno\ndos y medio\ntres\n");
        let v = versions(&f);
        assert_eq!(kinds(&f), ["base", "save"]);
        assert_eq!(blob(&mirror(&f), v[0].id).unwrap(), "uno\ndos\n");
        assert_eq!((v[1].add, v[1].del, v[1].line, v[1].text.as_str()), (2, 1, 2, "dos y medio"));
        // The live compile saves again at once: one version, not two — and
        // none when the text ends up as it was.
        write(&f, "uno\ndos y medio\ntres\ncuatro\n");
        assert_eq!(kinds(&f), ["base", "save"]);
        assert_eq!(versions(&f)[1].add, 3);
        write(&f, "uno\ndos\n");
        assert_eq!(kinds(&f), ["base"]);
    }

    #[test]
    fn who_wrote_it_and_a_restore_stand_on_their_own() {
        let f = project("who").join("cap.tex");
        write(&f, "a\n");
        note(&f, Some("Ana"), None);
        write(&f, "a\nb\n");
        write(&f, "a\nb\nc\n");
        note(&f, None, Some(42));
        write(&f, "a\n");
        write(&f, "a\nz\n");
        let v = versions(&f);
        assert_eq!(kinds(&f), ["base", "save", "save", "save", "restored", "save"]);
        assert_eq!(v[2].by, ["Ana"]);
        assert!(v[3].by.is_empty());
        assert_eq!(v[4].of, Some(42));
    }

    #[test]
    fn other_programs_deletions_and_renames() {
        let dir = project("other");
        let (f, g) = (dir.join("sub/a.tex"), dir.join("sub/b.bib"));
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::write(&f, "a\n").unwrap();
        std::fs::write(&g, "b\n").unwrap();
        std::fs::write(dir.join("foto.png"), "x").unwrap();
        scan(&dir);
        std::fs::write(&f, "a, cambiado fuera\n").unwrap();
        scan(&dir);
        scan(&dir);
        assert_eq!(kinds(&f), ["base", "external"]);
        assert_eq!(logs_under(&dir).len(), 2);
        // A folder renamed in Pyx takes its history along.
        let to = dir.join("capítulos");
        renamed(&dir.join("sub"), &to, || std::fs::rename(dir.join("sub"), &to)).unwrap();
        assert_eq!(kinds(&to.join("a.tex")), ["base", "external"]);
        // Deleted: the text stays, and the file is not «deleted» twice.
        std::fs::remove_dir_all(&to).unwrap();
        scan(&to);
        scan(&dir);
        assert_eq!(kinds(&to.join("a.tex")), ["base", "external", "deleted"]);
        let list = tauri::async_runtime::block_on(history_list(dir.to_string_lossy().into(), false)).unwrap();
        assert!(list.iter().any(|h| Path::new(&h.path) == to.join("b.bib") && h.versions.len() == 2));
        // …and it can come back.
        std::fs::create_dir_all(&to).unwrap();
        write(&to.join("a.tex"), "a\n");
        assert_eq!(kinds(&to.join("a.tex")).last().unwrap(), "save");
    }

    #[test]
    fn a_long_history_is_thinned_not_cut() {
        let f = project("long").join("largo.tex");
        write(&f, "0\n");
        let dir = mirror(&f);
        let mut log = load(&dir);
        for i in 1..=(MAX_VERSIONS as i64) {
            let t = i * 2 * MERGE_MS;
            push(&dir, &mut log, &format!("{i}\n"), Version { t, start: t, kind: "save".into(), ..Default::default() }).unwrap();
        }
        let v = versions(&f);
        assert!(v.len() > MAX_VERSIONS / 2 && v.len() <= MAX_VERSIONS);
        assert_eq!(blob(&dir, v[0].id).unwrap(), "");
        assert_eq!(blob(&dir, v.last().unwrap().id).unwrap(), format!("{MAX_VERSIONS}\n"));
        assert!(v.iter().all(|v| blob(&dir, v.id).is_some()));
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), v.len() + 1);
    }

    /// A .pltx is a container: its history is its source, and saving only new
    /// cell results is no change.
    #[test]
    fn a_pltx_gives_its_source() {
        let f = project("pltx").join("doc.pltx");
        let p = f.to_string_lossy().to_string();
        let save = |s: &str, o: &str| tracked(&p, || s.to_string(), || pltx::write(&p, s, Some(o))).unwrap();
        save("uno\n", "{}");
        save("uno\n", "{\"a\":1}");
        assert_eq!(kinds(&f), ["base", "save"]);
        pltx::write(&p, "dos\n", None).unwrap();
        scan(&f);
        assert_eq!(kinds(&f), ["base", "save", "external"]);
    }
}
