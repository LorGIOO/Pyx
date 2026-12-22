#[test]
fn a_picture_the_driver_left_out_is_noticed() {
    assert!(driver_lost_image("xdvipdfmx:warning: Image inclusion failed for \"figs/a.png\"."));
    assert!(driver_lost_image("** WARNING ** Could not find image resource"));
    assert!(!driver_lost_image("xdvipdfmx:warning: Font not embedded"));
    assert!(!driver_lost_image(""));
}

use super::*;
use std::fs;

/// Engine runs share the process-wide RUNNING slot (cancel() reaches
/// "the compile in flight"): tests that run an engine take turns.
static ENGINE: std::sync::Mutex<()> = std::sync::Mutex::new(());
fn engine_turn() -> std::sync::MutexGuard<'static, ()> {
    ENGINE.lock().unwrap_or_else(|e| e.into_inner())
}

const MAIN: &str = r"\documentclass{book}
\begin{document}
\tableofcontents
\chapter{Uno}\label{c:1}
Ver \ref{c:1}.
\include{cap/dos.build}
\end{document}
";
const CHILD: &str = r"\chapter{Dos}
Texto del capitulo dos.
";

/// Compile a small multi-file project and check the CONTRACT the whole
/// working-directory design exists for: the user's folder keeps only the
/// user's own files, and everything the engine produces lands elsewhere.
///
/// Skipped when no TeX engine is installed, so the suite still runs on a
/// machine (or a CI runner) without a LaTeX distribution.
#[test]
fn build_leaves_the_project_folder_untouched() {
    let _turn = engine_turn();
    let engine = match ["pdflatex", "xelatex"].iter().find(|e| engine_works(e)) {
        Some(e) => *e,
        None => return, // no LaTeX here; nothing to assert
    };

    let base = std::env::temp_dir().join(format!("pyx-latex-test-{}", std::process::id()));
    let proj = base.join("proj");
    let work = base.join("work");
    let _ = fs::remove_dir_all(&base);
    fs::create_dir_all(proj.join("cap")).unwrap();
    fs::create_dir_all(work.join("cap")).unwrap();

    fs::write(work.join("main.build.tex"), MAIN).unwrap();
    fs::write(work.join("cap/dos.build.tex"), CHILD).unwrap();
    // A source file the author owns: it must still be there afterwards.
    fs::write(proj.join("notas.sty"), "% paquete del usuario\n").unwrap();

    let res = compile(
        work.join("main.build.tex").to_str().unwrap(),
        proj.to_str().unwrap(),
        engine,
        2,
        Some("main".to_string()),
        &[],
        false,
        false,
    )
    .expect("la compilacion deberia ejecutarse");

    // The PDF exists and lives in the working directory, not the project.
    let pdf = res.pdf_path.expect("deberia haberse escrito un PDF");
    assert!(
        pdf.starts_with(work.to_str().unwrap()),
        "el PDF salio del area de trabajo: {pdf}"
    );
    assert!(work.join("main.aux").exists(), "el .aux deberia estar en el area de trabajo");
    assert!(work.join("main.toc").exists(), "el .toc deberia estar en el area de trabajo");
    // The child chapter's own .aux goes to the mirrored subfolder, which is
    // what TeX Live needs to exist up front.
    assert!(work.join("cap/dos.build.aux").exists());

    // THE POINT: the project folder still holds exactly what we put in it.
    let mut left: Vec<String> = fs::read_dir(&proj)
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().to_string())
        .collect();
    left.sort();
    assert_eq!(
        left,
        vec!["cap".to_string(), "notas.sty".to_string()],
        "quedaron archivos sueltos en el proyecto: {left:?}"
    );
    assert_eq!(fs::read_dir(proj.join("cap")).unwrap().flatten().count(), 0);

    let _ = fs::remove_dir_all(&base);
}

