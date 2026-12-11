//! LaTeX compilation and toolchain detection.

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

mod process;
pub(crate) use process::*;
mod toolchain;
pub(crate) use toolchain::*;
mod engine;
pub(crate) use engine::*;
mod aux_tools;
pub(crate) use aux_tools::*;
mod chktex;
pub(crate) use chktex::*;
mod tectonic;
pub(crate) use tectonic::*;
mod copies;
pub(crate) use copies::*;
mod pdf;
pub(crate) use pdf::*;
mod diagnose;
pub(crate) use diagnose::*;

#[derive(Serialize)]
pub struct CompileResult {
    pub ok: bool,
    /// The engine's own PDF (`<job>.pdf` in the working directory), set only
    /// when THIS run wrote it. Its SyncTeX index sits beside it, and it is the
    /// viewer's identity for the document (annotations are keyed by it). The
    /// bytes the viewer shows come from `pdf.path`, an immutable copy.
    pub pdf_path: Option<String>,
    pub log: String,
    pub engine: String,
    /// Why the engine was stopped before it finished, if it was: "cancelado"
    /// (the user), "bucle", "sin-progreso", "tiempo", "sustituida" (a newer
    /// request for the same document arrived while this one waited). None for
    /// a run that ended on its own.
    pub stopped: Option<String>,
    /// Every file the engine READ (its `-recorder` list plus the graphics its
    /// log names) that is not part of the TeX installation: the document's
    /// .sty, chapters, images, bibliographies… The app re-checks them before
    /// it trusts that nothing changed.
    /// None when the engine keeps no such list (Tectonic): the app then
    /// never skips a compile on the grounds that nothing changed.
    pub inputs: Option<Vec<String>>,
    /// When the engine started, in ms since the epoch: an input modified after
    /// this was modified DURING the compile, so the PDF may predate it.
    pub started_ms: u64,
    /// The request's number, as the app gave it (0 when it gave none).
    pub gen: u64,
    /// "pdf" (a new PDF was written), "sin-pdf" (the engine ran and wrote
    /// none), "detenido" (stopped by the user, the watchdog or a newer
    /// request) or "error" (the engine could not be run at all).
    pub outcome: String,
    /// Why there is no new PDF, in words the user can act on. NEVER empty
    /// unless `outcome` is "pdf": a compile ends in a PDF or in a reason.
    pub reason: String,
    /// The immutable copy of the PDF this run wrote: what the viewer reads.
    pub pdf: Option<PdfInfo>,
    /// Where the time went.
    pub timings: Timings,
}

/// The copy of a compiled PDF kept for the viewers (see "A PDF nobody is
/// writing" below).
#[derive(Serialize, Clone)]
pub struct PdfInfo {
    pub path: String,
    pub size: u64,
    pub mtime: u64,
}

/// Where a compile's time went, in milliseconds.
#[derive(Serialize, Default, Clone)]
pub struct Timings {
    /// Waiting for another compile to finish.
    pub wait_ms: u64,
    /// Before the first pass: folders, stale copies, the paused engine.
    pub prep_ms: u64,
    /// Each engine pass.
    pub passes_ms: Vec<u64>,
    /// BibTeX, Biber, makeindex.
    pub tools_ms: u64,
    /// XeLaTeX's PDF driver (xdvipdfmx), run once after the last pass.
    pub driver_ms: u64,
    /// After the last pass: checking the PDF, copying it, listing the inputs.
    pub finish_ms: u64,
    pub total_ms: u64,
    /// The first pass was run by the engine left paused after its preamble.
    pub warm: bool,
}

/// The engine's `TEXINPUTS`, in precedence order:
///
///   1. `.` — the project folder the engine runs from. FIRST, so anything a
///      document already resolves (an image or `.sty` beside the main file)
///      keeps resolving to exactly that file.
///   2. the working directory, where the `.build.tex` copies live.
///   3. the folder of every file the document pulls in, so an image or package
///      sitting next to a chapter in a subfolder resolves too. Checked against
///      pdflatex and xelatex: with a chapter's folder AHEAD of `.`, an image in
///      that folder silently replaced a same-named one beside the main file.
///   4. the distribution's defaults. The separator is `;` on Windows and `:`
///      elsewhere, and the TRAILING one is what tells kpathsea "…and then the
///      usual places" — without it the engine stops finding LaTeX itself.
fn texinputs(out_dir: &Path, search_dirs: &[String]) -> String {
    let sep = if cfg!(windows) { ';' } else { ':' };
    let mut v = String::new();
    if let Ok(prev) = std::env::var("TEXINPUTS") {
        if !prev.is_empty() {
            v.push_str(&prev);
            if !prev.ends_with(sep) {
                v.push(sep);
            }
        }
    }
    v.push('.');
    v.push(sep);
    v.push_str(&out_dir.to_string_lossy());
    v.push(sep);
    for d in search_dirs.iter().filter(|d| !d.is_empty()) {
        v.push_str(d);
        v.push(sep);
    }
    v
}

/// Extensions of files a pass writes that the NEXT pass does not read back —
/// outputs, logs, and inputs of external tools (makeindex, bibtex, biber) that
/// another LaTeX pass cannot bring up to date. A change in any of these is
/// never a reason for one more pass. `.aux` and `.out` are left out too: a
/// label or bookmark that moved already makes LaTeX print "Rerun…".
const NOT_READ_BACK: &[&str] = &[
    "log", "pdf", "synctex", "synctex.gz", "fls", "xdv", "dvi", "ps", "aux", "out",
    "idx", "ilg", "ind", "glo", "gls", "glg", "acn", "acr", "alg", "ist",
    // nomencl and the glossaries' symbol list: makeindex inputs and outputs
    // like the ones above. Left out, each compile of a document with a
    // nomenclature ran a second full pass for nothing.
    "nlo", "nls", "nlg", "slo", "sls", "slg",
    "bcf", "run.xml", "bbl", "blg", "pyxtools",
];

