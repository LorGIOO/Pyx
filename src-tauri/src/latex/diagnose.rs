//! What went wrong: the first TeX error, missing fonts, no PDF, the outcome line.

use super::*;

/// The first error TeX reported in `log`, with its line: "Undefined control
/// sequence (línea 42)".
pub(crate) fn first_tex_error(log: &str) -> Option<String> {
    let mut lines = log.lines();
    while let Some(l) = lines.next() {
        // pdfTeX / LuaTeX / XeTeX's own fatal errors have no space after the
        // «!»: «!pdfTeX error: pdflatex (file ec-qtmr): Font … not found».
        let msg = if let Some(m) = l.strip_prefix("! ") {
            m
        } else if let Some(m) = ["!pdfTeX error:", "!LuaTeX error:", "!XeTeX error:"].iter().find_map(|p| l.strip_prefix(p)) {
            m
        } else if let Some(i) = l.find("xdvipdfmx:fatal:") {
            &l[i + "xdvipdfmx:fatal:".len()..]
        } else {
            continue;
        };
        let msg = msg.trim().trim_end_matches('.').to_string();
        if msg.is_empty() || msg.starts_with("==> Fatal error") {
            continue;
        }
        let at = lines
            .by_ref()
            .take(12)
            .find_map(|c| c.strip_prefix("l.").and_then(|r| r.split_whitespace().next().map(str::to_string)))
            .filter(|n| n.chars().all(|c| c.is_ascii_digit()) && !n.is_empty());
        return Some(match at {
            Some(n) => format!("{msg} (línea {n})"),
            None => msg,
        });
    }
    // Nothing in TeX's own format: the last thing the engine said before it
    // gave up, so the reason is never just «it stopped».
    let all: Vec<&str> = log.lines().collect();
    let stop = all.iter().rposition(|l| l.contains("Fatal error occurred") || l.contains("Emergency stop") || l.contains("No pages of output"))?;
    let said: Vec<&str> = all[..stop]
        .iter()
        .rev()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty() && !l.starts_with('(') && !l.starts_with('<') && !l.starts_with('[') && !l.starts_with(')'))
        .take(2)
        .collect();
    (!said.is_empty()).then(|| said.into_iter().rev().collect::<Vec<_>>().join(" · "))
}

/// The engine could not find a font that the document's packages ask for:
/// with MiKTeX that is usually a package installed while its font map was
/// not refreshed (pdfTeX reads fonts through the maps).
pub(crate) fn font_problem(log: &str) -> bool {
    let l = log.to_ascii_lowercase();
    (l.contains("!pdftex error") && (l.contains("font") || l.contains(".pfb") || l.contains(".map")))
        || l.contains("mktexpk: don't know how to create")
        || (l.contains("font ") && l.contains("not loadable: metric data not found"))
}

/// MiKTeX installs a missing package the moment a document asks for it, but
/// in nonstop mode (Pyx's) only when told so: otherwise the run just stops at
/// «File `marvosym.sty' not found». TeX Live and Tectonic ignore nothing here:
/// the flag is only added next to a MiKTeX engine.
pub(crate) fn miktex_installer_arg(engine_cmd: &str) -> Option<&'static str> {
    let dir = Path::new(engine_cmd).parent()?;
    dir.join(if cfg!(windows) { "initexmf.exe" } else { "initexmf" }).is_file().then_some("--enable-installer")
}

/// MiKTeX's own tool to rebuild its file database and font maps, next to the
/// engine (None for TeX Live and Tectonic, which need nothing of the sort).
pub(crate) fn miktex_initexmf(engine: &str) -> Option<PathBuf> {
    let exe = resolve_engine(engine)?;
    let dir = Path::new(&exe).parent()?;
    let p = dir.join(if cfg!(windows) { "initexmf.exe" } else { "initexmf" });
    p.is_file().then_some(p)
}

/// Why a run that ended on its own left no PDF, from what its last pass said.
pub(crate) fn no_pdf_reason(pass_out: &str, engine: &str) -> String {
    let err = first_tex_error(pass_out);
    let with_err = |head: &str| match err.as_ref() {
        Some(e) => format!("{head} Primer error: {e}."),
        None => head.to_string(),
    };
    if pass_out.contains("el PDF no se completó") {
        return with_err("El motor se detuvo mientras escribía el PDF (suele ser una imagen que falta).");
    }
    if pass_out.contains("No pages of output") {
        return with_err("LaTeX terminó sin producir ninguna página: el cuerpo del documento está vacío o nada de él llegó a componerse.");
    }
    if let Some(l) = pass_out.lines().find(|l| l.contains("I can't write on file")) {
        return format!("LaTeX no pudo escribir en la carpeta de trabajo: {}", l.trim().trim_start_matches("! "));
    }
    if pass_out.contains("Emergency stop") || pass_out.contains("Fatal error occurred") {
        return with_err("LaTeX se detuvo por un error del que no pudo recuperarse.");
    }
    with_err(&format!("El motor ({engine}) terminó sin escribir un PDF."))
}

/// (outcome, reason) of a compile: a PDF, or why not.
pub(crate) fn outcome_of(
    pdf_fresh: bool,
    stopped: Option<&str>,
    stop_why: &str,
    last_pass: &str,
    log: &str,
    engine: &str,
) -> (String, String) {
    if stopped.is_some() {
        let why = stop_why.split("\n\n").next().unwrap_or(stop_why).trim();
        return ("detenido".into(), if why.is_empty() { "La compilación se detuvo.".into() } else { why.to_string() });
    }
    if pdf_fresh {
        return ("pdf".into(), String::new());
    }
    // The note about a PDF cut short is written to the whole log, after the
    // pass; everything else is in what the last pass printed.
    let said = if log.contains("el PDF no se completó") { log } else { last_pass };
    ("sin-pdf".into(), no_pdf_reason(said, engine))
}

/// `.bib` (and project-local `.bst`) files of a document that has a
/// bibliography. TeX never opens them — BibTeX and Biber do — so the recorder
/// list does not name them, and an edit to nothing but the `.bib` then looked
/// like "nothing the PDF depends on changed": the background compile skipped
/// the engine and the new reference never appeared.
pub(crate) fn bibliography_inputs(dir: &Path, out_dir: &Path, job: &str, search_dirs: &[String]) -> Vec<String> {
    let uses_bib = out_dir.join(format!("{job}.bcf")).exists() || bibtex_inputs(out_dir, job).is_some();
    if !uses_bib {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut dirs: Vec<PathBuf> = vec![dir.to_path_buf()];
    dirs.extend(search_dirs.iter().filter(|d| !d.is_empty()).map(PathBuf::from));
    for d in dirs {
        for e in std::fs::read_dir(&d).into_iter().flatten().flatten() {
            let p = e.path();
            let is = |x: &str| p.extension().map(|e| e.eq_ignore_ascii_case(x)).unwrap_or(false);
            if is("bib") || is("bst") {
                out.push(p.to_string_lossy().to_string());
            }
        }
    }
    out
}