/// A PDF cut off mid-write (xdvipdfmx died on a missing image) is not a
/// result; a complete one is, trailing newline or not.
#[test]
fn a_truncated_pdf_is_not_a_result() {
    let dir = std::env::temp_dir().join(format!("pyx-pdfcut-{}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    let (ok, cut, empty) = (dir.join("ok.pdf"), dir.join("cut.pdf"), dir.join("empty.pdf"));
    fs::write(&ok, b"%PDF-1.7\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n").unwrap();
    fs::write(&cut, b"%PDF-1.7\n1 0 obj\n<< /Length 900 >>\nstream\nG\xbf\xe6}").unwrap();
    fs::write(&empty, b"").unwrap();
    assert!(pdf_complete(&ok));
    assert!(!pdf_complete(&cut));
    assert!(!pdf_complete(&empty));
    assert!(!pdf_complete(&dir.join("missing.pdf")));
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn missing_images_are_named_once_in_order() {
    let log = "LaTeX Warning: File `alt1.png' not found on input line 75.\n\
               ! Unable to load picture or PDF file 'alt1.png'.\n\
               LaTeX Warning: File `sub dir/alt2.png' not found on input line 85.\n\
               LaTeX Warning: File `alt1.png' not found on input line 90.\n";
    assert_eq!(missing_images(log), vec!["alt1.png", "sub dir/alt2.png"]);
    assert!(missing_images("nada que ver\n").is_empty());
}

fn scratch(tag: &str) -> (PathBuf, PathBuf, PathBuf) {
    let base = std::env::temp_dir().join(format!("pyx-{tag}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&base);
    let (proj, work) = (base.join("proj"), base.join("work"));
    fs::create_dir_all(&proj).unwrap();
    fs::create_dir_all(&work).unwrap();
    (base, proj, work)
}

/// XeLaTeX's driver runs apart (xdvipdfmx_for): it must find the images
/// the document names relative to the PROJECT, not to the working folder.
#[test]
fn xelatex_writes_the_pdf_with_images_relative_to_the_project() {
    let _turn = engine_turn();
    if !engine_works("xelatex") {
        return;
    }
    let (base, proj, work) = scratch("xdvimg");
    // a one-page PDF to include, in the project folder
    fs::write(proj.join("c.tex"), "\\documentclass{article}\\begin{document}Portada\\end{document}\n").unwrap();
    let st = Command::new("xelatex").current_dir(&proj).args(["-interaction=nonstopmode", "c.tex"]).output().unwrap();
    assert!(st.status.success());
    fs::rename(proj.join("c.pdf"), proj.join("portada.pdf")).unwrap();
    let main = work.join("main.build.tex");
    fs::write(&main, "\\documentclass{article}\\usepackage{graphicx}\\begin{document}\\section{A}\\label{a}Ver~\\ref{a}.\\includegraphics[width=3cm]{./portada.pdf}\\end{document}\n").unwrap();
    let r = compile(main.to_str().unwrap(), proj.to_str().unwrap(), "xelatex", 1, None, &[], true, false).unwrap();
    assert_eq!(r.outcome, "pdf", "{}", &r.log[r.log.len().saturating_sub(3000)..]);
    assert!(!r.log.contains("como antes"), "the driver apart should have worked: {}", r.log);
    let _ = fs::remove_dir_all(&base);
}

fn some_engine() -> Option<&'static str> {
    ["pdflatex", "xelatex"].into_iter().find(|e| engine_works(e))
}

fn passes_run(log: &str) -> usize {
    log.matches("===== Pasada ").count()
}

/// Run only with a `tectonic` on PATH (`cargo test -- --ignored tectonic`).
/// The output carries the input's name and must come out as the job's,
/// with its SyncTeX index next to it.
#[test]
#[ignore]
fn tectonic_output_is_renamed_to_the_job() {
    let _turn = engine_turn();
    if resolve_engine("tectonic").is_none() {
        return;
    }
    let (base, proj, work) = scratch("tectonic");
    let main = work.join("main.build.tex");
    fs::write(&main, "\\documentclass{article}\n\\begin{document}\nHola \\ref{a}\\label{a}.\n\\end{document}\n").unwrap();
    let res = compile(main.to_str().unwrap(), proj.to_str().unwrap(), "tectonic", 1, Some("main".into()), &[], false, true)
        .expect("tectonic deberia ejecutarse");
    let pdf = res.pdf_path.expect("PDF");
    assert!(pdf.ends_with("main.pdf"), "{pdf}");
    assert!(work.join("main.synctex.gz").exists());
    assert!(!work.join("main.build.pdf").exists());
    assert!(res.inputs.is_none(), "sin lista de lecturas: la app no debe saltarse compilaciones");
    assert!(res.log.contains("Pasada 1 (tectonic)"));
    let _ = fs::remove_dir_all(&base);
}

/// Tectonic finds what a normal run finds through TEXINPUTS, in the same
/// order, and writes into the working directory.
#[test]
fn tectonic_gets_the_same_search_path_as_a_normal_run() {
    let a = tectonic_args(
        Path::new("/w/main.build.tex"),
        Path::new("/p"),
        Path::new("/w"),
        &["/p/cap".to_string(), String::new()],
    );
    let joined = a.join(" ");
    assert!(joined.starts_with("--outdir /w --synctex --keep-logs --keep-intermediates"), "{joined}");
    assert!(joined.contains("-Z search-path=/p -Z search-path=/w -Z search-path=/p/cap /w/main.build.tex"), "{joined}");
}

#[test]
fn chktex_reports_line_column_and_message() {
    if resolve_engine("chktex").is_none() {
        return;
    }
    let hits = chktex("\\documentclass{article}\n\\begin{document}\nHola ,mundo...\n\\end{document}\n").unwrap();
    assert!(hits.iter().any(|h| h.line == 3 && h.code == 26), "{:?}", hits.iter().map(|h| (h.line, h.code)).collect::<Vec<_>>());
    assert!(hits.iter().all(|h| !h.message.is_empty() && h.column >= 1));
}

#[test]
fn the_body_starts_at_the_first_real_begin_document() {
    let t = "\\documentclass{article}\n% \\begin{document} in a comment\n\\usepackage{x}\n\\begin {document}\nHola\n\\end{document}\n";
    let at = body_start(t).unwrap();
    assert!(t[at..].starts_with("\\begin {document}"));
    assert_eq!(t[..at].matches('\n').count(), 3);
    // `\%` is a percent sign, not a comment.
    let t = "\\documentclass{article}\n50\\% \\begin{document}x\\end{document}";
    assert!(t[body_start(t).unwrap()..].starts_with("\\begin{document}"));
    // No class of its own (it lives in an \input'ed file): nothing to keep warm.
    assert!(body_start("\\input{preambulo}\n\\begin{document}\n\\end{document}\n").is_none());
    assert!(body_start("\\documentclass{article}\nsin cuerpo\n").is_none());
}

/// The whole point, end to end: the second compile is run by the engine
/// left paused after the first, the PDF is the NEW text, SyncTeX points at
/// the build file and its real line, and the build file is put back
/// exactly. A changed preamble, or a changed file the preamble reads, is
/// never served by the paused engine.
#[test]
fn a_paused_engine_runs_the_next_compile_and_only_when_it_may() {
    let _turn = engine_turn();
    for engine in ["pdflatex", "xelatex", "lualatex"] {
        if engine_works(engine) {
            paused_engine_case(engine);
        }
    }
}

/// Timing, not a check: `cargo test -- --ignored warm_benchmark --nocapture`.
#[test]
#[ignore]
fn compile_a_given_document() {
    // PYX_DOC=/path/doc.tex PYX_ENGINE=pdflatex cargo test --lib compile_a_given_document -- --ignored --nocapture
    let _turn = engine_turn();
    let Ok(doc) = std::env::var("PYX_DOC") else { return };
    let engine = std::env::var("PYX_ENGINE").unwrap_or_else(|_| "pdflatex".into());
    let dir = Path::new(&doc).parent().unwrap().to_string_lossy().to_string();
    for (i, warm) in [false, true, true].into_iter().enumerate() {
        let r = compile(&doc, &dir, &engine, 1, None, &[], i == 0, warm).unwrap();
        println!("=== run {i} warm={warm}: pdf={:?} outcome={} stopped={:?} reason={}", r.pdf_path, r.outcome, r.stopped, r.reason);
        if r.pdf_path.is_none() { println!("{}", &r.log[r.log.len().saturating_sub(4000)..]); }
    }
}

#[test]
#[ignore]
fn warm_benchmark() {
    let _turn = engine_turn();
    if !engine_works("xelatex") {
        return;
    }
    let (base, proj, work) = scratch("bench");
    let main = work.join("main.build.tex");
    let doc = |n: usize| {
        let mut d = String::from("\\documentclass{article}\n\\usepackage{fontspec}\n\\usepackage{amsmath,amssymb,graphicx,booktabs,xcolor,tikz,hyperref}\n\\begin{document}\n");
        for i in 0..20 {
            d.push_str(&format!("\\section{{S{i}}} Texto {n} \\begin{{tikzpicture}}\\draw (0,0)--(1,1);\\end{{tikzpicture}}\n"));
        }
        d.push_str("\\end{document}\n");
        d
    };
    for warm in [false, true] {
        fs::write(&main, doc(0)).unwrap();
        let _ = compile(main.to_str().unwrap(), proj.to_str().unwrap(), "xelatex", 1, Some("main".into()), &[], false, warm);
        let mut total = 0.0;
        for k in 1..=5 {
            std::thread::sleep(std::time::Duration::from_millis(800)); // the user typing
            fs::write(&main, doc(k)).unwrap();
            let t = std::time::Instant::now();
            let r = compile(main.to_str().unwrap(), proj.to_str().unwrap(), "xelatex", 1, Some("main".into()), &[], false, warm).unwrap();
            assert!(r.pdf_path.is_some());
            total += t.elapsed().as_secs_f64();
        }
        println!("xelatex, motor precalentado={warm}: {:.3} s por compilación", total / 5.0);
    }
    drop_warm();
    let _ = fs::remove_dir_all(&base);
}

/// latexmk's rules: a citation is resolved without the user knowing BibTeX
/// exists, an index is sorted by makeindex, and neither tool runs again
/// when nothing it reads changed.
#[test]
fn citations_and_indexes_are_resolved_like_latexmk_does() {
    let _turn = engine_turn();
    let Some(engine) = some_engine() else { return };
    if resolve_engine("bibtex").is_none() || resolve_engine("makeindex").is_none() {
        return;
    }
    let (base, proj, work) = scratch("bib");
    fs::write(
        proj.join("refs.bib"),
        "@book{knuth,author={Donald Knuth},title={The TeXbook},year={1984},publisher={AW}}\n",
    )
    .unwrap();
    let main = work.join("main.build.tex");
    fs::write(
        &main,
        "\\documentclass{article}\n\\usepackage{makeidx}\\makeindex\n\\begin{document}\n\
         Ver \\cite{knuth}.\\index{TeX}\n\\bibliographystyle{plain}\n\\bibliography{refs}\n\\printindex\n\\end{document}\n",
    )
    .unwrap();
    let run = || {
        compile(main.to_str().unwrap(), proj.to_str().unwrap(), engine, 1, Some("main".into()), &[], false, false)
            .expect("la compilacion deberia ejecutarse")
    };
    let first = run();
    assert!(first.log.contains("===== Pyx: bibtex ====="), "{}", first.log);
    assert!(first.log.contains("===== Pyx: makeindex ====="));
    let bbl = fs::read_to_string(work.join("main.bbl")).unwrap();
    assert!(bbl.contains("TeXbook"));
    // TeX never opens the .bib, but an edit to it must count as a change.
    let inputs = first.inputs.clone().unwrap_or_default();
    assert!(inputs.iter().any(|p| p.to_lowercase().ends_with("refs.bib")), "{inputs:?}");
    assert!(work.join("main.ind").exists());
    // Resolved in the final pass: no "undefined citations" left.
    let last = first.log.rsplit("===== Pasada ").next().unwrap();
    assert!(!last.contains("Citation `knuth' on page 1 undefined"), "{last}");

    // Nothing the tools read changed: they do not run again.
    let again = run();
    assert!(!again.log.contains("===== Pyx: bibtex ====="), "{}", again.log);
    assert!(!again.log.contains("===== Pyx: makeindex ====="));
    let _ = fs::remove_dir_all(&base);
}

/// The glossaries package: its lists are sorted between passes (what
/// makeglossaries does), so \\gls resolves and \\printglossaries prints.
#[test]
fn glossaries_are_sorted_between_passes() {
    let _turn = engine_turn();
    let Some(engine) = some_engine() else { return };
    if resolve_engine("makeindex").is_none() {
        return;
    }
    let (base, proj, work) = scratch("glo");
    let main = work.join("main.build.tex");
    fs::write(
        &main,
        "\\documentclass{article}\n\\usepackage[acronym]{glossaries}\\makeglossaries\n\
         \\newglossaryentry{viga}{name={viga},description={elemento lineal que trabaja a flexión}}\n\
         \\newacronym{elu}{ELU}{estado límite último}\n\
         \\begin{document}\nUna \\gls{viga} en \\gls{elu}.\n\\printglossaries\n\\end{document}\n",
    )
    .unwrap();
    let run = || {
        compile(main.to_str().unwrap(), proj.to_str().unwrap(), engine, 1, Some("main".into()), &[], false, false)
            .expect("la compilacion deberia ejecutarse")
    };
    let first = run();
    assert!(first.log.contains("===== Pyx: makeindex ====="), "{}", first.log);
    let gls = fs::read_to_string(work.join("main.gls")).unwrap();
    assert!(gls.contains("viga"), "{gls}");
    assert!(work.join("main.acr").exists());
    let again = run();
    assert!(!again.log.contains("===== Pyx: makeindex ====="), "{}", again.log);
    let _ = fs::remove_dir_all(&base);
}

/// The safety net under the warm engine: if what reaches it is not Pyx's
/// go-ahead — Pyx went away (end of file), or a TeX that does not block
/// on \read — it ends before \begin{document}, touching neither the PDF
/// nor the .aux that are on disk.
#[test]
fn a_paused_engine_not_told_to_go_writes_nothing() {
    use std::io::Write;
    let _turn = engine_turn();
    let Some(engine) = some_engine() else { return };
    let (base, proj, work) = scratch("warmquit");
    let main = work.join("main.build.tex");
    fs::write(&main, "\\documentclass{article}\n\\begin{document}\nHola\\label{a}\n\\end{document}\n").unwrap();
    for line in [None, Some("otra cosa\n")] {
        compile(main.to_str().unwrap(), proj.to_str().unwrap(), engine, 1, Some("main".into()), &[], false, true)
            .expect("la compilacion deberia ejecutarse");
        let pdf = fs::read(work.join("main.pdf")).unwrap();
        let aux = fs::read(work.join("main.aux")).unwrap();
        let mut w = WARM.lock().unwrap().take().expect("motor en espera");
        if let Some(l) = line {
            let _ = w.sp.stdin.as_mut().unwrap().write_all(l.as_bytes());
        }
        drop(w.sp.stdin.take());
        let st = w.sp.child.wait().unwrap();
        for r in w.sp.readers.drain(..) {
            let _ = r.join();
        }
        let _ = st;
        assert_eq!(fs::read(work.join("main.pdf")).unwrap(), pdf, "el PDF no se toca");
        assert_eq!(fs::read(work.join("main.aux")).unwrap(), aux, "el .aux no se toca");
        clear_busy(&work, "main");
    }
    let _ = fs::remove_dir_all(&base);
}

fn paused_engine_case(engine: &'static str) {
    let (base, proj, work) = scratch(&format!("warm-{engine}"));
    let main = work.join("main.build.tex");
    fs::write(proj.join("mio.sty"), "\\newcommand\\marca{A}\n").unwrap();
    let doc = |pre: &str, body: &str| {
        format!("\\documentclass{{article}}\n\\usepackage{{mio}}\n{pre}\\begin{{document}}\n{body}\n\\end{{document}}\n")
    };
    let run = || {
        compile(main.to_str().unwrap(), proj.to_str().unwrap(), engine, 1, Some("main".into()), &[], false, true)
            .expect("la compilacion deberia ejecutarse")
    };
    let warmed = |log: &str| log.contains("preámbulo ya cargado");

    fs::write(&main, doc("", "Primero \\marca.")).unwrap();
    let first = run();
    assert!(!warmed(&first.log), "la primera compilacion no tiene motor en espera");
    assert!(WARM.lock().unwrap().is_some(), "tras compilar queda un motor en espera");

    // Body only: served by the paused engine.
    let body2 = doc("", "Segundo texto \\marca.\n\nOtra linea.");
    fs::write(&main, &body2).unwrap();
    let before = fs::metadata(&main).unwrap().modified().unwrap();
    let second = run();
    assert!(warmed(&second.log), "{}", second.log);
    assert!(second.pdf_path.is_some(), "{}", second.log);
    assert!(!second.log.contains(WARM_READY), "la marca interna no llega al registro");
    assert_eq!(fs::read_to_string(&main).unwrap(), body2, "el archivo de compilacion vuelve a quedar igual");
    assert_eq!(fs::metadata(&main).unwrap().modified().unwrap(), before, "…con su fecha");
    // SyncTeX: line 6 of the build file ("Otra linea.") is on page 1, and
    // the index names the build file itself, not the stub.
    if let Ok(loc) = synctex_view(main.to_str().unwrap(), 6, second.pdf_path.as_deref().unwrap()) {
        assert_eq!(loc.page, 1);
    }

    // A different preamble: the paused engine typeset the old one.
    fs::write(&main, doc("\\usepackage{amsmath}\n", "Tercero.")).unwrap();
    let third = run();
    assert!(!warmed(&third.log), "un preambulo distinto no se sirve en caliente");
    assert!(third.pdf_path.is_some());

    // A file the preamble reads changed after the engine started.
    std::thread::sleep(std::time::Duration::from_millis(2500));
    fs::write(proj.join("mio.sty"), "\\newcommand\\marca{B}\n").unwrap();
    fs::write(&main, doc("\\usepackage{amsmath}\n", "Cuarto \\marca.")).unwrap();
    let fourth = run();
    assert!(!warmed(&fourth.log), "un .sty modificado obliga a cargar el preambulo de nuevo");

    // And after that, the paused engine is used again.
    fs::write(&main, doc("\\usepackage{amsmath}\n", "Quinto \\marca.")).unwrap();
    let fifth = run();
    assert!(warmed(&fifth.log), "{}", fifth.log);

    drop_warm();
    let _ = fs::remove_dir_all(&base);
}

/// The compiler asks for ONE pass. That must never leave a stale table of
/// contents — LaTeX prints no warning when the .toc changes — and it must
/// stay ONE pass when nothing moved, which is the entire point.
#[test]
fn one_pass_still_settles_a_changed_table_of_contents() {
    let _turn = engine_turn();
    let Some(engine) = some_engine() else { return };
    let (base, proj, work) = scratch("toc");
    let main = work.join("main.build.tex");
    let doc = |sections: &str| {
        format!("\\documentclass{{article}}\n\\begin{{document}}\n\\tableofcontents\n{sections}\n\\end{{document}}\n")
    };
    let run = || {
        compile(main.to_str().unwrap(), proj.to_str().unwrap(), engine, 1, Some("main".into()), &[], false, false)
            .expect("la compilacion deberia ejecutarse")
    };

    fs::write(&main, doc(r"\section{Alfa}")).unwrap();
    run();
    let steady = run();
    assert_eq!(passes_run(&steady.log), 1, "sin cambios tiene que bastar una pasada");
    assert!(steady.pdf_path.is_some(), "una recompilacion identica tambien es un PDF nuevo");

    fs::write(&main, doc("\\section{Alfa}\n\\section{Beta}")).unwrap();
    let changed = run();
    assert!(passes_run(&changed.log) >= 2, "un indice que cambia exige otra pasada");
    let toc = fs::read_to_string(work.join("main.toc")).unwrap();
    assert!(toc.contains("Beta"), "el indice tiene que recoger la seccion nueva");

    let _ = fs::remove_dir_all(&base);
}

/// The same for a list the TEMPLATE defines. The user's report template
/// builds each document's index with tocloft's `\newlistof{tocA}`, which
/// writes `main.tocA` — and only `.toc/.lof/.lot` were compared, so an
/// edit that changed only that index got a single pass and the PDF showed
/// the previous one until compile was pressed again.
#[test]
fn a_template_defined_index_is_settled_too() {
    let _turn = engine_turn();
    let Some(engine) = some_engine() else { return };
    let (base, proj, work) = scratch("tocA");
    let main = work.join("main.build.tex");
    let doc = |entry: &str| {
        format!(
            "\\documentclass{{article}}\n\\usepackage{{tocloft}}\n\
             \\newlistof{{tocA}}{{tocA}}{{Indice A}}\n\\begin{{document}}\n\
             \\listoftocA\n\\addcontentsline{{tocA}}{{tocA}}{{{entry}}}\n\\end{{document}}\n"
        )
    };
    let run = || {
        compile(main.to_str().unwrap(), proj.to_str().unwrap(), engine, 1, Some("main".into()), &[], false, false)
            .expect("la compilacion deberia ejecutarse")
    };

    fs::write(&main, doc("Alfa")).unwrap();
    run();
    let steady = run();
    assert_eq!(passes_run(&steady.log), 1, "sin cambios tiene que bastar una pasada");

    fs::write(&main, doc("Beta")).unwrap();
    let changed = run();
    assert!(passes_run(&changed.log) >= 2, "un indice de tocloft que cambia exige otra pasada");
    let list = fs::read_to_string(work.join("main.tocA")).unwrap();
    assert!(list.contains("Beta"), "la lista tiene que recoger la entrada nueva");

    let _ = fs::remove_dir_all(&base);
}

/// A file beside a chapter in a subfolder resolves, and a same-named file
/// beside the main document still wins. Images go through the same lookup
/// (verified with real PNGs under pdflatex and xelatex); `\input` pins the
/// ORDER without binary fixtures.
#[test]
fn chapter_folders_resolve_without_shadowing_the_project() {
    let _turn = engine_turn();
    let Some(engine) = some_engine() else { return };
    let (base, proj, work) = scratch("inputs");
    let cap = proj.join("cap");
    fs::create_dir_all(&cap).unwrap();
    fs::write(proj.join("datos.tex"), r"\def\origen{RAIZ}").unwrap();
    fs::write(cap.join("datos.tex"), r"\def\origen{CAPITULO}").unwrap();
    fs::write(cap.join("solo.tex"), r"\def\solo{SOLOCAPITULO}").unwrap();
    let main = work.join("main.build.tex");
    fs::write(
        &main,
        "\\documentclass{article}\n\\begin{document}\n\\input{datos}\\input{solo}\n\\typeout{ORIGEN=\\origen}\\typeout{SOLO=\\solo}\nx\n\\end{document}\n",
    )
    .unwrap();

    let res = compile(
        main.to_str().unwrap(),
        proj.to_str().unwrap(),
        engine,
        1,
        Some("main".into()),
        &[cap.to_string_lossy().to_string()],
        false,
        false,
    )
    .expect("la compilacion deberia ejecutarse");
    assert!(res.log.contains("ORIGEN=RAIZ"), "un archivo del capitulo tapo al del proyecto");
    assert!(res.log.contains("SOLO=SOLOCAPITULO"), "no se encontro el archivo junto al capitulo");

    let _ = fs::remove_dir_all(&base);
}

// ---- the watchdog: a TeX run can never hang the app -----------------------

fn xelatex() -> Option<String> {
    resolve_engine("xelatex")
}

fn watch_dir(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("pyx-watch-{}-{}", name, std::process::id()));
    let _ = fs::remove_dir_all(&d);
    fs::create_dir_all(&d).unwrap();
    d
}

fn engine_cmd(exe: &str, dir: &Path, tex: &str) -> Command {
    let mut c = Command::new(exe);
    c.current_dir(dir)
        .arg("-interaction=nonstopmode")
        .arg(format!("-output-directory={}", dir.display()))
        .arg(tex);
    crate::quiet(&mut c);
    c
}

/// The same error at the same line, again and again, is a loop: TeX's own
/// "100 errors" stop never comes, because each round is a new paragraph.
///
/// The paragraph must have TEXT in it (`x`): TeX resets its error count
/// only when a real paragraph ends. With an empty `\par`, TeX Live stops by
/// itself at 100 errors, and whether the watchdog saw 50 repeats first was
/// a race the test lost about half the time on Linux.
#[test]
fn a_looping_pass_is_stopped_and_explained() {
    let _turn = engine_turn();
    let Some(exe) = xelatex() else { return };
    let d = watch_dir("loop");
    fs::write(
        d.join("t.tex"),
        "\\documentclass{article}\\begin{document}\n\\loop x\\nosuchmacro\\par \\iftrue\\repeat\n\\end{document}\n",
    )
    .unwrap();
    let t = std::time::Instant::now();
    let limits = Limits { loop_repeats: 50, stall_secs: 60, pass_secs: 120 };
    let run = run_watched(engine_cmd(&exe, &d, "t.tex"), limits).unwrap();
    let (code, why) = run.stopped.expect("the loop must be stopped");
    assert_eq!(code, "bucle", "{why}");
    assert!(why.contains("nosuchmacro"), "the explanation shows the line: {why}");
    assert!(t.elapsed().as_secs() < 30, "took {:?}", t.elapsed());
    let _ = fs::remove_dir_all(&d);
}

/// A loop that prints nothing at all: only the silence gives it away.
#[test]
fn a_silent_loop_is_stopped() {
    let _turn = engine_turn();
    let Some(exe) = xelatex() else { return };
    let d = watch_dir("stall");
    fs::write(d.join("t.tex"), "\\def\\a{\\a}\\a\n").unwrap();
    let limits = Limits { loop_repeats: 400, stall_secs: 3, pass_secs: 120 };
    let t = std::time::Instant::now();
    let run = run_watched(engine_cmd(&exe, &d, "t.tex"), limits).unwrap();
    assert_eq!(run.stopped.map(|s| s.0).as_deref(), Some("sin-progreso"));
    assert!(t.elapsed().as_secs() < 30, "took {:?}", t.elapsed());
    let _ = fs::remove_dir_all(&d);
}

/// "Detener compilación": the engine and its PDF driver go at once.
#[test]
fn a_running_compile_can_be_cancelled() {
    let _turn = engine_turn();
    let Some(exe) = xelatex() else { return };
    let d = watch_dir("cancel");
    fs::write(d.join("t.tex"), "\\def\\a{\\a}\\a\n").unwrap();
    let cmd = engine_cmd(&exe, &d, "t.tex");
    let h = std::thread::spawn(move || run_watched(cmd, Limits::default()).unwrap());
    // until the engine is registered as running
    for _ in 0..100 {
        if RUNNING.lock().unwrap().is_some() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    std::thread::sleep(std::time::Duration::from_millis(300));
    assert!(cancel(), "there was a compile to cancel");
    let run = h.join().unwrap();
    assert_eq!(run.stopped.map(|s| s.0).as_deref(), Some("cancelado"));
    assert!(RUNNING.lock().unwrap().is_none());
    let _ = fs::remove_dir_all(&d);
}

/// The whole tree goes: xelatex AND the dvipdfmx it started — the process
/// that was left running for 40 minutes after Pyx closed.
#[cfg(windows)]
#[test]
fn cancelling_leaves_no_engine_process_behind() {
    let _turn = engine_turn();
    let Some(exe) = xelatex() else { return };
    let d = watch_dir("tree");
    // A loop that SHIPS pages: the PDF driver is up and busy.
    fs::write(
        d.join("t.tex"),
        "\\documentclass{article}\\begin{document}\n\\loop x\\newpage \\iftrue\\repeat\n\\end{document}\n",
    )
    .unwrap();
    let cmd = engine_cmd(&exe, &d, "t.tex");
    let h = std::thread::spawn(move || run_watched(cmd, Limits::default()).unwrap());
    std::thread::sleep(std::time::Duration::from_secs(4));
    let alive = |d: &Path| -> usize {
        let marker = d.file_name().unwrap().to_string_lossy().to_string();
        let mut c = Command::new("powershell");
        c.args([
            "-NoProfile",
            "-Command",
            &format!(
                "@(Get-CimInstance Win32_Process | Where-Object {{ $_.CommandLine -like '*{marker}*' -and $_.Name -notlike 'powershell*' }}).Count"
            ),
        ]);
        crate::quiet(&mut c);
        let out = c.output().map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).unwrap_or_default();
        out.parse().unwrap_or(0)
    };
    assert!(alive(&d) >= 2, "xelatex and its PDF driver should be running");
    assert!(cancel());
    let run = h.join().unwrap();
    assert_eq!(run.stopped.map(|s| s.0).as_deref(), Some("cancelado"));
    std::thread::sleep(std::time::Duration::from_millis(500));
    assert_eq!(alive(&d), 0, "no engine process may survive a cancel");
    let _ = fs::remove_dir_all(&d);
}

/// A normal document is not touched by the watchdog, and the compile
/// reports what it read from the project (not the TeX installation).
#[test]
fn a_normal_compile_reports_its_project_inputs() {
    let _turn = engine_turn();
    let Some(_) = xelatex() else { return };
    let base = watch_dir("inputs");
    let proj = base.join("proj");
    let work = base.join("work");
    fs::create_dir_all(proj.join("img")).unwrap();
    fs::create_dir_all(&work).unwrap();
    fs::write(proj.join("cap.tex"), "Capitulo desde el proyecto.\n").unwrap();
    fs::write(proj.join("mio.sty"), "\\ProvidesPackage{mio}\n").unwrap();
    fs::write(
        work.join("main.build.tex"),
        "\\documentclass{article}\\usepackage{mio}\\begin{document}\n\\input{cap}\n\\end{document}\n",
    )
    .unwrap();
    let res = compile(
        work.join("main.build.tex").to_str().unwrap(),
        proj.to_str().unwrap(),
        "xelatex",
        1,
        Some("main".into()),
        &[],
        false,
        false,
    )
    .unwrap();
    assert!(res.stopped.is_none());
    assert!(res.pdf_path.is_some(), "{}", res.log);
    let names: Vec<String> = res.inputs.as_deref().unwrap_or_default().iter().map(|p| p.replace('\\', "/").to_lowercase()).collect();
    assert!(names.iter().any(|p| p.ends_with("/cap.tex")), "{names:?}");
    assert!(names.iter().any(|p| p.ends_with("/mio.sty")), "{names:?}");
    assert!(!names.iter().any(|p| p.ends_with("article.cls")), "TeX's own files are not inputs: {names:?}");
    assert!(res.started_ms > 0);
    let _ = fs::remove_dir_all(&base);
}

/// After a pass that never finished, its half-written state is gone before
/// the next one starts; the PDF and the build copies survive.
#[test]
fn interrupted_state_is_cleaned_before_the_next_pass() {
    let d = watch_dir("clean");
    for f in ["main.aux", "main.toc", "main.synctex(busy)", "main.tocA", "main.pdf", "main.log", "main.build.tex", "cap.aux", "cap.build.tex"] {
        fs::write(d.join(f), "x").unwrap();
    }
    assert!(interrupted_before(&d, "main"));
    clean_intermediates(&d, "main");
    for gone in ["main.aux", "main.toc", "main.synctex(busy)", "main.tocA", "cap.aux"] {
        assert!(!d.join(gone).exists(), "{gone} should be gone");
    }
    for kept in ["main.pdf", "main.log", "main.build.tex", "cap.build.tex"] {
        assert!(d.join(kept).exists(), "{kept} must stay");
    }
    assert!(!interrupted_before(&d, "main"));
    let _ = fs::remove_dir_all(&d);
}

/// "Compile 10 000 times and all 10 000 must compile and show."
///
/// Every round changes the body (`\typeout{PYXGEN=n}` and the text
/// "GEN n"), alternates between the paused engine and a cold pass, and
/// checks that THIS round's text is what the engine typeset: the log names
/// this generation, the PDF's bytes changed, no engine process is left
/// over and the app's handle count is not creeping up.
///
/// The project folder holds a stale `main.build.tex` on purpose: older
/// versions of Pyx wrote the build copies there, and a leftover one must
/// never be what gets compiled.
///
/// `cargo test --release -- --ignored stress --nocapture`, with
/// `PYX_STRESS_N` rounds (default 1000) and `PYX_STRESS_ENGINE`.
#[test]
#[ignore]
fn stress_every_compile_typesets_its_own_text() {
    let _turn = engine_turn();
    let wanted = std::env::var("PYX_STRESS_ENGINE").ok();
    let Some(engine) = ["pdflatex", "xelatex", "lualatex"]
        .into_iter()
        .find(|e| wanted.as_deref().map(|w| w == *e).unwrap_or(true) && engine_works(e))
    else {
        return;
    };
    let rounds: u32 = std::env::var("PYX_STRESS_N").ok().and_then(|v| v.parse().ok()).unwrap_or(1000);
    let (base, proj, work) = scratch("stress");
    let main = work.join("main.build.tex");
    fs::write(
        proj.join("main.build.tex"),
        "\\documentclass{article}\n\\begin{document}\n\\typeout{PYXGEN=STALE}VIEJO\n\\end{document}\n",
    )
    .unwrap();
    let doc = |n: u32| {
        // Every 25 rounds the preamble changes too: the paused engine
        // must then be thrown away, not used.
        let pre = if n % 25 == 0 { format!("\\newcommand\\ronda{{{n}}}\n") } else { String::new() };
        format!(
            "\\documentclass{{article}}\n{pre}\\begin{{document}}\n\\typeout{{PYXGEN={n}}}\nGEN {n}\\label{{g}} \\ref{{g}}\n\\end{{document}}\n"
        )
    };
    let handles0 = handle_count();
    let t0 = std::time::Instant::now();
    let mut last_pdf: Vec<u8> = Vec::new();
    let mut warmed = 0u32;
    for n in 1..=rounds {
        fs::write(&main, doc(n)).unwrap();
        // Two warm compiles, then one that must run cold, and so on.
        let warm = n % 3 != 0;
        let res = compile(main.to_str().unwrap(), proj.to_str().unwrap(), engine, 1, Some("main".into()), &[], false, warm)
            .unwrap_or_else(|e| panic!("ronda {n}: {e}"));
        let pdf = res.pdf_path.unwrap_or_else(|| panic!("ronda {n}: sin PDF\n{}", res.log));
        assert!(res.log.contains(&format!("PYXGEN={n}\n")) || res.log.contains(&format!("PYXGEN={n}\r")),
            "ronda {n}: el motor compuso otro texto\n{}", res.log);
        assert!(!res.log.contains("PYXGEN=STALE"), "ronda {n}: se compiló la copia vieja del proyecto");
        let bytes = fs::read(&pdf).unwrap();
        assert!(bytes != last_pdf, "ronda {n}: el PDF no cambió");
        last_pdf = bytes;
        if res.log.contains("preámbulo ya cargado") {
            warmed += 1;
        }
        assert_eq!(res.outcome, "pdf", "ronda {n}: {}", res.reason);
        if n % 100 == 0 || n == rounds {
            let grew = handle_count().saturating_sub(handles0);
            assert!(grew < 200, "ronda {n}: {grew} handles más que al empezar");
            println!("ronda {n}/{rounds}: {:.0} ms por compilación, {warmed} en caliente, +{grew} handles",
                t0.elapsed().as_millis() as f64 / n as f64);
        }
    }
    drop_warm();
    assert!(warmed > rounds / 4, "el motor en espera casi no se usó: {warmed} de {rounds}");
    std::thread::sleep(std::time::Duration::from_millis(500));
    assert_eq!(engines_alive(&base), 0, "quedaron motores vivos");
    let _ = fs::remove_dir_all(&base);
}

/// Engine processes whose command line names this scratch folder.
fn engines_alive(dir: &Path) -> usize {
    #[cfg(windows)]
    {
        let marker = dir.file_name().unwrap().to_string_lossy().to_string();
        let mut c = Command::new("powershell");
        c.args([
            "-NoProfile",
            "-Command",
            &format!(
                "@(Get-CimInstance Win32_Process | Where-Object {{ $_.CommandLine -like '*{marker}*' -and $_.Name -notlike 'powershell*' }}).Count"
            ),
        ]);
        crate::quiet(&mut c);
        c.output().ok().and_then(|o| String::from_utf8_lossy(&o.stdout).trim().parse().ok()).unwrap_or(0)
    }
    #[cfg(not(windows))]
    {
        let _ = dir;
        0
    }
}

/// Open handles of this process: a leak of one per compile shows here.
fn handle_count() -> u32 {
    #[cfg(windows)]
    {
        #[link(name = "kernel32")]
        extern "system" {
            fn GetCurrentProcess() -> *mut core::ffi::c_void;
            fn GetProcessHandleCount(process: *mut core::ffi::c_void, count: *mut u32) -> i32;
        }
        let mut n = 0u32;
        unsafe {
            GetProcessHandleCount(GetCurrentProcess(), &mut n);
        }
        n
    }
    #[cfg(not(windows))]
    {
        0
    }
}

/// Every compile ends in a new PDF or in a reason.
mod results;
