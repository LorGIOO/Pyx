//! Running the engine fast and safely: the warm engine (preamble typeset ahead),
//! the PDF driver, and the lock-down used while hosting a shared session.

use super::*;

// ---------------------------------------------------------------------------
// Warm engine: the preamble is typeset BEFORE you ask for the PDF
// ---------------------------------------------------------------------------
//
// Measured on an ordinary engineering report (fontspec, amsmath, TikZ,
// hyperref, booktabs): xelatex spends ~0.65 s of a ~0.70 s compile on the
// PREAMBLE — loading packages and fonts that are the same on every compile —
// and ~0.05 s on the document you actually changed.
//
// The idea is tex-fast-recompile's (github.com/user202729/tex-fast-recompile),
// itself an answer to the limits of mylatexformat (a precompiled preamble
// format): mylatexformat cannot dump the OpenType fonts fontspec loads, so it
// does nothing for xelatex or lualatex. Instead, right after a compile ends we
// START THE NEXT ONE: an engine runs the current preamble and then stops at
// `\read` on its stdin, waiting. When the next compile comes and the preamble
// is byte-for-byte the same — and no file the preamble read has changed — Pyx
// writes the body and sends a newline: the engine goes straight into
// `\begin{document}`. Fonts and packages are already in memory.
//
// Everything downstream sees an ordinary compile:
//   - the stub the engine starts from is the preamble verbatim, so an error in
//     the preamble is reported on the same line, of a file with the same name;
//   - the body is `\input` from the build file's OWN path, with the preamble
//     replaced by as many empty lines, so SyncTeX and every log line point at
//     the same file and line as a normal pass (checked both directions);
//   - the build file is put back exactly, mtime included, when the pass ends.
//
// Any doubt and it is not used: a different preamble, engine, folder or search
// path; a preamble input modified since the engine started; an engine that
// died; one older than WARM_MAX_AGE (\today must not be yesterday's). Then the
// pass runs normally — the warm engine only ever saves time.

// ---------------------------------------------------------------------------
// Writing the PDF faster (xelatex)
// ---------------------------------------------------------------------------
//
// xelatex hands its pages to xdvipdfmx, which by default recompresses every
// stream at zlib's level 9. Measured on a real 18-page report with eight PDF
// figures (three runs each, quiet machine): 17.3 s per pass at the default,
// 13.5 s at level 1 — against 12.9 s with no PDF at all — for a file 3 %
// larger (12.3 MB instead of 11.9). Nearly all of what level 9 buys is spent
// recompressing figures that are already compressed.
//
// The driver is named in full, with the two options xelatex itself gives it
// (`-q`: quiet; `-E`: embed fonts whatever their licence flags say), so the
// only thing that changes is the level. Configuración → Compilación can ask
// for the smallest file instead.
pub(crate) static FAST_PDF: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);

/// Choose between a faster pass (true, the default) and the smallest PDF.
pub fn set_fast_pdf(on: bool) {
    FAST_PDF.store(on, std::sync::atomic::Ordering::Relaxed);
}

// ---------------------------------------------------------------------------
// Shared sessions: the host typesets text that OTHER people wrote.
//
// While a session is hosted, every engine and tool this module starts runs
// locked down:
//   * shell escape OFF (`-no-shell-escape`, and `shell_escape=f` for kpathsea):
//     `\write18` and `\input|"cmd"` cannot start programs;
//   * kpathsea's paranoid mode (`openin_any=p`, `openout_any=p`, with
//     TEXMFOUTPUT = the working directory): no absolute paths, no `..`, no dot
//     files — `\input{/home/me/.ssh/id_rsa}` cannot pull a private file into
//     the PDF that every guest receives. Files of the project, of the working
//     directory and of the TeX distribution are found as usual.
// MiKTeX and Tectonic do not read the kpathsea variables; the app refuses
// such paths before compiling (collab/latex-guard.js), and shell escape is
// off in all three.
pub(crate) static RESTRICTED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// Paranoid file access on top (kpathsea refuses every `..`): only for a
/// project that never climbs out of its root document's folder. One whose
/// chapters live in `../capitulos` cannot compile that way; for it the app
/// checks every file name against the shared folder before compiling.
pub(crate) static PARANOID: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);

