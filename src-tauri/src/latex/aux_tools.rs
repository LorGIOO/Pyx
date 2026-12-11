//! Bibliographies and indexes: BibTeX, Biber and makeindex, latexmk's rules.

use super::*;

// ---------------------------------------------------------------------------
// Bibliographies and indexes: the latexmk rules
// ---------------------------------------------------------------------------
//
// A `\cite` stays "[?]" until BibTeX or Biber has turned the references into a
// `.bbl`, and an index stays empty until makeindex has sorted the `.idx` into
// an `.ind` — no number of LaTeX passes changes that. latexmk's answer, which
// this follows: after a pass, run the tool whose INPUT changed since the last
// time it ran (and only then), and give LaTeX one more pass if its output
// changed. A fingerprint of each tool's inputs is kept in the working
// directory, so an edit to the prose costs nothing here.

/// Separator of a kpathsea search path on this platform.
pub(crate) const PATH_SEP: char = if cfg!(windows) { ';' } else { ':' };

/// `BIBINPUTS` / `BSTINPUTS`: the project and the folders of its files, then
/// the distribution's defaults (the trailing separator).
pub(crate) fn tool_path(dir: &Path, search_dirs: &[String]) -> String {
    let mut v = String::new();
    v.push_str(&dir.to_string_lossy());
    v.push(PATH_SEP);
    for d in search_dirs.iter().filter(|d| !d.is_empty()) {
        v.push_str(d);
        v.push(PATH_SEP);
    }
    v
}

/// The lines of the job's `.aux` (and of the `.aux` files it pulls in, one per
/// `\include`d chapter) that BibTeX reads.
pub(crate) fn bibtex_inputs(out_dir: &Path, job: &str) -> Option<String> {
    fn walk(path: &Path, out_dir: &Path, acc: &mut String, depth: u32) {
        let Ok(text) = std::fs::read_to_string(path) else { return };
        for l in text.lines() {
            if l.starts_with("\\citation{") || l.starts_with("\\bibdata{") || l.starts_with("\\bibstyle{") {
                acc.push_str(l);
                acc.push('\n');
            } else if let Some(rest) = l.strip_prefix("\\@input{") {
                if depth < 4 {
                    if let Some(name) = rest.strip_suffix('}') {
                        walk(&out_dir.join(name), out_dir, acc, depth + 1);
                    }
                }
            }
        }
    }
    let mut acc = String::new();
    walk(&out_dir.join(format!("{job}.aux")), out_dir, &mut acc, 0);
    acc.contains("\\bibdata{").then_some(acc)
}

/// Stamp of every `.bib` the project could be reading.
pub(crate) fn bib_stamps(dir: &Path, search_dirs: &[String]) -> String {
    let mut v: Vec<String> = Vec::new();
    let mut dirs: Vec<PathBuf> = vec![dir.to_path_buf()];
    dirs.extend(search_dirs.iter().map(PathBuf::from));
    for d in dirs {
        for e in std::fs::read_dir(&d).into_iter().flatten().flatten() {
            let p = e.path();
            if p.extension().map(|x| x.eq_ignore_ascii_case("bib")).unwrap_or(false) {
                if let Some((t, n)) = file_stamp(&p) {
                    let t = t.duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
                    v.push(format!("{}:{t}:{n}", p.display()));
                }
            }
        }
    }
    v.sort();
    v.join("\n")
}

pub(crate) fn fingerprint(s: &str) -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    s.hash(&mut h);
    format!("{:016x}", h.finish())
}

/// Run one auxiliary tool; its output goes to the log. None when it is not
/// installed.
pub(crate) fn run_tool(name: &str, args: &[String], cwd: &Path, envs: &[(&str, String)], log: &mut String) -> Option<bool> {
    let exe = resolve_engine(name)?;
    let mut c = Command::new(exe);
    c.current_dir(cwd).args(args);
    for (k, v) in envs {
        c.env(k, v);
    }
    lock_down(&mut c, cwd, false);
    crate::quiet(&mut c);
    log.push_str(&format!("===== Pyx: {name} =====\n"));
    match run_watched(c, Limits { loop_repeats: u32::MAX, stall_secs: 120, pass_secs: 5 * 60 }) {
        Ok(r) => {
            log.push_str(&r.stdout);
            log.push_str(&r.stderr);
            log.push('\n');
            Some(r.success)
        }
        Err(e) => {
            log.push_str(&format!("No se pudo ejecutar {name}: {e}\n"));
            Some(false)
        }
    }
}

