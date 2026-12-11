//! Tectonic, and the project folders mirrored into the working directory.

use super::*;

// ---------------------------------------------------------------------------
// Tectonic: a whole TeX system in one program
// ---------------------------------------------------------------------------
//
// Tectonic (github.com/tectonic-typesetting/tectonic) is XeTeX plus the TeX
// Live packages, packaged as ONE executable that downloads the packages a
// document needs the first time it needs them, and runs TeX, BibTeX and the
// reruns by itself. For Pyx it means a machine with no MiKTeX or TeX Live —
// a laptop where nobody may install a 4 GB distribution — can still compile.
//
// It takes no -jobname and no TEXINPUTS: the output is named after the input
// (`main.build.pdf`), so it is renamed to the job's name afterwards, and the
// folders a normal run finds through TEXINPUTS are handed over as
// `-Z search-path=…`. It writes no recorder list either, so the compile says
// it does not know what was read (`inputs: None`) and the app never skips a
// compile on its account.

/// The arguments of a Tectonic run (kept apart so they can be checked).
pub(crate) fn tectonic_args(src: &Path, dir: &Path, out_dir: &Path, search_dirs: &[String]) -> Vec<String> {
    let mut a: Vec<String> = vec![
        "--outdir".into(),
        out_dir.to_string_lossy().to_string(),
        "--synctex".into(),
        "--keep-logs".into(),
        "--keep-intermediates".into(),
        "--chatter".into(),
        "minimal".into(),
    ];
    // Same precedence as TEXINPUTS in a normal run: the project, the working
    // directory (the .build.tex copies), then the chapters' folders.
    let mut dirs: Vec<String> = vec![dir.to_string_lossy().to_string(), out_dir.to_string_lossy().to_string()];
    dirs.extend(search_dirs.iter().filter(|d| !d.is_empty()).cloned());
    for d in dirs {
        a.push("-Z".into());
        a.push(format!("search-path={d}"));
    }
    a.push(src.to_string_lossy().to_string());
    a
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn compile_tectonic(
    exe: &str,
    src: &Path,
    dir: &Path,
    out_dir: &Path,
    job: &str,
    search_dirs: &[String],
    clean_first: bool,
    mut park: ParkedPdf,
    mut log: String,
    mut timings: Timings,
    t_prep: std::time::Instant,
) -> Result<CompileResult, String> {
    drop_warm();
    if clean_first || interrupted_before(out_dir, job) {
        clean_intermediates(out_dir, job);
    }
    let stem = src.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| job.to_string());
    let pdf = out_dir.join(format!("{job}.pdf"));
    let started_ms = now_ms();
    timings.prep_ms = t_prep.elapsed().as_millis() as u64;

    let mut cmd = Command::new(exe);
    cmd.current_dir(dir).args(tectonic_args(src, dir, out_dir, search_dirs));
    crate::quiet(&mut cmd);
    // The first compile may download packages for a while, quietly.
    let limits = Limits { loop_repeats: 400, stall_secs: 600, pass_secs: 20 * 60 };
    let t_pass = std::time::Instant::now();
    let run = run_watched(cmd, limits).map_err(|e| {
        forget_engine("tectonic");
        crate::spawn_error("tectonic", Some(dir), &e)
    })?;
    timings.passes_ms.push(t_pass.elapsed().as_millis() as u64);
    let t_fin = std::time::Instant::now();

    // Its outputs carry the INPUT's name: give them the job's.
    if stem != job {
        for ext in ["pdf", "synctex.gz", "log", "aux", "toc", "out"] {
            let from = out_dir.join(format!("{stem}.{ext}"));
            if from.exists() {
                let _ = std::fs::rename(&from, out_dir.join(format!("{job}.{ext}")));
            }
        }
    }
    log.push_str("===== Pasada 1 (tectonic) =====\n");
    // The TeX log is what the Problems view reads; Tectonic's own notes go
    // after it.
    let mut pass_out = String::new();
    if let Ok(tex_log) = std::fs::read_to_string(out_dir.join(format!("{job}.log"))) {
        pass_out.push_str(&tex_log);
        pass_out.push('\n');
    }
    pass_out.push_str(&run.stdout);
    pass_out.push_str(&run.stderr);
    pass_out.push('\n');
    log.push_str(&pass_out);
    let mut stopped = None;
    let mut stop_why = String::new();
    if let Some((code, why)) = run.stopped {
        clean_intermediates(out_dir, job);
        log.push_str("===== Pyx: compilación detenida =====\n");
        log.push_str(&why);
        log.push('\n');
        stop_why = why;
        stopped = Some(code);
    }
    let (pdf_fresh, info) = settle_pdf(&mut park, out_dir, job, "tectonic", &mut log);
    let (outcome, reason) = outcome_of(pdf_fresh, stopped.as_deref(), &stop_why, &pass_out, &log, "tectonic");
    timings.finish_ms = t_fin.elapsed().as_millis() as u64;
    Ok(CompileResult {
        ok: run.success && stopped.is_none() && pdf_fresh,
        pdf_path: pdf_fresh.then(|| pdf.to_string_lossy().to_string()),
        log,
        engine: "tectonic".into(),
        stopped,
        inputs: None,
        started_ms,
        gen: 0,
        outcome,
        reason,
        pdf: info,
        timings,
    })
}