/// Turn the locked-down mode on or off (`paranoid`: also kpathsea's paranoid
/// file access). A preloaded engine started another way is discarded: it
/// must not survive into (or out of) a session.
pub fn set_restricted(on: bool, paranoid: bool) {
    let was = RESTRICTED.swap(on, std::sync::atomic::Ordering::SeqCst);
    let was_p = PARANOID.swap(paranoid, std::sync::atomic::Ordering::SeqCst);
    if was != on || (on && was_p != paranoid) {
        drop_warm();
    }
}

pub fn restricted() -> bool {
    RESTRICTED.load(std::sync::atomic::Ordering::SeqCst)
}

/// Apply the session lock-down to a TeX engine or tool, when it is on.
pub(crate) fn lock_down(cmd: &mut Command, out_dir: &Path, engine: bool) {
    if !restricted() {
        return;
    }
    if engine {
        cmd.arg("-no-shell-escape");
    }
    cmd.env("shell_escape", "f");
    if PARANOID.load(std::sync::atomic::Ordering::SeqCst) {
        cmd.env("openin_any", "p").env("openout_any", "p").env("TEXMFOUTPUT", out_dir);
    }
}

/// The `-output-driver` argument for this engine, if it takes one.
/// XeLaTeX's own PDF driver, next to it (or on the PATH).
///
/// Did xdvipdfmx leave an image out of the PDF? (A warning for it, not an error.)
pub(crate) fn driver_lost_image(out: &str) -> bool {
    let o = out.to_ascii_lowercase();
    o.contains("image inclusion failed") || o.contains("could not find image") || (o.contains("cannot open") && o.contains("image"))
}

/// XeLaTeX writes an .xdv and xdvipdfmx turns it into the PDF — where a
/// figure-heavy report spends most of a pass (every image decoded and
/// compressed again). Run inside xelatex, the driver ran on EVERY pass that
/// might be the last; when TeX then asked for one more pass (a new label, the
/// table of contents) that whole PDF was thrown away. Run apart, once, after
/// the last pass, it never runs for nothing — and its time is shown apart.
pub(crate) fn xdvipdfmx_for(engine_cmd: &str) -> Option<PathBuf> {
    let p = Path::new(engine_cmd);
    let name = p.file_stem().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    if name != "xelatex" {
        return None;
    }
    let exe = if cfg!(windows) { "xdvipdfmx.exe" } else { "xdvipdfmx" };
    match p.parent().filter(|d| !d.as_os_str().is_empty()) {
        Some(dir) => {
            let c = dir.join(exe);
            c.is_file().then_some(c)
        }
        None => Some(PathBuf::from(exe)),
    }
}

pub(crate) fn pdf_driver_arg(engine_cmd: &str) -> Option<&'static str> {
    let name = Path::new(engine_cmd).file_stem().and_then(|s| s.to_str()).unwrap_or(engine_cmd).to_ascii_lowercase();
    (name == "xelatex" && FAST_PDF.load(std::sync::atomic::Ordering::Relaxed))
        .then_some("-output-driver=xdvipdfmx -q -E -z 1")
}

/// Line the stub prints when its preamble is done and it starts waiting.
pub(crate) const WARM_READY: &str = "PYXWARMREADY";
/// A paused engine is discarded after this long (memory, and `\today`).
pub(crate) const WARM_MAX_AGE: std::time::Duration = std::time::Duration::from_secs(15 * 60);
/// Folder of the working directory that holds the stubs.
pub(crate) const WARM_DIR: &str = "_pyxwarm";