/// Content fingerprint of every listing this job writes at `\end{document}`
/// and reads back on the next pass: the table of contents and the lists of
/// figures and tables — and just as much tocloft's `\newlistof` lists
/// (`.tocA`, `.tocB`, …), minitoc's `.mtc*`, listings' `.lol`, beamer's
/// `.nav`, any package's own list file.
///
/// It used to look at `.toc`, `.lof` and `.lot` only. A template that builds
/// each document's index with `\newlistof{tocA}` then got ONE pass for an edit
/// that only changed that index — renaming a section or a data table — and
/// the PDF kept the previous index until the user pressed compile again. It
/// looked random: an edit that also moved a label printed "Rerun" and was
/// settled, one that did not was not.
///
/// A list file that did not exist before the pass and does after counts as a
/// change too, which is what a first compile in a fresh working directory
/// needs.
fn listings_stamp(out_dir: &Path, job: &str) -> Vec<(String, Vec<u8>)> {
    let prefix = format!("{job}.");
    let mut v: Vec<(String, Vec<u8>)> = std::fs::read_dir(out_dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            let ext = name.strip_prefix(&prefix)?.to_string();
            let skip = ext.contains("(busy)")
                || ext.ends_with(".tex")
                || ext.ends_with(".pdf")
                || NOT_READ_BACK.contains(&ext.as_str());
            if skip || !e.file_type().ok()?.is_file() {
                return None;
            }
            Some((ext, std::fs::read(e.path()).ok()?))
        })
        .collect();
    v.sort();
    v
}

/// Does the file end like a PDF does? A writer that dies mid-document leaves a
/// file with a FRESH mtime and no trailer: with xelatex that happens every time
/// an `\includegraphics` target is missing — TeX recovers from the error, but
/// xdvipdfmx, which receives the pages through a pipe, stops with "Image
/// inclusion failed" and xelatex then fails writing to the dead pipe. Treating
/// that file as the result made the viewer fail with "Invalid PDF structure",
/// which is all the user ever got to see.
fn pdf_complete(p: &Path) -> bool {
    use std::io::{Read, Seek, SeekFrom};
    let Ok(mut f) = std::fs::File::open(p) else { return false };
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    let tail = len.min(2048) as i64;
    if tail == 0 || f.seek(SeekFrom::End(-tail)).is_err() {
        return false;
    }
    let mut buf = Vec::new();
    f.read_to_end(&mut buf).is_ok() && buf.windows(5).any(|w| w == b"%%EOF")
}

/// Images the engine reported as missing (`File `x.png' not found`), in order,
/// without repeats.
fn missing_images(log: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for l in log.lines() {
        if let Some(rest) = l.strip_prefix("LaTeX Warning: File `") {
            if let Some(end) = rest.find("' not found") {
                let name = rest[..end].to_string();
                if !out.contains(&name) {
                    out.push(name);
                }
            }
        }
    }
    out
}

/// Forget what earlier passes left for this job: cross-reference data, lists,
/// the SyncTeX index (finished or not), the recorder file. The next pass then
/// starts exactly like a first compile — the PDF, the log and the processed
/// `.build.tex` copies are kept. Only ever touches the working directory.
///
/// Needed after a pass that did not end on its own (stopped, killed, crashed):
/// whatever it was writing — an `.aux` cut in half, a `.synctex(busy)` — would
/// otherwise poison the next compile, and an `.aux` cut in half is the classic
/// "it only works after deleting the temporary files".
fn clean_intermediates(out_dir: &Path, job: &str) {
    fn walk(dir: &Path, job_prefix: &str, depth: u32) {
        let Ok(rd) = std::fs::read_dir(dir) else { return };
        for e in rd.flatten() {
            let p = e.path();
            let Ok(ft) = e.file_type() else { continue };
            let name = e.file_name().to_string_lossy().to_string();
            if ft.is_dir() {
                // Pyx's own folders (the paused engine's stub, the viewers'
                // copies of the PDF) are not the engine's state.
                if depth > 0 && !name.starts_with("_pyx") {
                    walk(&p, job_prefix, depth - 1);
                }
                continue;
            }
            let lower = name.to_lowercase();
            let doomed = if let Some(ext) = name.strip_prefix(job_prefix) {
                let ext = ext.to_lowercase();
                !(ext.ends_with("pdf") || ext == "log" || ext.ends_with("tex"))
            } else {
                // \include'd chapters write their own .aux; any interrupted
                // SyncTeX index too.
                lower.ends_with(".aux") || lower.contains(".synctex(busy)")
            };
            if doomed {
                let _ = std::fs::remove_file(&p);
            }
        }
    }
    walk(out_dir, &format!("{job}."), 3);
}

/// Did a previous pass of this job die before it finished? Its SyncTeX index
/// is still marked busy.
fn interrupted_before(out_dir: &Path, job: &str) -> bool {
    out_dir.join(format!("{job}.synctex(busy)")).exists()
}

/// Is the first error of this run one TeX met while reading the job's own
/// `.aux`? Then the error is in what an earlier run wrote, not in the document,
/// and the same compile from a clean state is the cure.
fn aux_poisoned(log: &str, job: &str) -> bool {
    let Some(first) = log.find("\n! ") else { return false };
    let before = &log[..first];
    let aux = format!("{job}.aux");
    match before.rfind(&aux) {
        Some(at) => !before[at..].contains(')'),
        None => false,
    }
}