/// After a pass: run BibTeX / Biber / makeindex / the glossaries when their input changed.
/// True when one of them produced output that the next pass must read.
pub(crate) fn run_aux_tools(dir: &Path, out_dir: &Path, job: &str, search_dirs: &[String], log: &mut String) -> bool {
    let stamp_file = out_dir.join(format!("{job}.pyxtools"));
    let old = std::fs::read_to_string(&stamp_file).unwrap_or_default();
    let old_of = |k: &str| {
        old.lines()
            .find_map(|l| l.strip_prefix(&format!("{k}=")).map(str::to_string))
            .unwrap_or_default()
    };
    let mut new_lines: Vec<String> = Vec::new();
    let mut rerun = false;
    let out_of = |ext: &str| file_stamp(&out_dir.join(format!("{job}.{ext}")));

    // Biber (biblatex): the .bcf is its whole input, plus the .bib files.
    let bcf = out_dir.join(format!("{job}.bcf"));
    if let Ok(text) = std::fs::read_to_string(&bcf) {
        let fp = fingerprint(&format!("{text}\n{}", bib_stamps(dir, search_dirs)));
        if fp != old_of("biber") || out_of("bbl").is_none() {
            let before = out_of("bbl");
            let args = vec![format!("--output-directory={}", out_dir.display()), job.to_string()];
            match run_tool("biber", &args, dir, &[], log) {
                None => log.push_str(
                    "===== Pyx: biber =====\nEl documento usa biblatex con Biber, pero «biber» no está \
                     instalado: las citas saldrán sin resolver. Instálalo desde MiKTeX o TeX Live.\n",
                ),
                Some(_) => rerun |= out_of("bbl") != before,
            }
        }
        new_lines.push(format!("biber={fp}"));
    } else if let Some(cites) = bibtex_inputs(out_dir, job) {
        // BibTeX: the \citation / \bibdata / \bibstyle lines, plus the .bib files.
        let fp = fingerprint(&format!("{cites}\n{}", bib_stamps(dir, search_dirs)));
        if fp != old_of("bibtex") || out_of("bbl").is_none() {
            let before = out_of("bbl");
            let paths = tool_path(dir, search_dirs);
            let envs = [("BIBINPUTS", paths.clone()), ("BSTINPUTS", paths)];
            if run_tool("bibtex", &[job.to_string()], out_dir, &envs, log).is_some() {
                rerun |= out_of("bbl") != before;
            }
        }
        new_lines.push(format!("bibtex={fp}"));
    }

    // makeindex: the .idx LaTeX wrote this pass.
    let idx = out_dir.join(format!("{job}.idx"));
    if let Ok(text) = std::fs::read_to_string(&idx) {
        let fp = fingerprint(&text);
        if fp != old_of("makeindex") || out_of("ind").is_none() {
            let before = out_of("ind");
            if run_tool("makeindex", &[format!("{job}.idx")], out_dir, &[], log).is_some() {
                rerun |= out_of("ind") != before;
            }
        }
        new_lines.push(format!("makeindex={fp}"));
    }

    // glossaries: each list LaTeX wrote (.glo main, .acn acronyms, .slo
    // symbols…) is sorted with makeindex and the style the package wrote
    // (<job>.ist) — what makeglossaries does, without needing Perl. A
    // document set up for xindy (no .ist) goes to makeglossaries itself.
    let ist = out_dir.join(format!("{job}.ist"));
    for (input, output, logx) in [("glo", "gls", "glg"), ("acn", "acr", "alg"), ("slo", "sls", "slg"), ("nlo", "nls", "nlg")] {
        let path = out_dir.join(format!("{job}.{input}"));
        let Ok(text) = std::fs::read_to_string(&path) else { continue };
        let key = format!("glossary-{input}");
        let fp = fingerprint(&text);
        if fp != old_of(&key) || out_of(output).is_none() {
            let before = out_of(output);
            let ran = if ist.exists() {
                let args = vec![
                    "-s".to_string(), format!("{job}.ist"),
                    "-t".to_string(), format!("{job}.{logx}"),
                    "-o".to_string(), format!("{job}.{output}"),
                    format!("{job}.{input}"),
                ];
                run_tool("makeindex", &args, out_dir, &[], log)
            } else {
                run_tool("makeglossaries", &[job.to_string()], out_dir, &[], log)
            };
            if ran.is_some() {
                rerun |= out_of(output) != before;
            }
        }
        new_lines.push(format!("{key}={fp}"));
    }

    if !new_lines.is_empty() || !old.is_empty() {
        let _ = std::fs::write(&stamp_file, new_lines.join("\n"));
    }
    rerun
}
