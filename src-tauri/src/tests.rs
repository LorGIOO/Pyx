use super::percent_decode;

/// A notebook gives its code cells, in order and joined as Jupyter splits
/// them into lines — never its markdown, its outputs or its metadata.
#[test]
fn notebook_gives_only_its_code_cells() {
    let nb = r##"{
      "nbformat": 4, "nbformat_minor": 5, "metadata": {"kernelspec": {"name": "python3"}},
      "cells": [
        {"cell_type": "markdown", "id": "m1", "source": ["# Título"]},
        {"cell_type": "code", "id": "a1", "source": ["import numpy as np\n", "L = 6.0"],
         "outputs": [{"output_type": "display_data", "data": {"image/png": "iVBORw0KGgo="}}],
         "execution_count": 1, "metadata": {}},
        {"cell_type": "code", "source": "q = L * 2", "outputs": []}
      ]
    }"##;
    let cells = super::notebook_code_cells(nb.as_bytes(), "calculo.ipynb").unwrap();
    assert_eq!(cells.len(), 2);
    assert_eq!(cells[0].id.as_deref(), Some("a1"));
    assert_eq!(cells[0].source, "import numpy as np\nL = 6.0");
    assert_eq!(cells[1].id, None);
    assert_eq!(cells[1].source, "q = L * 2");
    assert!(super::notebook_code_cells(b"{\"nbformat\": 3, \"worksheets\": []}", "viejo.ipynb").is_err());
    assert!(super::notebook_code_cells(b"no es json", "roto.ipynb").is_err());
}