pub(crate) fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Recreate the document's subdirectory layout inside the build folder.
///
/// `\include{cap/uno}` makes TeX write `cap/uno.aux` *relative to the output
/// directory*. MiKTeX creates the missing folder; TeX Live does not — it stops
/// with "I can't write on file `cap/uno.aux'", which would make every
/// chaptered document fail to build on Linux and macOS while working fine on
/// the Windows machine it was written on. Creating the folders up front costs
/// nothing and removes the difference.
pub(crate) fn mirror_subdirs(src: &Path, dst: &Path, depth: u32) {
    if depth == 0 {
        return;
    }
    let rd = match std::fs::read_dir(src) {
        Ok(r) => r,
        Err(_) => return,
    };
    for entry in rd.flatten() {
        if !entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            continue;
        }
        let name = entry.file_name();
        // Skip dot-folders (including the build folder itself) and the places
        // where generated images and dependencies live.
        let n = name.to_string_lossy();
        if n.starts_with('.') || n == "node_modules" || n == "xref" {
            continue;
        }
        let target = dst.join(&name);
        if std::fs::create_dir_all(&target).is_ok() {
            mirror_subdirs(&entry.path(), &target, depth - 1);
        }
    }
}

/// When each project's layout was last mirrored (by "project\nworking dir").
pub(crate) static MIRRORED: std::sync::Mutex<Option<std::collections::HashMap<String, std::time::Instant>>> =
    std::sync::Mutex::new(None);

/// `mirror_subdirs`, without walking three levels of the project on EVERY
/// compile — which is what it cost, including the compiles a typing pause
/// fires, and on a project with a few thousand folders that walk was longer
/// than the engine's own pass.
///
/// The folders of the files the document actually pulls in (`search_dirs`)
/// are created every time: they are few and they are the ones `\include`
/// needs. The rest of the layout (a folder a package writes into) is walked
/// once a minute at most, and always for a compile from scratch.
pub(crate) fn mirror_project_dirs(dir: &Path, out_dir: &Path, search_dirs: &[String], force: bool) {
    for d in search_dirs.iter().filter(|d| !d.is_empty()) {
        if let Ok(rel) = Path::new(d).strip_prefix(dir) {
            if !rel.as_os_str().is_empty() {
                let _ = std::fs::create_dir_all(out_dir.join(rel));
            }
        }
    }
    let key = format!("{}\n{}", dir.display(), out_dir.display());
    let recent = MIRRORED
        .lock()
        .ok()
        .and_then(|g| g.as_ref().and_then(|m| m.get(&key).copied()))
        .map(|t| t.elapsed() < std::time::Duration::from_secs(60))
        .unwrap_or(false);
    if recent && !force {
        return;
    }
    mirror_subdirs(dir, out_dir, 3);
    if let Ok(mut g) = MIRRORED.lock() {
        g.get_or_insert_with(Default::default).insert(key, std::time::Instant::now());
    }
}
