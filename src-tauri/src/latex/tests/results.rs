//! Every compile ends in a new PDF or in a reason.

use super::*;

fn simple_doc(body: &str) -> String {
    format!("\\documentclass{{article}}\n\\begin{{document}}\n{body}\n\\end{{document}}\n")
}

/// Build copies left in the PROJECT by an old version of Pyx used to be
/// what the engine read: the root's by the paused engine, a chapter's by
/// every pass. They are deleted, the log says so, and the text typeset is
/// the working directory's.
#[test]
fn a_stale_build_copy_in_the_project_is_never_compiled() {
    let _turn = engine_turn();
    let Some(engine) = some_engine() else { return };
    let (base, proj, work) = scratch("stale");
    fs::create_dir_all(proj.join("cap")).unwrap();
    fs::create_dir_all(work.join("cap")).unwrap();
    fs::write(proj.join("main.build.tex"), simple_doc("\\typeout{RAIZ=VIEJA}x")).unwrap();
    fs::write(proj.join("cap/uno.build.tex"), "\\typeout{CAP=VIEJO}viejo\n").unwrap();
    // The author's own files are not touched, whatever they are called.
    fs::write(proj.join("cap/uno.tex"), "fuente del capitulo\n").unwrap();
    fs::write(proj.join("otro.build.tex"), "no es una copia de este proyecto\n").unwrap();
    let main = work.join("main.build.tex");
    fs::write(work.join("cap/uno.build.tex"), "\\typeout{CAP=NUEVO}nuevo\n").unwrap();
    let run = |n: u32| {
        fs::write(&main, simple_doc(&format!("\\typeout{{RAIZ={n}}}\\input{{cap/uno.build.tex}}"))).unwrap();
        compile(main.to_str().unwrap(), proj.to_str().unwrap(), engine, 1, Some("main".into()), &[], false, true)
            .expect("la compilacion deberia ejecutarse")
    };
    let first = run(1);
    assert!(first.log.contains("copias de compilación antiguas"), "{}", first.log);
    assert!(first.log.contains("CAP=NUEVO") && !first.log.contains("CAP=VIEJO"), "{}", first.log);
    assert!(!proj.join("main.build.tex").exists() && !proj.join("cap/uno.build.tex").exists());
    assert!(proj.join("cap/uno.tex").exists() && proj.join("otro.build.tex").exists());
    // The second one is run by the paused engine: still the new text.
    let second = run(2);
    assert!(second.log.contains("preámbulo ya cargado"), "{}", second.log);
    assert!(second.log.contains("RAIZ=2") && !second.log.contains("RAIZ=VIEJA"), "{}", second.log);
    assert_eq!(second.outcome, "pdf");
    assert!(second.reason.is_empty());
    drop_warm();
    let _ = fs::remove_dir_all(&base);
}

/// A PDF another program holds open cannot be rewritten by any engine.
/// That is said before compiling, the PDF is left as it was, and the next
/// compile works once the file is released.
#[cfg(windows)]
#[test]
fn a_locked_pdf_is_reported_and_left_alone() {
    use std::os::windows::fs::OpenOptionsExt;
    let _turn = engine_turn();
    let Some(engine) = some_engine() else { return };
    let (base, proj, work) = scratch("locked");
    let main = work.join("main.build.tex");
    let run = |text: &str| {
        fs::write(&main, simple_doc(text)).unwrap();
        compile(main.to_str().unwrap(), proj.to_str().unwrap(), engine, 1, Some("main".into()), &[], false, false)
            .expect("la compilacion deberia ejecutarse")
    };
    let first = run("Uno");
    assert_eq!(first.outcome, "pdf", "{}", first.log);
    let before = fs::read(work.join("main.pdf")).unwrap();
    // The way Acrobat opens what it shows: nobody else may write or move it.
    let held = fs::OpenOptions::new().read(true).share_mode(1).open(work.join("main.pdf")).unwrap();
    let blocked = run("Dos");
    assert_eq!(blocked.outcome, "sin-pdf");
    assert!(blocked.pdf_path.is_none() && !blocked.ok);
    assert!(blocked.reason.contains("otro programa"), "{}", blocked.reason);
    assert!(blocked.log.contains(&blocked.reason));
    assert_eq!(fs::read(work.join("main.pdf")).unwrap(), before, "el PDF bloqueado no se toca");
    drop(held);
    let after = run("Tres");
    assert_eq!(after.outcome, "pdf", "{}", after.log);
    assert_ne!(fs::read(work.join("main.pdf")).unwrap(), before);
    let _ = fs::remove_dir_all(&base);
}