pub(crate) struct Warm {
    pub(crate) id: u64,
    /// Engine, folders, job and search path: what the engine was started with.
    pub(crate) key: String,
    /// The exact preamble it has typeset.
    pub(crate) preamble: String,
    pub(crate) born: std::time::SystemTime,
    /// Project files the preamble read (from the last run's recorder list),
    /// with their (mtime, size) as they were when the engine started.
    pub(crate) deps: Vec<(PathBuf, Option<(std::time::SystemTime, u64)>)>,
    /// The job's list files as the last pass left them, read BEFORE this
    /// engine started. A preamble that opens one for writing (`\makeindex`,
    /// nomencl, glossaries) empties it at once; comparing "before the pass"
    /// against that emptied file made every warm compile of such a document
    /// look like its lists had changed, and run a second pass.
    pub(crate) listings: Vec<(String, Vec<u8>)>,
    pub(crate) sp: Spawned,
}

/// Documents whose paused engine gave a different result than a fresh one
/// (by `warm_key`): they compile the ordinary way for the rest of the session.
pub(crate) static WARM_OFF: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

pub(crate) fn warm_off(key: &str) -> bool {
    WARM_OFF.lock().map(|v| v.iter().any(|k| k == key)).unwrap_or(false)
}

pub(crate) static WARM: std::sync::Mutex<Option<Warm>> = std::sync::Mutex::new(None);
pub(crate) static WARM_IDS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

/// Byte offset where the document body starts: the first `\begin{document}`
/// outside a comment, after a `\documentclass`. None when the file has no
/// preamble of its own (the class is in an \input'ed file) or no body.
pub(crate) fn body_start(text: &str) -> Option<usize> {
    let mut offset = 0usize;
    let mut seen_class = false;
    for line in text.split_inclusive('\n') {
        // The code part of the line: up to the first `%` not escaped as `\%`.
        let bytes = line.as_bytes();
        let mut end = bytes.len();
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'\\' {
                i += 2;
                continue;
            }
            if bytes[i] == b'%' {
                end = i;
                break;
            }
            i += 1;
        }
        let code = &line[..end.min(line.len())];
        let mut from = 0;
        while let Some(at) = code[from..].find("\\begin") {
            let at = from + at;
            let rest = code[at + 6..].trim_start();
            if rest.starts_with("{document}") {
                let class_before = seen_class || code[..at].contains("\\documentclass");
                return if class_before { Some(offset + at) } else { None };
            }
            from = at + 6;
        }
        if code.contains("\\documentclass") {
            seen_class = true;
        }
        offset += line.len();
    }
    None
}

pub(crate) fn warm_key(engine_cmd: &str, dir: &Path, out_dir: &Path, job: &str, search_dirs: &[String]) -> String {
    format!(
        "{engine_cmd}\n{}\n{}\n{job}\n{}",
        dir.display(),
        out_dir.display(),
        texinputs(out_dir, search_dirs)
    )
}

/// The line Pyx sends to let a paused engine go on.
pub(crate) const WARM_GO: &str = "PYXWARMGO";

/// What the stub runs after the preamble: say it is ready, wait for a line on
/// stdin (scrollmode is the lowest mode in which TeX may read the terminal),
/// go back to nonstopmode, and — only if that line is Pyx's go-ahead — read
/// the body from the build file itself (`body_ref`, see `warm_body_ref`).
///
/// Anything else (end of file because Pyx went away, an empty line, a TeX
/// that does not block on `\read` at all) ends the job right there, before
/// `\begin{document}`: no page, no .aux, and the PDF on disk is not touched.
pub(crate) fn warm_tail(body_ref: &str) -> String {
    format!(
        "\n\\def\\pyxwarmok{{{WARM_GO} }}\
         \\def\\pyxwarmbody{{\\csname @@input\\endcsname\"{body_ref}\"\\relax}}\
         \\def\\pyxwarmquit{{\\csname @@end\\endcsname}}\n\
         \\immediate\\write16{{{WARM_READY}}}\\scrollmode\\read-1 to\\pyxwarmgo\\nonstopmode\
         \\ifx\\pyxwarmgo\\pyxwarmok\\expandafter\\pyxwarmbody\\else\\expandafter\\pyxwarmquit\\fi\n"
    )
}