/// Part of the TeX distribution or the system's fonts, not of the project.
/// `k` is a lowercased path with `\` separators.
fn installed_file(k: &str) -> bool {
    k.contains("\\miktex\\") || k.contains("texmf") || k.contains("\\texlive\\")
        || k.contains("/texlive/") || k.contains("\\windows\\fonts\\")
        || k.contains("\\fontconfig\\") || k.ends_with(".fmt")
}

/// Files the engine read that are not part of the TeX installation.
///
/// From the recorder list (`-recorder`: every file TeX opened) plus the
/// graphics the log names — images go to the PDF driver, which the recorder
/// does not always see. Relative names are resolved against the folder the
/// engine ran in.
fn recorded_inputs(out_dir: &Path, job: &str, run_dir: &Path, log: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let out_norm = out_dir.to_string_lossy().replace('/', "\\").to_lowercase();
    let mut add = |raw: &str, base: &Path| {
        let raw = raw.trim().trim_matches('"');
        if raw.is_empty() {
            return;
        }
        let p = Path::new(raw);
        let abs = if p.is_absolute() { p.to_path_buf() } else { base.join(p) };
        let s = abs.to_string_lossy().to_string();
        let k = s.replace('/', "\\").to_lowercase();
        // The distribution (MiKTeX, TeX Live), system fonts, and the working
        // directory itself (the .build.tex copies are tracked by content).
        if installed_file(&k) || k.starts_with(&out_norm) {
            return;
        }
        if seen.insert(k) {
            out.push(s);
        }
    };
    if let Ok(fls) = std::fs::read_to_string(out_dir.join(format!("{job}.fls"))) {
        let mut pwd = run_dir.to_path_buf();
        for l in fls.lines() {
            if let Some(d) = l.strip_prefix("PWD ") {
                pwd = PathBuf::from(d.trim());
            } else if let Some(f) = l.strip_prefix("INPUT ") {
                add(f, &pwd);
            }
        }
    }
    for l in log.lines() {
        if let Some(rest) = l.strip_prefix("File: ") {
            if let Some(end) = rest.find(" Graphic file") {
                add(&rest[..end], run_dir);
            }
        }
    }
    out
}

/// What to do about the NEXT compile's preamble once this one is done.
#[derive(Clone, Copy, PartialEq)]
pub enum Prewarm {
    No,
    /// Before returning (the tests: they look at the paused engine at once).
    #[allow(dead_code)]
    Now,
    /// After the result has been handed over — see `PrewarmJob`.
    Later,
}

pub struct CompileOpts {
    /// The TeX `-jobname`, so `doc.build.tex` produces `doc.pdf`.
    pub jobname: Option<String>,
    pub search_dirs: Vec<String>,
    /// Start from nothing: no .aux, lists or SyncTeX index of earlier runs.
    pub clean_first: bool,
    /// The engine left paused after the last compile may run the first pass.
    /// A compile the user asked for by hand does not take it: that one is the
    /// ground truth, run the way TeXstudio would.
    pub use_warm: bool,
    pub prewarm: Prewarm,
    /// The app's own number for this request; it comes back in the result.
    pub gen: u64,
}

/// Starting the next compile's engine, put off until this compile's result has
/// reached the window.
///
/// It used to start BEFORE the result was returned: a second engine loading
/// fonts and packages at the very moment the viewer was parsing and painting
/// the new PDF, on the same cores. It also must not start if another compile
/// has begun meanwhile — that one owns the working directory now.
pub struct PrewarmJob {
    seq: u64,
    engine_cmd: String,
    dir: PathBuf,
    out_dir: PathBuf,
    job: String,
    build: PathBuf,
    search_dirs: Vec<String>,
}

impl PrewarmJob {
    pub fn start_later(self) {
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(250));
            self.start();
        });
    }
    fn start(self) {
        use std::sync::atomic::Ordering;
        let _lock = match COMPILE_LOCK.try_lock() {
            Ok(g) => g,
            Err(std::sync::TryLockError::Poisoned(e)) => e.into_inner(),
            Err(std::sync::TryLockError::WouldBlock) => return, // a compile is running
        };
        if COMPILE_SEQ.load(Ordering::SeqCst) != self.seq {
            return; // a newer compile came and went: it left its own
        }
        spawn_warm(&self.engine_cmd, &self.dir, &self.out_dir, &self.job, &self.build, &self.search_dirs);
    }
}

/// Marks a request as the one in flight, for `cancel()` and the watchdogs.
struct InFlight;
impl InFlight {
    fn enter(seq: u64) -> InFlight {
        IN_FLIGHT.store(seq, std::sync::atomic::Ordering::SeqCst);
        THIS_SEQ.with(|c| c.set(seq));
        InFlight
    }
}
impl Drop for InFlight {
    fn drop(&mut self) {
        IN_FLIGHT.store(0, std::sync::atomic::Ordering::SeqCst);
        THIS_SEQ.with(|c| c.set(0));
    }
}

/// A result for a request that did not run the engine.
fn not_run(engine: &str, stopped: Option<&str>, outcome: &str, reason: String, log: String) -> CompileResult {
    CompileResult {
        ok: false,
        pdf_path: None,
        log,
        engine: engine.to_string(),
        stopped: stopped.map(str::to_string),
        inputs: Some(Vec::new()),
        started_ms: now_ms(),
        gen: 0,
        outcome: outcome.to_string(),
        reason,
        pdf: None,
        timings: Timings::default(),
    }
}