/// The engine ran and wrote nothing: the result says why, and the PDF of
/// the last good compile is still there.
#[test]
fn a_compile_without_a_pdf_says_why_and_keeps_the_last_one() {
    let _turn = engine_turn();
    let Some(engine) = some_engine() else { return };
    let (base, proj, work) = scratch("nopdf");
    let main = work.join("main.build.tex");
    let run = |text: String| {
        fs::write(&main, text).unwrap();
        compile(main.to_str().unwrap(), proj.to_str().unwrap(), engine, 1, Some("main".into()), &[], false, false)
            .expect("la compilacion deberia ejecutarse")
    };
    let good = run(simple_doc("Bien"));
    assert_eq!(good.outcome, "pdf");
    let kept = fs::read(work.join("main.pdf")).unwrap();
    // No page at all.
    let empty = run(simple_doc(""));
    assert_eq!(empty.outcome, "sin-pdf", "{}", empty.log);
    assert!(empty.pdf_path.is_none() && empty.pdf.is_none());
    assert!(empty.reason.contains("ninguna página"), "{}", empty.reason);
    assert_eq!(fs::read(work.join("main.pdf")).unwrap(), kept, "se conserva el último PDF bueno");
    // A fatal error before any page.
    let fatal = run("\\documentclass{article}\n\\begin{document}\n\\nosuchmacro\n\\end{nada}\n\\csname @@end\\endcsname\n".into());
    assert_eq!(fatal.outcome, "sin-pdf", "{}", fatal.log);
    assert!(fatal.reason.contains("Undefined control sequence"), "{}", fatal.reason);
    assert!(fatal.reason.contains("línea 3"), "{}", fatal.reason);
    assert_eq!(fs::read(work.join("main.pdf")).unwrap(), kept);
    let _ = fs::remove_dir_all(&base);
}

/// The viewers read a copy that no later compile writes; old copies go.
#[test]
fn the_viewers_get_a_copy_nobody_writes() {
    let _turn = engine_turn();
    let Some(engine) = some_engine() else { return };
    let (base, proj, work) = scratch("copy");
    let main = work.join("main.build.tex");
    let mut paths = Vec::new();
    for n in 1..=4 {
        fs::write(&main, simple_doc(&format!("Version {n}"))).unwrap();
        let res = compile(main.to_str().unwrap(), proj.to_str().unwrap(), engine, 1, Some("main".into()), &[], false, false)
            .expect("la compilacion deberia ejecutarse");
        let job = res.pdf_path.clone().expect("PDF");
        let info = res.pdf.expect("copia para el visor");
        assert_ne!(info.path, job);
        assert_eq!(fs::read(&info.path).unwrap(), fs::read(&job).unwrap());
        assert_eq!(info.size, fs::metadata(&job).unwrap().len());
        assert_eq!(pdf_source(&job), PathBuf::from(&info.path));
        assert!(res.timings.total_ms > 0 && res.timings.passes_ms.len() == 1);
        paths.push(info.path);
    }
    let copies = fs::read_dir(work.join(VIEW_DIR)).unwrap().flatten().count();
    assert_eq!(copies, 2, "solo quedan las dos últimas copias");
    assert!(!Path::new(&paths[0]).exists() && Path::new(&paths[3]).exists());
    // The copies are not part of the engine's state: a clean start keeps them.
    clean_intermediates(&work, "main");
    assert!(Path::new(&paths[3]).exists());
    let _ = fs::remove_dir_all(&base);
}