/// The new content replaces the old one, the permissions survive, and no
/// temporary file is left beside the document.
#[test]
fn write_atomic_replaces_and_leaves_nothing_behind() {
    let dir = std::env::temp_dir().join(format!("pyx-atomic-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let f = dir.join("doc.tex");
    std::fs::write(&f, "viejo contenido, más largo que el nuevo").unwrap();
    super::write_atomic(&f, "nuevo".as_bytes()).unwrap();
    assert_eq!(std::fs::read_to_string(&f).unwrap(), "nuevo");
    super::write_atomic(&dir.join("nuevo.tex"), b"x").unwrap();
    let mut names: Vec<String> = std::fs::read_dir(&dir)
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().to_string())
        .collect();
    names.sort();
    assert_eq!(names, vec!["doc.tex".to_string(), "nuevo.tex".to_string()]);
    let _ = std::fs::remove_dir_all(&dir);
}

/// Renaming never lands on another file: the destination survives and the
/// source stays where it was. A change of case only is the same file
/// under a new spelling, and goes through.
#[test]
fn rename_refuses_an_existing_destination_but_allows_a_case_change() {
    let dir = std::env::temp_dir().join(format!("pyx-rename-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let a = dir.join("borrador.tex");
    let b = dir.join("capitulo.tex");
    std::fs::write(&a, "borrador").unwrap();
    std::fs::write(&b, "capitulo").unwrap();

    let err = super::rename_guarded(&a, &b).unwrap_err();
    assert!(err.contains("capitulo.tex"), "{err}");
    assert_eq!(std::fs::read_to_string(&a).unwrap(), "borrador");
    assert_eq!(std::fs::read_to_string(&b).unwrap(), "capitulo");

    // A free name: an ordinary rename.
    let c = dir.join("nuevo.tex");
    super::rename_guarded(&a, &c).unwrap();
    assert!(!a.exists());
    assert_eq!(std::fs::read_to_string(&c).unwrap(), "borrador");

    // Case only. On a case-insensitive volume the destination "exists"
    // (it is the source); on a case-sensitive one it is simply free.
    let upper = dir.join("Nuevo.tex");
    super::rename_guarded(&c, &upper).unwrap();
    let names: Vec<String> = std::fs::read_dir(&dir)
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().to_string())
        .collect();
    assert!(names.contains(&"Nuevo.tex".to_string()), "{names:?}");
    assert!(!names.contains(&"nuevo.tex".to_string()), "{names:?}");
    assert_eq!(std::fs::read_to_string(&upper).unwrap(), "borrador");

    // A folder onto an existing folder is refused too, and a source that
    // is gone says so.
    let d1 = dir.join("figs");
    let d2 = dir.join("datos");
    std::fs::create_dir_all(&d1).unwrap();
    std::fs::create_dir_all(&d2).unwrap();
    std::fs::write(d2.join("x.csv"), "1").unwrap();
    assert!(super::rename_guarded(&d1, &d2).is_err());
    assert!(d2.join("x.csv").exists());
    assert!(super::rename_guarded(&dir.join("no-existe.tex"), &dir.join("z.tex")).is_err());
    let _ = std::fs::remove_dir_all(&dir);
}

/// The search reads a Latin-1 / Windows-1252 file as the editor does, not
/// as U+FFFD; UTF-8 stays UTF-8 and loses its BOM.
#[test]
fn decode_text_reads_utf8_and_windows_1252() {
    assert_eq!(super::decode_text("sección €".as_bytes().to_vec()), "sección €");
    assert_eq!(super::decode_text(b"\xEF\xBB\xBFhola".to_vec()), "hola");
    // "sección" + euro + curly quotes, in Windows-1252.
    assert_eq!(super::decode_text(b"secci\xF3n \x80 \x93a\x94".to_vec()), "sección € “a”");
    // The bytes the code page leaves undefined still decode to something
    // (and never panic).
    assert_eq!(super::decode_text(vec![0x81, 0xFF]).chars().count(), 2);
}

/// Two writes of one file at the same time never share a temporary: each
/// call gets its own name, concurrent writers all succeed, the file ends
/// up as exactly ONE of the versions, and nothing is left behind.
#[test]
fn write_atomic_uses_a_unique_temporary_per_call() {
    let dir = std::env::temp_dir().join(format!("pyx-atomic-uniq-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let name = std::ffi::OsStr::new("doc.tex");
    let a = super::atomic_tmp_path(&dir, name);
    let b = super::atomic_tmp_path(&dir, name);
    assert_ne!(a, b);
    assert_eq!(a.parent(), Some(dir.as_path()));
    assert!(a.file_name().unwrap().to_string_lossy().starts_with(".doc.tex.pyx-"));

    let f = dir.join("doc.tex");
    std::fs::write(&f, "inicial").unwrap();
    // Long, distinct contents: an interleaved write would show.
    let versions: Vec<String> = (0..8).map(|i| format!("{i}").repeat(200_000)).collect();
    let handles: Vec<_> = versions
        .iter()
        .cloned()
        .map(|v| {
            let f = f.clone();
            std::thread::spawn(move || super::write_atomic(&f, v.as_bytes()))
        })
        .collect();
    for h in handles {
        h.join().unwrap().unwrap();
    }
    let got = std::fs::read_to_string(&f).unwrap();
    assert!(versions.contains(&got), "the file is a mix of two writes");
    let names: Vec<String> = std::fs::read_dir(&dir)
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().to_string())
        .collect();
    assert_eq!(names, vec!["doc.tex".to_string()], "temporaries left behind");
    let _ = std::fs::remove_dir_all(&dir);
}

/// The recycle bin really takes a file and a folder. Ignored by default:
/// it leaves two small items in the machine's recycle bin on every run
/// (`cargo test -- --ignored recycle_bin`).
#[cfg(windows)]
#[test]
#[ignore]
fn recycle_bin_takes_files_and_folders() {
    let dir = std::env::temp_dir().join(format!("pyx-papelera-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("carpeta, con coma")).unwrap();
    let f = dir.join("prueba de Pyx, con coma.txt");
    std::fs::write(&f, "se puede borrar").unwrap();
    std::fs::write(dir.join("carpeta, con coma").join("dentro.txt"), "x").unwrap();
    super::move_to_recycle_bin(&f).unwrap();
    assert!(!f.exists());
    super::move_to_recycle_bin(&dir.join("carpeta, con coma")).unwrap();
    assert!(!dir.join("carpeta, con coma").exists());
    // Gone already: an error, not a panic.
    assert!(super::move_to_recycle_bin(&f).is_err());
    let _ = std::fs::remove_dir_all(&dir);
}

/// A read-only document is refused with the system's error, keeps its
/// content, and no temporary is left beside it.
#[test]
fn write_atomic_refuses_a_read_only_file_and_leaves_no_litter() {
    let dir = std::env::temp_dir().join(format!("pyx-atomic-ro-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let f = dir.join("protegido.tex");
    std::fs::write(&f, "original").unwrap();
    let mut perm = std::fs::metadata(&f).unwrap().permissions();
    perm.set_readonly(true);
    std::fs::set_permissions(&f, perm).unwrap();

    let res = super::write_atomic(&f, b"nuevo");
    // (A privileged user on Unix can write a read-only file: then the
    // write simply succeeds, which is also what a plain write does.)
    if res.is_err() {
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "original");
    }
    let names: Vec<String> = std::fs::read_dir(&dir)
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().to_string())
        .collect();
    assert_eq!(names, vec!["protegido.tex".to_string()], "temporaries left behind");

    let mut perm = std::fs::metadata(&f).unwrap().permissions();
    #[allow(clippy::permissions_set_readonly_false)]
    perm.set_readonly(false);
    std::fs::set_permissions(&f, perm).unwrap();
    let _ = std::fs::remove_dir_all(&dir);
}

/// The frontend sends `encodeURIComponent(path)`: accents, spaces and a
/// Windows drive must come back exactly, and a stray `%` must survive.
#[test]
fn percent_decode_round_trips_encode_uri_component() {
    assert_eq!(
        percent_decode("E%3A%5C1.%20ULL%5C_Pre%C3%A1mbulo.pltx"),
        r"E:\1. ULL\_Preámbulo.pltx"
    );
    assert_eq!(percent_decode("100%"), "100%");
    assert_eq!(percent_decode("a%zzb"), "a%zzb");
    assert_eq!(percent_decode(""), "");
}

/// QAFUN-5 · a working directory past MAX_PATH used to reach the log as
/// "os error 267" and explain nothing. The message has to name the cause,
/// the limit and the folder, and it must not swallow ordinary failures.
#[cfg(windows)]
#[test]
fn spawn_error_explains_a_too_long_working_directory() {
    use std::io::{Error, ErrorKind};
    use std::path::Path;

    let dir = Path::new(r"C:\a\very\deep\folder");
    let long = Error::from_raw_os_error(267);
    let msg = super::spawn_error("xelatex", Some(dir), &long);
    assert!(msg.contains("260"), "{msg}");
    assert!(msg.contains("xelatex"), "{msg}");
    assert!(msg.contains(r"C:\a\very\deep\folder"), "{msg}");
    assert!(!msg.contains("267"), "the raw code must not be the message: {msg}");

    // Anything else keeps the engine's own words.
    let other = Error::new(ErrorKind::NotFound, "no such file");
    let msg = super::spawn_error("xelatex", Some(dir), &other);
    assert!(msg.contains("no such file"), "{msg}");
    assert!(!msg.contains("260"), "{msg}");
}