/// One line per compile in `%LOCALAPPDATA%\com.pyx.studio\logs\compile.jsonl`: what was
/// asked, how it ended and where the time went. "It said done and nothing
/// changed" can then be answered from a file instead of from memory.
fn log_compile(path: &str, res: &Result<(CompileResult, Option<PrewarmJob>), String>, seq: u64, gen: u64) {
    if cfg!(test) {
        return;
    }
    let line = match res {
        Ok((r, _)) => serde_json::json!({
            "t": now_ms(), "seq": seq, "gen": gen, "doc": path, "engine": r.engine,
            "outcome": r.outcome, "reason": r.reason, "stopped": r.stopped,
            "ok": r.ok, "pdf": r.pdf.as_ref().map(|p| p.size), "timings": r.timings,
        }),
        Err(e) => serde_json::json!({
            "t": now_ms(), "seq": seq, "gen": gen, "doc": path, "outcome": "error", "reason": e,
        }),
    };
    crate::workspace::append_log("compile.jsonl", &line.to_string());
}

/// Compile a `.tex` file with the chosen engine. Runs `passes` times so table
/// of contents / cross references can settle (1 is fastest, 2 resolves refs).
///
/// The output PDF is `<jobname>.pdf` (or `<stem>.pdf` when no jobname is
/// given). One compile runs at a time: a request that arrives while another
/// runs waits, and does not run at all if a newer one for the same working
/// directory arrived meanwhile (see "One compile at a time, numbered").
pub fn compile_with(
    path: &str,
    project_dir: &str,
    engine: &str,
    passes: u32,
    opts: CompileOpts,
) -> Result<(CompileResult, Option<PrewarmJob>), String> {
    use std::sync::atomic::Ordering;
    let t_all = std::time::Instant::now();
    let seq = COMPILE_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
    let dir_key = Path::new(path)
        .parent()
        .map(|d| d.to_string_lossy().replace('/', "\\").to_lowercase())
        .unwrap_or_default();
    if let Ok(mut g) = NEWEST.lock() {
        g.get_or_insert_with(Default::default).insert(dir_key.clone(), seq);
    }
    let _lock = COMPILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let wait_ms = t_all.elapsed().as_millis() as u64;
    let _flight = InFlight::enter(seq);
    let newest = NEWEST.lock().ok().and_then(|g| g.as_ref().and_then(|m| m.get(&dir_key).copied())).unwrap_or(seq);
    let mut res = if newest != seq {
        Ok((
            not_run(engine, Some("sustituida"), "detenido", "Sustituida por una compilación más reciente del mismo documento.".into(), String::new()),
            None,
        ))
    } else if stop_asked(seq) {
        Ok((
            not_run(
                engine,
                Some("cancelado"),
                "detenido",
                "Compilación detenida por el usuario.".into(),
                "===== Pyx: compilación detenida =====\nCompilación detenida por el usuario.\n".into(),
            ),
            None,
        ))
    } else {
        let first = compile_locked(seq, path, project_dir, engine, passes, &opts);
        // A font MiKTeX has but cannot find: refresh its file database and
        // font maps (as «MiKTeX Console → Tasks» would) and compile once more.
        match &first {
            Ok((r, _)) if r.outcome == "sin-pdf" && font_problem(&r.log) && !FONT_MAPS_DONE.swap(true, Ordering::SeqCst) => {
                if let Some(tool) = miktex_initexmf(engine) {
                    let mut log = String::from("===== Pyx: falta una fuente: se actualizan los mapas de fuentes de MiKTeX =====\n");
                    for args in [["--update-fndb"], ["--mkmaps"]] {
                        let mut c = Command::new(&tool);
                        c.args(args);
                        crate::quiet(&mut c);
                        let ok = c.output().map(|o| o.status.success()).unwrap_or(false);
                        log.push_str(&format!("initexmf {}: {}\n", args[0], if ok { "hecho" } else { "falló" }));
                    }
                    match compile_locked(seq, path, project_dir, engine, passes, &opts) {
                        Ok((mut r2, w)) => {
                            r2.log = format!("{log}\n{}", r2.log);
                            Ok((r2, w))
                        }
                        e => e,
                    }
                } else {
                    first
                }
            }
            _ => first,
        }
    };
    if let Ok((r, _)) = res.as_mut() {
        r.gen = opts.gen;
        r.timings.wait_ms = wait_ms;
        r.timings.total_ms = t_all.elapsed().as_millis() as u64;
    }
    log_compile(path, &res, seq, opts.gen);
    res
}

/// The MiKTeX font maps are refreshed at most once per session.
static FONT_MAPS_DONE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// `compile_with` the way the tests call it: `warm` both uses the paused
/// engine and leaves the next one paused before returning.
#[cfg(test)]
#[allow(clippy::too_many_arguments)]
pub fn compile(
    path: &str,
    project_dir: &str,
    engine: &str,
    passes: u32,
    jobname: Option<String>,
    search_dirs: &[String],
    clean_first: bool,
    warm: bool,
) -> Result<CompileResult, String> {
    let opts = CompileOpts {
        jobname,
        search_dirs: search_dirs.to_vec(),
        clean_first,
        use_warm: warm,
        prewarm: if warm { Prewarm::Now } else { Prewarm::No },
        gen: 0,
    };
    compile_with(path, project_dir, engine, passes, opts).map(|(r, _)| r)
}

