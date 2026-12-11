//! Build copies in the project folder: never what gets compiled.

use super::*;

// ---------------------------------------------------------------------------
// Build copies in the project folder: never what gets compiled
// ---------------------------------------------------------------------------

/// Delete every file of the PROJECT that would be read instead of a build copy
/// of the working directory.
///
/// A parent pulls its processed chapters in by their path inside the working
/// directory (`\input{cap/uno.build.tex}`), which the engine resolves through
/// TEXINPUTS — and the project folder is searched first there, on purpose, so
/// the author's own files always win. Versions of Pyx from before the working
/// directory existed wrote those very copies INTO the project. One left
/// behind is found first, and the engine typesets its old text on every
/// compile, whatever is typed: "nothing I change reaches the PDF".
///
/// Only names that exist as a build copy in the working directory right now
/// are touched, and such a name (`*.build.tex`) is one Pyx generates.
/// Returns (removed, could not be removed).
pub(crate) fn remove_shadowing_copies(dir: &Path, out_dir: &Path) -> (Vec<String>, Vec<String>) {
    let (mut removed, mut stuck) = (Vec::new(), Vec::new());
    let canon = |p: &Path| std::fs::canonicalize(p).ok();
    // A project that IS its working directory (a bare engine run on a folder):
    // the "shadow" would be the build copy itself.
    if canon(dir).is_some() && canon(dir) == canon(out_dir) {
        return (removed, stuck);
    }
    for (rel, abs) in crate::workspace::walk(out_dir) {
        if !rel.to_ascii_lowercase().ends_with(".build.tex") || rel.starts_with("_pyx") {
            continue;
        }
        let shadow = dir.join(&rel);
        if !shadow.is_file() || canon(&shadow) == canon(&abs) {
            continue;
        }
        match std::fs::remove_file(&shadow) {
            Ok(()) => removed.push(shadow.to_string_lossy().to_string()),
            Err(_) => stuck.push(shadow.to_string_lossy().to_string()),
        }
    }
    (removed, stuck)
}

/// Build copies the engine read from OUTSIDE the working directory, from its
/// recorder list: the check that the rule above held, whatever the search
/// path was (a `TEXINPUTS` of the user's own comes even before the project).
pub(crate) fn foreign_build_copies(out_dir: &Path, job: &str, run_dir: &Path) -> Vec<String> {
    let Ok(fls) = std::fs::read_to_string(out_dir.join(format!("{job}.fls"))) else {
        return Vec::new();
    };
    let out_norm = out_dir.to_string_lossy().replace('/', "\\").to_lowercase();
    let mut pwd = run_dir.to_path_buf();
    let mut out: Vec<String> = Vec::new();
    for l in fls.lines() {
        if let Some(d) = l.strip_prefix("PWD ") {
            pwd = PathBuf::from(d.trim());
        } else if let Some(f) = l.strip_prefix("INPUT ") {
            let f = f.trim().trim_matches('"');
            if !f.to_ascii_lowercase().ends_with(".build.tex") {
                continue;
            }
            let p = Path::new(f);
            let abs = if p.is_absolute() { p.to_path_buf() } else { pwd.join(p) };
            let s = abs.to_string_lossy().to_string();
            if !s.replace('/', "\\").to_lowercase().starts_with(&out_norm) && !out.contains(&s) {
                out.push(s);
            }
        }
    }
    out
}