/// How the stub names the build file whose body it reads.
///
/// By its FULL path whenever TeX can take it verbatim. The bare name is looked
/// up through TEXINPUTS, where the project folder comes first — and versions
/// of Pyx before the working directory existed wrote their build copies right
/// there. With one of those left behind, the paused engine read THAT file:
/// the first compile after starting Pyx (which is handed the full path) showed
/// the new text and every later one went back to the old, whatever was typed.
/// "Restarting fixes it, once."
///
/// A path with characters TeX would expand or read as a comment falls back to
/// the name; `remove_shadowing_copies` is what keeps that case right.
pub(crate) fn warm_body_ref(build: &Path) -> Option<String> {
    let name = build.file_name()?.to_string_lossy().to_string();
    if name.contains('"') {
        return None; // would end the file name; such a file never warms
    }
    let abs = build.to_string_lossy().replace('\\', "/");
    let plain = |c: char| c.is_ascii_alphanumeric() || " /:._-()+,=@!".contains(c);
    Some(if build.is_absolute() && abs.chars().all(plain) { abs } else { name })
}

/// The SyncTeX scratch file an engine killed while paused leaves behind: it
/// would make the next compile believe a pass was interrupted (and start over
/// from nothing).
pub(crate) fn clear_busy(out_dir: &Path, job: &str) {
    let _ = std::fs::remove_file(out_dir.join(format!("{job}.synctex(busy)")));
}

/// Throw away the paused engine, if any, and what it left behind.
pub fn drop_warm() {
    let w = WARM.lock().ok().and_then(|mut g| g.take());
    if let Some(w) = w {
        let job_dir = w.key.lines().nth(2).map(PathBuf::from);
        let job = w.key.lines().nth(3).map(str::to_string);
        kill_spawned(w.sp);
        if let (Some(d), Some(j)) = (job_dir, job) {
            clear_busy(&d, &j);
        }
    }
}

/// Project files read while the PREAMBLE was being processed: the recorder's
/// INPUT lines before the job's `.aux` first appears (LaTeX opens it at
/// `\begin{document}`). Distribution files are left out, like in
/// `recorded_inputs` — and so is the engine's own scratch in the working
/// directory, but NOT the build copies there: a preamble kept in a file of its
/// own that Pyx processes (it has a `\py{}`) is read from its `.build.tex`,
/// and leaving the whole directory out meant an edit to it never retired the
/// paused engine. The PDF came out with the old preamble, and the next
/// background compile then saw nothing left to do.
pub(crate) fn preamble_inputs(out_dir: &Path, job: &str, run_dir: &Path, build: &Path) -> Vec<PathBuf> {
    let Ok(fls) = std::fs::read_to_string(out_dir.join(format!("{job}.fls"))) else {
        return Vec::new();
    };
    let aux = format!("{job}.aux").to_lowercase();
    let out_norm = out_dir.to_string_lossy().replace('/', "\\").to_lowercase();
    let warm_norm = format!("{}\\{}\\", out_norm.trim_end_matches('\\'), WARM_DIR.to_lowercase());
    let build_norm = build.to_string_lossy().replace('/', "\\").to_lowercase();
    let mut pwd = run_dir.to_path_buf();
    let mut out: Vec<PathBuf> = Vec::new();
    for l in fls.lines() {
        if let Some(d) = l.strip_prefix("PWD ") {
            pwd = PathBuf::from(d.trim());
            continue;
        }
        let input = l.strip_prefix("INPUT ");
        let Some(f) = input.or_else(|| l.strip_prefix("OUTPUT ")).map(str::trim) else { continue };
        if f.to_lowercase().replace('\\', "/").ends_with(&aux) {
            break;
        }
        if input.is_none() {
            continue;
        }
        let p = Path::new(f);
        let abs = if p.is_absolute() { p.to_path_buf() } else { pwd.join(p) };
        let k = abs.to_string_lossy().replace('/', "\\").to_lowercase();
        // In the working directory only the build copies count; the root one
        // (and its stub) is compared by its text, not by its stamp.
        let scratch = k.starts_with(&out_norm)
            && (!k.ends_with(".tex") || k == build_norm || k.starts_with(&warm_norm));
        if installed_file(&k) || scratch || out.contains(&abs) {
            continue;
        }
        out.push(abs);
    }
    out
}