fn compile_locked(
    seq: u64,
    path: &str,
    project_dir: &str,
    engine: &str,
    passes: u32,
    opts: &CompileOpts,
) -> Result<(CompileResult, Option<PrewarmJob>), String> {
    let t_prep = std::time::Instant::now();
    let search_dirs: &[String] = &opts.search_dirs;
    let clean_first = opts.clean_first;
    let src = Path::new(path);
    if !src.exists() {
        return Err(format!("No existe el archivo: {path}"));
    }
    // The engine RUNS from the project folder — that is what makes relative
    // paths in the source (\includegraphics{xref/…}, a .sty next to the
    // document) resolve exactly as the author wrote them — but it WRITES to the
    // working directory, which lives outside the project entirely. See
    // workspace.rs for why.
    let dir = Path::new(project_dir);
    let out_dir = src
        .parent()
        .ok_or("El documento no tiene carpeta contenedora")?
        .to_path_buf();
    let file = src.to_string_lossy().to_string();

    let engine = match engine {
        "pdflatex" | "lualatex" | "xelatex" | "tectonic" => engine,
        _ => "xelatex",
    };
    let engine_cmd = resolve_engine(engine).ok_or_else(|| {
        format!(
            "No se encontró el motor «{engine}». Instala MiKTeX o TeX Live, o Tectonic \
             (un único programa que descarga los paquetes que necesita)."
        )
    })?;

    let jobname = opts.jobname.clone().filter(|s| !s.trim().is_empty());
    let out_name = jobname
        .clone()
        .unwrap_or_else(|| src.file_stem().unwrap_or_default().to_string_lossy().to_string());

    // ---- one folder for every scratch file the engine produces ----
    //
    // A LaTeX run litters the document's folder with .aux, .log, .fls, .toc,
    // .out, .lof, .lot, .maf, .mtc*, .nav, .snm … On a document with chapters
    // that is dozens of files the author never asked for and cannot tell apart
    // from their own. `-output-directory` sends all of it into ONE place.
    //
    // The engine still RUNS from the document's folder, so relative paths in
    // the source (\includegraphics{xref/…}, \input{cap/…}) resolve exactly as
    // they did before. And keeping the .aux files between runs is what lets
    // cross-references settle in two passes instead of three.
    std::fs::create_dir_all(&out_dir)
        .map_err(|e| format!("No se pudo crear la carpeta de compilación: {e}"))?;
    // Until this returns, a save must not pack this directory (workspace.rs).
    let _busy = crate::workspace::mark_busy(&out_dir);
    mirror_project_dirs(dir, &out_dir, search_dirs, clean_first);

    let mut log = String::new();
    let mut timings = Timings::default();

    // No file of the project may stand in for a build copy (see
    // remove_shadowing_copies). One that cannot be deleted stops the compile:
    // going on would typeset its old text and call that a result.
    let (removed, stuck) = remove_shadowing_copies(dir, &out_dir);
    if !removed.is_empty() {
        log.push_str("===== Pyx: copias de compilación antiguas =====\n");
        log.push_str(
            "En la carpeta del proyecto había copias de compilación de una versión anterior de Pyx; \
             el motor las habría leído en lugar del texto actual. Se han borrado:\n",
        );
        for r in &removed {
            log.push_str(&format!("  {r}\n"));
        }
        log.push('\n');
    }
    if !stuck.is_empty() {
        let reason = format!(
            "En la carpeta del proyecto hay copias de compilación antiguas que no se pueden borrar \
             y que el motor leería en lugar del texto actual. Bórralas a mano: {}",
            stuck.join(", ")
        );
        log.push_str(&format!("===== Pyx: no se ha compilado =====\n{reason}\n"));
        return Ok((not_run(engine, None, "error", reason, log), None));
    }

    // The previous PDF steps aside: from here on, a `<job>.pdf` that exists
    // was written by this run. If it cannot be moved, another program has it
    // open, and no engine could write it either — say so now.
    let pdf = out_dir.join(format!("{out_name}.pdf"));
    let mut park = match ParkedPdf::park(&pdf) {
        Ok(p) => p,
        Err(reason) => {
            log.push_str(&format!("===== Pyx: no se ha compilado =====\n{reason}\n"));
            return Ok((not_run(engine, None, "sin-pdf", reason, log), None));
        }
    };

    if engine == "tectonic" {
        // Its own reruns and BibTeX; none of the pass logic below applies.
        return compile_tectonic(
            &engine_cmd, src, dir, &out_dir, &out_name, search_dirs, clean_first, park, log, timings, t_prep,
        )
        .map(|r| (r, None));
    }

    let passes = passes.clamp(1, 3);
    const MAX_PASSES: u32 = 3;
    let mut clean = false;
    let mut stopped: Option<String> = None;
    let mut stop_why = String::new();
    let started_ms = now_ms();
    let warm_id = warm_key(&engine_cmd, dir, &out_dir, &out_name, search_dirs);

    // The engine left paused after the last compile, if it can run this one
    // (see "Warm engine"). Taken BEFORE the check below: while it waits, the
    // SyncTeX index it has open is marked busy, and that is not a dead pass.
    let mut warm_engine = if opts.use_warm && !clean_first && passes == 1 {
        std::fs::read_to_string(src)
            .ok()
            .and_then(|t| body_start(&t).map(|at| t[..at].to_string()))
            .and_then(|pre| take_warm(&warm_id, &pre, &out_dir, &out_name))
    } else {
        drop_warm();
        None
    };
    if warm_engine.is_none() {
        // A paused engine that could not be used is gone: so is its index.
        clear_busy(&out_dir, &out_name);
    }

    // A compile from scratch (asked for), or one after a pass that never
    // finished (its SyncTeX index is still marked busy): nothing an earlier
    // run left behind may take part in this one.
    if clean_first || (warm_engine.is_none() && interrupted_before(&out_dir, &out_name)) {
        clean_intermediates(&out_dir, &out_name);
    }
    let mut healed = false;
    // The pass the paused engine ran did not end clean and is being repeated
    // by a fresh engine: if THAT one is clean, the paused engine was wrong.
    let mut recheck_cold = false;
    let mut last_pass = String::new();
    timings.prep_ms = t_prep.elapsed().as_millis() as u64;

    let stop_note = |log: &mut String| {
        log.push_str("===== Pyx: compilación detenida =====\nCompilación detenida por el usuario.\n");
    };

    let xdv_driver = xdvipdfmx_for(&engine_cmd);
    let split_driver = xdv_driver.is_some();
    // Did the last pass leave an .xdv (and no PDF) for the driver?
    let mut xdv_pending = false;
    let mut i = 0;
    while i < MAX_PASSES {
        // "Detener" between two passes, or while a tool ran: no engine was
        // there to kill, so the request is honoured here.
        if stop_asked(seq) {
            clean_intermediates(&out_dir, &out_name);
            stop_note(&mut log);
            stopped = Some("cancelado".into());
            stop_why = "Compilación detenida por el usuario.".into();
            clean = false;
            break;
        }
        let mut cmd = Command::new(&engine_cmd);
        // Like TeXstudio: NO -halt-on-error. In nonstopmode TeX recovers from
        // errors and still emits a PDF when it can; the problems stay visible
        // in the log panel. Halting on the first error made documents that
        // "work" in TeXstudio produce nothing here.
        if let Some(a) = miktex_installer_arg(&engine_cmd) {
            cmd.arg(a);
        }
        cmd.current_dir(dir)
            .arg("-interaction=nonstopmode")
            .arg("-synctex=1")
            .arg(format!("-output-directory={}", out_dir.display()))
            // The generated `.build.tex` copies live in the working directory,
            // so the engine has to look there for the children a parent pulls
            // in. The trailing separator keeps the default search paths.
            .env("TEXINPUTS", texinputs(&out_dir, search_dirs));
        lock_down(&mut cmd, &out_dir, true);
        // A pass we ALREADY know is not the last one exists only to settle
        // references and the table of contents — its PDF is thrown away. In
        // draft mode the engine skips font loading, image processing and the
        // whole shipout, which is where most of the time in a figure-heavy
        // engineering report goes, and still writes the .aux/.toc the next pass
        // reads. xelatex has no -draftmode, but `-no-pdf` skips its PDF driver
        // (xdvipdfmx) the same way — exactly what latexmk does.
        let final_pass = i + 1 >= passes;
        // XeLaTeX with its driver apart: no pass writes the PDF (see
        // xdvipdfmx_for); the driver runs once after the loop.
        if final_pass && split_driver {
            cmd.arg("-no-pdf");
        } else if !final_pass {
            match engine {
                "pdflatex" | "lualatex" => {
                    cmd.arg("-draftmode");
                }
                _ => {
                    cmd.arg("-no-pdf");
                }
            }
        }
        if let Some(j) = jobname.as_ref() {
            cmd.arg(format!("-jobname={j}"));
        }
        // The pass that writes the PDF writes it fast (see FAST_PDF).
        if final_pass && !split_driver {
            if let Some(driver) = pdf_driver_arg(&engine_cmd) {
                cmd.arg(driver);
            }
        }
        // Every file the engine opens, for the app's "did anything change?"
        cmd.arg("-recorder");
        crate::quiet(&mut cmd);
        cmd.arg(&file);
        // The list files as the previous pass left them. For a pass the paused
        // engine runs, as they were BEFORE it started: its preamble may have
        // emptied some since (see Warm::listings).
        let listings_before = match warm_engine.as_ref() {
            Some(w) => w.listings.clone(),
            None => listings_stamp(&out_dir, &out_name),
        };
        let t_pass = std::time::Instant::now();
        // The paused engine runs the first pass when it can; a failure to
        // hand it the body falls back to the ordinary pass, same result.
        let warm_run = warm_engine
            .take()
            .and_then(|w| run_warm(w, src, &out_dir, &out_name, Limits::default()).ok());
        let warmed = warm_run.is_some();
        let run = match warm_run {
            Some(r) => r,
            None => run_watched(cmd, Limits::default()).map_err(|e| {
                // Uninstalled or moved since it was found: look again next time.
                forget_engine(engine);
                crate::spawn_error(engine, Some(dir), &e)
            })?,
        };
        timings.passes_ms.push(t_pass.elapsed().as_millis() as u64);
        timings.warm |= warmed;
        xdv_pending = split_driver && !warmed;

        log.push_str(&format!(
            "===== Pasada {} ({}{}) =====\n",
            i + 1,
            engine,
            if warmed { ", preámbulo ya cargado" } else { "" }
        ));
        let pass_out = strip_warm_marker(run.stdout);
        log.push_str(&pass_out);
        if !run.stderr.trim().is_empty() {
            log.push_str(&run.stderr);
        }
        log.push('\n');
        last_pass = format!("{pass_out}\n{}", run.stderr);
        if let Some((code, why)) = run.stopped {
            // Whatever this pass was writing is half-written: the next compile
            // must not build on it.
            clean_intermediates(&out_dir, &out_name);
            log.push_str("===== Pyx: compilación detenida =====\n");
            log.push_str(&why);
            log.push('\n');
            if code != "cancelado" {
                let tail: Vec<&str> = pass_out.lines().rev().take(12).collect();
                log.push_str("\nÚltimas líneas antes de detenerlo:\n");
                for l in tail.into_iter().rev() {
                    log.push_str("  ");
                    log.push_str(l);
                    log.push('\n');
                }
            }
            stop_why = why;
            stopped = Some(code);
            clean = false;
            break;
        }
        // Exit status 0 = no TeX errors at all ("clean"). A nonzero status just
        // means errors were recovered — the pass still ran to completion, so
        // reference-settling reruns are still meaningful.
        clean = run.success;
        // A pass run by the paused engine is trusted only when it is beyond
        // doubt: no error and a complete PDF. Anything else is repeated right
        // here by a fresh engine, the way a normal compile would have run —
        // an error must be the DOCUMENT's, never an artefact of how the pass
        // was started. (It used to be taken as it came, and the next engine
        // was left paused on top of it.)
        if warmed && !(clean && pdf.exists() && pdf_complete(&pdf)) {
            let _ = std::fs::remove_file(&pdf);
            log.push_str(
                "===== Pyx: la pasada con el preámbulo ya cargado no terminó limpia; \
                 se repite con un motor nuevo =====\n",
            );
            recheck_cold = true;
            continue;
        }
        if recheck_cold {
            recheck_cold = false;
            if clean && pdf.exists() && pdf_complete(&pdf) {
                // Same text, a clean result this time: the paused engine does
                // not reproduce a normal compile of this document. No more of
                // it for this document in this session.
                if let Ok(mut off) = WARM_OFF.lock() {
                    off.push(warm_id.clone());
                }
                log.push_str(
                    "===== Pyx: este documento se compilará sin precargar el preámbulo \
                     (el motor en espera dio un resultado distinto) =====\n",
                );
            }
        }
        // The first error came from reading what an EARLIER run wrote (an .aux
        // cut short, from a version of the document with different macros):
        // start over from a clean state, once.
        if !clean && !healed && aux_poisoned(&pass_out, &out_name) {
            healed = true;
            clean_intermediates(&out_dir, &out_name);
            log.push_str("===== Pyx: datos auxiliares de una compilación anterior dañados; \
                          se repite desde cero =====\n");
            continue;
        }
        // Extra passes only when TeX actually needs one: unsettled references
        // ("Rerun to get…"), or a listing whose CONTENT this pass changed —
        // including one that did not exist before it. LaTeX warns when labels
        // move but says nothing when an index does: a new section title is
        // written to the list file at \end{document}, after the stale one was
        // already typeset. Comparing the files is what lets the compiler ask
        // for ONE pass and still never show an out-of-date index. Most
        // compiles still finish in a single, fast pass.
        // Bibliography and index tools run between passes, latexmk-style, and
        // only when their input changed; new output means one more pass.
        let t_tools = std::time::Instant::now();
        let tools_changed = run_aux_tools(dir, &out_dir, &out_name, search_dirs, &mut log);
        timings.tools_ms += t_tools.elapsed().as_millis() as u64;
        let needs_rerun = tools_changed
            || pass_out.contains("Rerun to get")
            || pass_out.contains("rerun LaTeX")
            || pass_out.contains("Rerun LaTeX")
            || listings_stamp(&out_dir, &out_name) != listings_before;
        if i + 1 >= passes && !needs_rerun {
            break;
        }
        i += 1;
    }
    // Stopped while a tool ran (the tool was killed; no pass followed).
    if stopped.is_none() && stop_asked(seq) {
        stop_note(&mut log);
        stopped = Some("cancelado".into());
        stop_why = "Compilación detenida por el usuario.".into();
        clean = false;
    }

    // Nothing is moved back: the PDF and its SyncTeX index stay in the working
    // directory, side by side, which is exactly where the `synctex` CLI expects
    // to find the index for a given PDF. The user's folder keeps only what the
    // user put in it.
    if let (true, None, Some(drv)) = (xdv_pending, stopped.as_ref(), xdv_driver.as_ref()) {
        let xdv = out_dir.join(format!("{out_name}.xdv"));
        if xdv.is_file() {
            let t_drv = std::time::Instant::now();
            let mut c = Command::new(drv);
            // From the PROJECT's folder, like the engine: images and PDFs are
            // named relative to it (`./portada.pdf`). Run from the working
            // folder, the driver did not find them and wrote no PDF at all.
            c.current_dir(dir).arg("-q").arg("-E");
            if FAST_PDF.load(std::sync::atomic::Ordering::Relaxed) {
                c.arg("-z").arg("1");
            }
            c.arg("-o").arg(&pdf).arg(&xdv).env("TEXINPUTS", texinputs(&out_dir, search_dirs));
            lock_down(&mut c, &out_dir, true);
            crate::quiet(&mut c);
            // An image the driver could not include is only a warning to
            // xdvipdfmx: the PDF came out complete but WITHOUT that picture,
            // which then seemed to vanish and come back. It is redone below.
            let mut lost_image = false;
            match run_watched(c, Limits::default()) {
                Ok(r) => {
                    lost_image = driver_lost_image(&r.stdout) || driver_lost_image(&r.stderr);
                    if !r.stderr.trim().is_empty() || !r.stdout.trim().is_empty() {
                        log.push_str("===== xdvipdfmx =====\n");
                        log.push_str(&r.stdout);
                        log.push_str(&r.stderr);
                        log.push('\n');
                    }
                    if let Some((code, why)) = r.stopped {
                        log.push_str(&format!("===== Pyx: xdvipdfmx detenido =====\n{why}\n"));
                        stop_why = why;
                        stopped = Some(code);
                    }
                }
                Err(e) => {
                    log.push_str(&format!("===== Pyx: no se pudo ejecutar xdvipdfmx ({e}) =====\n"));
                }
            }
            timings.driver_ms = t_drv.elapsed().as_millis() as u64;
            // Never worse than before: if the driver apart did not leave a
            // complete, fresh PDF (whatever the reason), the last pass is run
            // once more the way it always was, with xelatex's own driver.
            let fresh = std::fs::metadata(&pdf)
                .and_then(|m| m.modified())
                .map(|t| t.elapsed().map(|e| e.as_millis() as u64 <= timings.driver_ms + 2000).unwrap_or(true))
                .unwrap_or(false);
            let cancelled = stopped.as_deref() == Some("cancelado") || stop_asked(seq);
            if !cancelled && (lost_image || !(fresh && pdf_complete(&pdf))) {
                log.push_str("===== Pyx: el PDF se escribe con la última pasada, como antes =====\n");
                stopped = None;
                stop_why.clear();
                let mut cmd = Command::new(&engine_cmd);
                if let Some(a) = miktex_installer_arg(&engine_cmd) {
                    cmd.arg(a);
                }
                cmd.current_dir(dir)
                    .arg("-interaction=nonstopmode")
                    .arg("-synctex=1")
                    .arg(format!("-output-directory={}", out_dir.display()))
                    .env("TEXINPUTS", texinputs(&out_dir, search_dirs));
                lock_down(&mut cmd, &out_dir, true);
                if let Some(j) = jobname.as_ref() {
                    cmd.arg(format!("-jobname={j}"));
                }
                if let Some(driver) = pdf_driver_arg(&engine_cmd) {
                    cmd.arg(driver);
                }
                cmd.arg("-recorder");
                crate::quiet(&mut cmd);
                cmd.arg(&file);
                let t_pass = std::time::Instant::now();
                match run_watched(cmd, Limits::default()) {
                    Ok(run) => {
                        timings.passes_ms.push(t_pass.elapsed().as_millis() as u64);
                        let out = strip_warm_marker(run.stdout);
                        log.push_str(&out);
                        log.push_str(&run.stderr);
                        log.push('\n');
                        last_pass = format!("{out}\n{}", run.stderr);
                        clean = run.success;
                        if let Some((code, why)) = run.stopped {
                            stop_why = why;
                            stopped = Some(code);
                            clean = false;
                        }
                    }
                    Err(e) => log.push_str(&format!("===== Pyx: no se pudo repetir la pasada ({e}) =====\n")),
                }
            }
            let _ = std::fs::remove_file(&xdv);
        }
    }
    let t_fin = std::time::Instant::now();
    let (pdf_fresh, info) = settle_pdf(&mut park, &out_dir, &out_name, engine, &mut log);

    let inputs = if stopped.is_none() {
        let mut v = recorded_inputs(&out_dir, &out_name, dir, &log);
        for b in bibliography_inputs(dir, &out_dir, &out_name, search_dirs) {
            if !v.iter().any(|x| x.eq_ignore_ascii_case(&b)) {
                v.push(b);
            }
        }
        // The check that no stale build copy was what the engine read.
        let foreign = foreign_build_copies(&out_dir, &out_name, dir);
        if !foreign.is_empty() {
            log.push_str("===== Pyx: copia de compilación fuera de la carpeta de trabajo =====\n");
            log.push_str(
                "El motor ha leído estas copias de compilación, que no son las que Pyx acaba de \
                 escribir: el PDF puede mostrar texto antiguo. Bórralas:\n",
            );
            for f in &foreign {
                log.push_str(&format!("  {f}\n"));
            }
        }
        Some(v)
    } else {
        Some(Vec::new())
    };
    let (outcome, reason) = outcome_of(pdf_fresh, stopped.as_deref(), &stop_why, &last_pass, &log, engine);
    if outcome != "pdf" && !log.contains(&reason) {
        log.push_str(&format!("===== Pyx: sin PDF nuevo =====\n{reason}\n"));
    }

    // Get the NEXT compile's preamble out of the way, while the user reads
    // this PDF — only from a compile that ended clean (an engine paused on top
    // of a document with errors would have to be repeated cold anyway), and
    // after everything above has read this run's .log and .fls: the new engine
    // starts by truncating them.
    let prewarm = (opts.prewarm != Prewarm::No && stopped.is_none() && clean && pdf_fresh).then(|| PrewarmJob {
        seq,
        engine_cmd: engine_cmd.clone(),
        dir: dir.to_path_buf(),
        out_dir: out_dir.clone(),
        job: out_name.clone(),
        build: src.to_path_buf(),
        search_dirs: search_dirs.to_vec(),
    });
    let prewarm = match (opts.prewarm, prewarm) {
        (Prewarm::Now, Some(job)) => {
            spawn_warm(&job.engine_cmd, &job.dir, &job.out_dir, &job.job, &job.build, &job.search_dirs);
            None
        }
        (_, job) => job,
    };
    timings.finish_ms = t_fin.elapsed().as_millis() as u64;
    Ok((
        CompileResult {
            ok: clean && pdf_fresh && stopped.is_none(),
            pdf_path: pdf_fresh.then(|| pdf.to_string_lossy().to_string()),
            log,
            engine: engine.to_string(),
            stopped,
            inputs,
            started_ms,
            gen: 0,
            outcome,
            reason,
            pdf: info,
            timings,
        },
        prewarm,
    ))
}

#[cfg(test)]
mod tests;
