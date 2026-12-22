//! What a run reads and leaves behind: the lists that ask for another pass,
//! the leftovers of a pass that died, and the project files the PDF depends on.

use std::path::{Path, PathBuf};

/// Extensions of files a pass writes that the NEXT pass does not read back —
/// outputs, logs, and inputs of external tools (makeindex, bibtex, biber) that
/// another LaTeX pass cannot bring up to date. A change in any of these is
/// never a reason for one more pass. `.aux` and `.out` are left out too: a
/// label or bookmark that moved already makes LaTeX print "Rerun…".
pub(crate) const NOT_READ_BACK: &[&str] = &[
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
pub(crate) fn listings_stamp(out_dir: &Path, job: &str) -> Vec<(String, Vec<u8>)> {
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
pub(crate) fn pdf_complete(p: &Path) -> bool {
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
pub(crate) fn missing_images(log: &str) -> Vec<String> {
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
pub(crate) fn clean_intermediates(out_dir: &Path, job: &str) {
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
pub(crate) fn interrupted_before(out_dir: &Path, job: &str) -> bool {
    out_dir.join(format!("{job}.synctex(busy)")).exists()
}

/// Is the first error of this run one TeX met while reading the job's own
/// `.aux`? Then the error is in what an earlier run wrote, not in the document,
/// and the same compile from a clean state is the cure.
pub(crate) fn aux_poisoned(log: &str, job: &str) -> bool {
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
pub(crate) fn installed_file(k: &str) -> bool {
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
pub(crate) fn recorded_inputs(out_dir: &Path, job: &str, run_dir: &Path, log: &str) -> Vec<String> {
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