/// Start the engine that will run the NEXT compile of this build file, and
/// leave it paused after the preamble. Best effort: any failure just means the
/// next compile runs the usual way.
pub(crate) fn spawn_warm(engine_cmd: &str, dir: &Path, out_dir: &Path, job: &str, build: &Path, search_dirs: &[String]) {
    drop_warm();
    let key = warm_key(engine_cmd, dir, out_dir, job, search_dirs);
    if warm_off(&key) {
        return;
    }
    let Ok(text) = std::fs::read_to_string(build) else { return };
    let Some(at) = body_start(&text) else { return };
    let Some(name) = build.file_name().map(|n| n.to_string_lossy().to_string()) else { return };
    let Some(body_ref) = warm_body_ref(build) else { return };
    let preamble = text[..at].to_string();
    let stub_dir = out_dir.join(WARM_DIR);
    if std::fs::create_dir_all(&stub_dir).is_err() {
        return;
    }
    // Same NAME as the build file (in its own folder): an error in the
    // preamble is reported against the file the log parser already knows.
    let stub = stub_dir.join(&name);
    if std::fs::write(&stub, format!("{preamble}{}", warm_tail(&body_ref))).is_err() {
        return;
    }
    // Read before the engine starts: its preamble may empty some of them.
    let listings = listings_stamp(out_dir, job);
    // Stamped BEFORE the engine reads them: a change at any moment after this
    // shows up as a different stamp.
    let deps = preamble_inputs(out_dir, job, dir, build)
        .into_iter()
        .map(|p| {
            let st = file_stamp(&p);
            (p, st)
        })
        .collect();
    let mut cmd = Command::new(engine_cmd);
    if let Some(a) = miktex_installer_arg(engine_cmd) {
        cmd.arg(a);
    }
    cmd.current_dir(dir)
        .arg("-interaction=nonstopmode")
        .arg("-synctex=1")
        .arg(format!("-output-directory={}", out_dir.display()))
        .arg(format!("-jobname={job}"))
        .arg("-recorder")
        .env("TEXINPUTS", texinputs(out_dir, search_dirs));
    lock_down(&mut cmd, out_dir, true);
    // The same PDF driver a normal pass uses: this engine writes the PDF too.
    if let Some(driver) = pdf_driver_arg(engine_cmd) {
        cmd.arg(driver);
    }
    cmd.arg(&stub);
    crate::quiet(&mut cmd);
    let Ok(sp) = spawn_watched(cmd, true) else { return };
    let id = WARM_IDS.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let w = Warm {
        id,
        key,
        preamble,
        born: std::time::SystemTime::now(),
        deps,
        listings,
        sp,
    };
    match WARM.lock() {
        Ok(mut g) => *g = Some(w),
        Err(_) => return,
    }
    // Reaper: a paused engine nobody continues is killed after WARM_MAX_AGE,
    // and one whose PREAMBLE never finishes (a loop before \begin{document})
    // after the same silence the watchdog allows a pass.
    let (out_dir, job) = (out_dir.to_path_buf(), job.to_string());
    std::thread::spawn(move || {
        let started = std::time::Instant::now();
        let stall = std::time::Duration::from_secs(Limits::default().stall_secs);
        loop {
            std::thread::sleep(std::time::Duration::from_secs(2));
            let Ok(mut g) = WARM.lock() else { return };
            let Some(w) = g.as_mut() else { return };
            if w.id != id {
                return; // continued or replaced
            }
            let stalled = w
                .sp
                .watch
                .lock()
                .map(|o| !o.ready && o.last_output.map(|t| t.elapsed()).unwrap_or_else(|| started.elapsed()) > stall)
                .unwrap_or(false);
            let exited = w.sp.child.try_wait().map(|s| s.is_some()).unwrap_or(true);
            if stalled || exited || started.elapsed() > WARM_MAX_AGE {
                let w = g.take();
                drop(g);
                if let Some(w) = w {
                    kill_spawned(w.sp);
                }
                clear_busy(&out_dir, &job);
                return;
            }
        }
    });
}