/// A request that waited behind another does not run when a newer one for
/// the same document arrived meanwhile; the newest always does.
#[test]
fn a_request_overtaken_while_waiting_does_not_run() {
    let _turn = engine_turn();
    let Some(engine) = some_engine() else { return };
    let (base, proj, work) = scratch("overtaken");
    let main = work.join("main.build.tex");
    fs::write(&main, simple_doc("Texto")).unwrap();
    let go = |gen: u64| {
        let (m, p) = (main.to_string_lossy().to_string(), proj.to_string_lossy().to_string());
        std::thread::spawn(move || {
            let opts = CompileOpts {
                jobname: Some("main".into()),
                search_dirs: Vec::new(),
                clean_first: false,
                use_warm: false,
                prewarm: Prewarm::No,
                gen,
            };
            compile_with(&m, &p, engine, 1, opts).unwrap().0
        })
    };
    let a = go(1);
    // Until A holds the lock…
    for _ in 0..200 {
        if IN_FLIGHT.load(std::sync::atomic::Ordering::SeqCst) != 0 {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    // …then B, and after it C, both waiting behind A.
    let b = go(2);
    std::thread::sleep(std::time::Duration::from_millis(60));
    let c = go(3);
    let (a, b, c) = (a.join().unwrap(), b.join().unwrap(), c.join().unwrap());
    assert_eq!((a.gen, a.outcome.as_str()), (1, "pdf"), "{}", a.log);
    assert_eq!((b.gen, b.outcome.as_str()), (2, "detenido"));
    assert_eq!(b.stopped.as_deref(), Some("sustituida"));
    assert!(!b.reason.is_empty());
    assert_eq!((c.gen, c.outcome.as_str()), (3, "pdf"), "{}", c.log);
    let _ = fs::remove_dir_all(&base);
}

/// "Detener" reaches a compile that has no engine process at that instant
/// (between passes, waiting its turn): it is marked by number, not by
/// whatever process happened to be registered.
#[test]
fn a_stop_reaches_a_compile_with_no_engine_running() {
    use std::sync::atomic::Ordering;
    let _turn = engine_turn();
    let Some(engine) = some_engine() else { return };
    let (base, proj, work) = scratch("stopmark");
    let main = work.join("main.build.tex");
    fs::write(&main, simple_doc("Texto")).unwrap();
    let before = CANCEL_UPTO.load(Ordering::SeqCst);
    // As if the stop had landed just before this request's first pass.
    CANCEL_UPTO.store(COMPILE_SEQ.load(Ordering::SeqCst) + 1, Ordering::SeqCst);
    let res = compile(main.to_str().unwrap(), proj.to_str().unwrap(), engine, 1, Some("main".into()), &[], false, false).unwrap();
    CANCEL_UPTO.store(before, Ordering::SeqCst);
    assert_eq!(res.stopped.as_deref(), Some("cancelado"));
    assert_eq!(res.outcome, "detenido");
    assert!(res.reason.contains("detenida"));
    // …and only that one: the next compiles.
    let next = compile(main.to_str().unwrap(), proj.to_str().unwrap(), engine, 1, Some("main".into()), &[], false, false).unwrap();
    assert_eq!(next.outcome, "pdf", "{}", next.log);
    let _ = fs::remove_dir_all(&base);
}

/// A build copy the PREAMBLE reads (a preamble kept in its own processed
/// file) retires the paused engine when it changes.
#[test]
fn a_build_copy_read_by_the_preamble_retires_the_paused_engine() {
    let _turn = engine_turn();
    let Some(engine) = some_engine() else { return };
    let (base, proj, work) = scratch("predep");
    let main = work.join("main.build.tex");
    let pre = work.join("pre.build.tex");
    fs::write(&pre, "\\newcommand\\marca{A}\n").unwrap();
    let run = |body: &str| {
        fs::write(&main, format!("\\documentclass{{article}}\n\\input{{pre.build.tex}}\n\\begin{{document}}\n{body}\\typeout{{MARCA=\\marca}}\n\\end{{document}}\n")).unwrap();
        compile(main.to_str().unwrap(), proj.to_str().unwrap(), engine, 1, Some("main".into()), &[], false, true)
            .expect("la compilacion deberia ejecutarse")
    };
    run("uno");
    let warm = run("dos");
    assert!(warm.log.contains("preámbulo ya cargado"), "{}", warm.log);
    std::thread::sleep(std::time::Duration::from_millis(1200));
    fs::write(&pre, "\\newcommand\\marca{BB}\n").unwrap();
    let after = run("tres");
    assert!(!after.log.contains("preámbulo ya cargado"), "el preámbulo cambió: {}", after.log);
    assert!(after.log.contains("MARCA=BB"), "{}", after.log);
    drop_warm();
    let _ = fs::remove_dir_all(&base);
}

/// A preamble that opens a list for writing (`\makeindex`) empties it when
/// the paused engine starts. That must not read as "the list changed": an
/// unchanged document still compiles in one pass.
#[test]
fn a_paused_engine_does_not_cost_an_index_a_second_pass() {
    let _turn = engine_turn();
    let Some(engine) = some_engine() else { return };
    if resolve_engine("makeindex").is_none() {
        return;
    }
    let (base, proj, work) = scratch("warmidx");
    let main = work.join("main.build.tex");
    let run = |n: u32| {
        fs::write(&main, format!("\\documentclass{{article}}\n\\usepackage{{makeidx}}\\makeindex\n\\begin{{document}}\n\\tableofcontents\\section{{S}}Texto {n}\\index{{palabra}}\n\\printindex\n\\end{{document}}\n")).unwrap();
        compile(main.to_str().unwrap(), proj.to_str().unwrap(), engine, 1, Some("main".into()), &[], false, true)
            .expect("la compilacion deberia ejecutarse")
    };
    run(1);
    run(2);
    let steady = run(3);
    assert!(steady.log.contains("preámbulo ya cargado"), "{}", steady.log);
    assert_eq!(passes_run(&steady.log), 1, "{}", steady.log);
    assert!(steady.timings.warm);
    drop_warm();
    let _ = fs::remove_dir_all(&base);
}

/// A pass run by the paused engine that ends with an error is repeated by
/// a fresh engine in the same compile, and no engine is left paused on top
/// of a document with errors.
#[test]
fn a_warm_pass_with_errors_is_repeated_cold() {
    let _turn = engine_turn();
    let Some(engine) = some_engine() else { return };
    let (base, proj, work) = scratch("warmerr");
    let main = work.join("main.build.tex");
    let run = |body: &str| {
        fs::write(&main, simple_doc(body)).unwrap();
        compile(main.to_str().unwrap(), proj.to_str().unwrap(), engine, 1, Some("main".into()), &[], false, true)
            .expect("la compilacion deberia ejecutarse")
    };
    run("Bien");
    assert!(WARM.lock().unwrap().is_some());
    let bad = run("Mal \\nosuchmacro fin");
    assert!(bad.log.contains("se repite con un motor nuevo"), "{}", bad.log);
    assert_eq!(passes_run(&bad.log), 2);
    assert!(bad.pdf_path.is_some() && !bad.ok, "TeX se recupera del error: hay PDF, con avisos");
    assert!(WARM.lock().unwrap().is_none(), "no se deja un motor en espera sobre un documento con errores");
    // The error is the document's: the paused engine is not blamed for it.
    assert!(!warm_off(&warm_key(&resolve_engine(engine).unwrap(), &proj, &work, "main", &[])));
    let good = run("Bien otra vez");
    assert!(good.ok && WARM.lock().unwrap().is_some());
    drop_warm();
    let _ = fs::remove_dir_all(&base);
}

/// Something the engine started that outlives it and keeps its output pipe
/// open must not keep the compile waiting.
#[cfg(windows)]
#[test]
fn a_leftover_child_holding_the_pipes_does_not_hang_the_run() {
    let _turn = engine_turn();
    let mut c = Command::new("cmd");
    // `start /b` leaves ping running with cmd's own stdout; cmd exits at once.
    c.args(["/c", "start", "/b", "ping", "-n", "30", "127.0.0.1"]);
    crate::quiet(&mut c);
    let t = std::time::Instant::now();
    let run = run_watched(c, Limits::default()).unwrap();
    assert!(run.stopped.is_none());
    assert!(t.elapsed().as_secs() < 10, "esperó {:?} a un proceso que nadie vigilaba", t.elapsed());
}

/// ChkTeX runs on typing pauses, also during a compile: it must not take
/// the place of "the compile in flight".
#[test]
fn a_linter_run_is_not_the_compile_in_flight() {
    let _turn = engine_turn();
    let exe = if cfg!(windows) { "cmd" } else { "sh" };
    let mut c = Command::new(exe);
    if cfg!(windows) {
        c.args(["/c", "ping", "-n", "3", "127.0.0.1"]);
    } else {
        c.args(["-c", "sleep 2"]);
    }
    crate::quiet(&mut c);
    let sp = spawn_watched(c, false).unwrap();
    let h = std::thread::spawn(move || wait_watched(sp, Limits::default(), false).unwrap());
    std::thread::sleep(std::time::Duration::from_millis(300));
    assert!(RUNNING.lock().unwrap().is_none(), "una ejecución auxiliar no ocupa el sitio del motor");
    let _ = h.join();
}

/// "Abrir en la aplicación externa" hands over a copy, never the file the
/// engine writes; a PDF that is not a compiled one is opened as it is.
#[test]
fn an_external_application_gets_a_copy_of_a_compiled_pdf() {
    let work = crate::workspace::build_dir(&format!("C:/pyx-prueba-externa-{}/doc.tex", std::process::id()));
    let _ = fs::remove_dir_all(&work);
    fs::create_dir_all(&work).unwrap();
    let pdf = work.join("doc.pdf");
    fs::write(&pdf, b"%PDF-1.7 uno %%EOF").unwrap();
    let given = external_pdf(pdf.to_str().unwrap()).unwrap();
    assert_ne!(PathBuf::from(&given), pdf);
    assert!(given.replace('\\', "/").contains(&format!("{VIEW_DIR}/ext/")), "{given}");
    assert_eq!(fs::read(&given).unwrap(), fs::read(&pdf).unwrap());
    // The next compile's copy reaches it too.
    fs::write(&pdf, b"%PDF-1.7 dos %%EOF").unwrap();
    snapshot_pdf(&pdf, &work, "doc").expect("copia para el visor");
    assert_eq!(fs::read(&given).unwrap(), fs::read(&pdf).unwrap());
    let _ = fs::remove_dir_all(&work);

    let (base, proj, _work) = scratch("externo");
    let own = proj.join("plano.pdf");
    fs::write(&own, b"%PDF-1.7 %%EOF").unwrap();
    assert_eq!(external_pdf(own.to_str().unwrap()).unwrap(), own.to_str().unwrap());
    let _ = fs::remove_dir_all(&base);
}

#[test]
fn the_first_tex_error_is_quoted_with_its_line() {
    let log = "(./main.tex\n! Undefined control sequence.\n<recently read> \\foo \n\nl.42 \\foo\n       bar\n! Missing $ inserted.\nl.50 x\n";
    assert_eq!(first_tex_error(log).as_deref(), Some("Undefined control sequence (línea 42)"));
    assert_eq!(first_tex_error("! Emergency stop.\n").as_deref(), Some("Emergency stop"));
    assert!(first_tex_error("todo bien\n").is_none());
    assert!(no_pdf_reason("No pages of output.\n", "xelatex").contains("ninguna página"));
    // pdfTeX's own fatal errors (no space after «!») are named.
    let r = no_pdf_reason("!pdfTeX error: pdflatex.exe (file SourceSansPro-Regular-tlf-t1): Font SourceSansPro-Regular-tlf-t1 at 600 not found\n ==> Fatal error occurred, no output PDF file produced!\n", "pdflatex");
    assert!(r.contains("SourceSansPro"), "{r}");
    assert!(font_problem("!pdfTeX error: pdflatex (file x): Font x not found"));
    // Nothing in TeX's format: what the engine said last.
    let r = no_pdf_reason("algo raro pasó con el mapa\nEmergency stop.\n", "pdflatex");
    assert!(r.contains("algo raro"), "{r}");
    assert!(!no_pdf_reason("", "xelatex").is_empty(), "sin PDF siempre hay un motivo");
}

/// The stub names the build file by its full path when TeX can read it
/// verbatim, and by its bare name otherwise.
#[test]
fn the_paused_engine_names_its_body_by_full_path_when_it_can() {
    let p = if cfg!(windows) { r"C:\Users\ana\AppData\Local\Pyx\build\mi_doc-0f\main.build.tex" } else { "/home/ana/.cache/Pyx/build/mi_doc-0f/main.build.tex" };
    let r = warm_body_ref(Path::new(p)).unwrap();
    assert!(r.ends_with("/Pyx/build/mi_doc-0f/main.build.tex") && !r.contains('\\'), "{r}");
    // A character TeX would expand (~), read as a comment (%) or as an
    // active character under pdflatex (ñ): the name alone.
    for odd in ["Pyx~1", "100%", "año"] {
        let q = p.replace("ana", odd);
        assert_eq!(warm_body_ref(Path::new(&q)).as_deref(), Some("main.build.tex"), "{q}");
    }
    assert!(warm_body_ref(Path::new("a\"b.build.tex")).is_none());
}

#[test]
fn an_error_from_a_stale_aux_is_recognised() {
    let log = "(./main.aux\n! Undefined control sequence.\nl.3 \\foo\n";
    assert!(aux_poisoned(log, "main"));
    let log = "(./main.aux) (./cap.tex\n! Undefined control sequence.\nl.3 \\foo\n";
    assert!(!aux_poisoned(log, "main"), "the aux was closed before the error");
}

/// Shared session: the locked-down engine neither runs programs nor reads
/// files outside the project — the leak it closes is real without it.
#[test]
fn a_hosted_session_cannot_read_or_run_outside_the_project() {
    let Some(exe) = resolve_engine("pdflatex") else { return };
    let base = std::env::temp_dir().join(format!("pyx-restrict-{}", std::process::id()));
    let _ = fs::remove_dir_all(&base);
    let proj = base.join("proj");
    let out = proj.join("build");
    fs::create_dir_all(&out).unwrap();
    let secret = base.join("secreto.txt");
    fs::write(&secret, "SECRETOXYZ").unwrap();
    let pwned = base.join("pwned");
    fs::write(proj.join("cap.tex"), "capitulo").unwrap();
    let s = secret.to_string_lossy().replace('\\', "/");
    let w = pwned.to_string_lossy().replace('\\', "/");
    fs::write(
        out.join("main.build.tex"),
        format!("\\documentclass{{article}}\\begin{{document}}Hola \\input{{cap}} \\IfFileExists{{{s}}}{{\\input{{{s}}}}}{{NOABS}} \\IfFileExists{{../secreto.txt}}{{\\input{{../secreto.txt}}}}{{NOREL}} \\immediate\\write18{{touch {w}}}\\end{{document}}"),
    )
    .unwrap();
    let run = |locked: bool| -> String {
        set_restricted(locked, true);
        let mut cmd = Command::new(&exe);
        cmd.current_dir(&proj)
            .arg("-interaction=nonstopmode")
            .arg(format!("-output-directory={}", out.display()))
            .env("TEXINPUTS", texinputs(&out, &[]));
        lock_down(&mut cmd, &out, true);
        cmd.arg(out.join("main.build.tex"));
        let _ = cmd.output();
        set_restricted(false, true);
        fs::read_to_string(out.join("main.build.log")).unwrap_or_default()
    };
    let log = run(true);
    assert!(log.contains("Output written"), "{log}");
    assert!(!log.contains("secreto.txt)"), "the secret file was read: {log}");
    assert!(!pwned.exists(), "a program ran");
    // Without the lock the same document does read it (the test is real).
    let open = run(false);
    assert!(open.contains("secreto.txt"), "{open}");
    let _ = fs::remove_dir_all(&base);
}