/// The paused engine, if it can run THIS pass: same command, folders and
/// search path, the identical preamble, alive, young enough, and no project
/// file its preamble read modified since it started. Anything else is killed.
pub(crate) fn take_warm(key: &str, preamble: &str, out_dir: &Path, job: &str) -> Option<Warm> {
    let mut w = WARM.lock().ok()?.take()?;
    let alive = w.sp.child.try_wait().map(|s| s.is_none()).unwrap_or(false);
    let young = w.born.elapsed().map(|a| a < WARM_MAX_AGE).unwrap_or(false);
    let deps_same = w.deps.iter().all(|(p, st)| st.is_some() && file_stamp(p) == *st);
    if alive && young && deps_same && w.key == key && w.preamble == preamble {
        return Some(w);
    }
    kill_spawned(w.sp);
    clear_busy(out_dir, job);
    None
}

pub(crate) fn file_stamp(p: &Path) -> Option<(std::time::SystemTime, u64)> {
    let m = std::fs::metadata(p).ok()?;
    Some((m.modified().ok()?, m.len()))
}

/// Puts the build file back as the compiler wrote it — content AND mtime, so
/// the compiler's "is the build file still the one I wrote?" check holds.
pub(crate) struct RestoreBuild {
    pub(crate) path: PathBuf,
    pub(crate) text: String,
    pub(crate) mtime: Option<std::time::SystemTime>,
}
impl Drop for RestoreBuild {
    fn drop(&mut self) {
        if std::fs::write(&self.path, self.text.as_bytes()).is_ok() {
            if let (Some(t), Ok(f)) = (self.mtime, std::fs::OpenOptions::new().write(true).open(&self.path)) {
                let _ = f.set_modified(t);
            }
        }
    }
}

/// Continue the paused engine on the body of `build`. Err when it could not be
/// handed the body (it is killed then, and the caller runs the pass normally).
pub(crate) fn run_warm(mut w: Warm, build: &Path, out_dir: &Path, job: &str, limits: Limits) -> Result<Watched, ()> {
    use std::io::Write;
    let fail = |w: Warm| {
        kill_spawned(w.sp);
        clear_busy(out_dir, job);
        Err(())
    };
    let Ok(text) = std::fs::read_to_string(build) else { return fail(w) };
    let Some(at) = body_start(&text) else { return fail(w) };
    let mtime = std::fs::metadata(build).and_then(|m| m.modified()).ok();
    let lines = text[..at].matches('\n').count();
    let _restore = RestoreBuild { path: build.to_path_buf(), text: text.clone(), mtime };
    let padded = format!("{}{}", "\n".repeat(lines), &text[at..]);
    if std::fs::write(build, padded.as_bytes()).is_err() {
        return fail(w);
    }
    let sent = w
        .sp
        .stdin
        .as_mut()
        .map(|s| s.write_all(format!("{WARM_GO}\n").as_bytes()).and_then(|_| s.flush()).is_ok())
        .unwrap_or(false);
    if !sent {
        return fail(w);
    }
    // `_restore` puts the build file back when this returns, whatever happened.
    wait_watched(w.sp, limits, true).map_err(|_| ())
}

/// The marker line is Pyx's, not the document's: keep it out of the log.
pub(crate) fn strip_warm_marker(out: String) -> String {
    if !out.contains(WARM_READY) {
        return out;
    }
    out.lines().filter(|l| *l != WARM_READY).collect::<Vec<_>>().join("\n")
}
