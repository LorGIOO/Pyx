//! A PDF nobody is writing: the copy the viewer reads and the one opened outside.

use super::*;

// ---------------------------------------------------------------------------
// A PDF nobody is writing
// ---------------------------------------------------------------------------
//
// TeXstudio's rule, and the reason it never says "done" over an old PDF: the
// compile produced a PDF, or it says why not.
//
// Two things broke that here.
//
// The engine writes `<job>.pdf` in place. If another program holds that file
// open — and Pyx's own "open in the external application" handed exactly that
// file to Acrobat, which locks what it shows — the engine cannot write it,
// says so in a line of a log nobody reads, and the compile ended as "done"
// with the PDF of an hour ago. So the previous PDF is MOVED out of the way
// before the engine starts: a move that fails is a locked file, known and
// reported before any time is spent compiling, and a PDF that exists
// afterwards was written by this run, whatever its timestamp says.
//
// And the viewer read `<job>.pdf` while the NEXT compile could already be
// writing it. So every good PDF is copied, once, to a file that is never
// written again; the viewers (the pane, the detached window, the external
// application) read the copy.

/// Folder of the working directory that holds the viewers' copies.
pub(crate) const VIEW_DIR: &str = "_pyxview";

/// Job PDF (normalised path) -> its newest copy.
pub(crate) static VIEW_COPY: std::sync::Mutex<Option<std::collections::HashMap<String, PathBuf>>> = std::sync::Mutex::new(None);
/// Job PDF (normalised path) -> the copy an external application was given.
pub(crate) static EXTERNAL_COPY: std::sync::Mutex<Option<std::collections::HashMap<String, PathBuf>>> =
    std::sync::Mutex::new(None);
pub(crate) static COPY_IDS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

pub(crate) fn pdf_key(pdf: &Path) -> String {
    pdf.to_string_lossy().replace('/', "\\").to_lowercase()
}

pub(crate) fn parked_path(pdf: &Path) -> Option<PathBuf> {
    let stem = pdf.file_stem()?.to_string_lossy().to_string();
    Some(pdf.parent()?.join(VIEW_DIR).join(format!("{stem}.anterior.pdf")))
}

/// The previous PDF, moved aside for the length of a compile. Dropped without
/// `keep_new`, it goes back where it was: on every way out of a compile the
/// document still has the last PDF that was good.
pub(crate) struct ParkedPdf {
    pub(crate) pdf: PathBuf,
    pub(crate) parked: PathBuf,
    pub(crate) settled: bool,
}

impl ParkedPdf {
    /// Err: the PDF could not be moved — some other program has it open.
    pub(crate) fn park(pdf: &Path) -> Result<ParkedPdf, String> {
        let parked = parked_path(pdf).ok_or("El PDF no tiene carpeta contenedora")?;
        if let Some(d) = parked.parent() {
            let _ = std::fs::create_dir_all(d);
        }
        // A compile that died after parking (Pyx was killed mid-compile): the
        // last good PDF is still the parked one.
        if !pdf.exists() && parked.exists() {
            let _ = std::fs::rename(&parked, pdf);
        }
        if pdf.exists() {
            let _ = std::fs::remove_file(&parked);
            if let Err(e) = std::fs::rename(pdf, &parked) {
                return Err(format!(
                    "El PDF anterior no se puede sustituir ({e}): lo tiene abierto otro programa \
                     (un lector de PDF, un antivirus, una copia en la nube). Ciérralo y vuelve a \
                     compilar.\n{}",
                    pdf.display()
                ));
            }
        }
        Ok(ParkedPdf { pdf: pdf.to_path_buf(), parked, settled: false })
    }
    /// This run wrote a good PDF: the previous one is no longer needed.
    pub(crate) fn keep_new(&mut self) {
        let _ = std::fs::remove_file(&self.parked);
        self.settled = true;
    }
}

impl Drop for ParkedPdf {
    fn drop(&mut self) {
        if self.settled {
            return;
        }
        // Whatever this run left (nothing, or a file cut short) goes; the
        // previous PDF comes back.
        if self.parked.exists() {
            let _ = std::fs::remove_file(&self.pdf);
            let _ = std::fs::rename(&self.parked, &self.pdf);
        }
    }
}

/// Copy a finished PDF to a file that is never written again, and forget the
/// older copies. None when it could not be copied (the viewer then reads the
/// job's PDF itself, as it always did).
pub(crate) fn snapshot_pdf(pdf: &Path, out_dir: &Path, job: &str) -> Option<PdfInfo> {
    let dir = out_dir.join(VIEW_DIR);
    std::fs::create_dir_all(&dir).ok()?;
    let id = COPY_IDS.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let name = format!("{job}.{:013}-{id}.pdf", now_ms());
    let dest = dir.join(&name);
    // A HARD LINK, not a copy: the same bytes under a second name, which
    // costs no disk space. It is safe because the engine never writes into
    // an existing PDF — the previous one is moved aside before every run
    // (ParkedPdf), so `<job>.pdf` is always a NEW file and this name keeps
    // the version it was made from. A copy only where links are impossible
    // (a FAT drive).
    if std::fs::hard_link(pdf, &dest).is_err() {
        let tmp = dir.join(format!("{name}.tmp"));
        if std::fs::copy(pdf, &tmp).is_err() || std::fs::rename(&tmp, &dest).is_err() {
            let _ = std::fs::remove_file(&tmp);
            return None;
        }
    }
    let meta = std::fs::metadata(&dest).ok()?;
    if let Ok(mut g) = VIEW_COPY.lock() {
        g.get_or_insert_with(Default::default).insert(pdf_key(pdf), dest.clone());
    }
    // Keep this one and the one before it (a viewer may still be reading it);
    // a copy that cannot be deleted is one somebody has open — next time.
    // The one before is the previous PDF's only remaining name, so it is the
    // only extra space this costs, and only until the next compile.
    let prefix = format!("{job}.");
    let mut old: Vec<String> = std::fs::read_dir(&dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().to_string())
        .filter(|n| {
            n.strip_prefix(&prefix)
                .and_then(|r| r.strip_suffix(".pdf"))
                .map(|mid| mid.len() > 13 && mid.as_bytes()[..13].iter().all(|b| b.is_ascii_digit()))
                .unwrap_or(false)
        })
        .collect();
    old.sort();
    for n in old.iter().rev().skip(2) {
        let _ = std::fs::remove_file(dir.join(n));
    }
    // An external application was given a copy of this PDF: bring it up to
    // date (a reader that reloads by itself then follows the compiles).
    let ext = EXTERNAL_COPY.lock().ok().and_then(|g| g.as_ref().and_then(|m| m.get(&pdf_key(pdf)).cloned()));
    if let Some(ext) = ext {
        let _ = std::fs::copy(&dest, &ext);
    }
    Some(PdfInfo {
        path: dest.to_string_lossy().to_string(),
        size: meta.len(),
        mtime: meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0),
    })
}

/// The file a viewer should READ for `pdf` (a job's PDF): its newest copy when
/// there is one, else the PDF itself — and, while a compile has it moved
/// aside, the moved file.
pub fn pdf_source(pdf: &str) -> PathBuf {
    let p = Path::new(pdf);
    let copy = VIEW_COPY.lock().ok().and_then(|g| g.as_ref().and_then(|m| m.get(&pdf_key(p)).cloned()));
    if let Some(c) = copy.filter(|c| c.exists()) {
        return c;
    }
    if !p.exists() {
        if let Some(parked) = parked_path(p).filter(|q| q.exists()) {
            return parked;
        }
    }
    p.to_path_buf()
}

/// A copy of `pdf` for an external application to open — never the engine's
/// own file, which a reader that locks what it shows (Acrobat) would make
/// impossible to compile again. The copy is refreshed after every compile.
pub fn external_pdf(pdf: &str) -> Result<String, String> {
    let p = Path::new(pdf);
    let src = pdf_source(pdf);
    // Only a job's PDF (one inside a working directory) is copied; any other
    // PDF — one opened from the file tree — is the user's own file.
    let Some(parent) = p.parent().filter(|d| crate::workspace::in_cache(d)) else {
        return Ok(pdf.to_string());
    };
    let dir = parent.join(VIEW_DIR).join("ext");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let name = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "documento.pdf".into());
    let stem = name.strip_suffix(".pdf").unwrap_or(&name).to_string();
    // The usual name; if a reader has THAT one locked from an earlier time, a
    // numbered one.
    for k in 0..20 {
        let dest = dir.join(if k == 0 { format!("{stem}.pdf") } else { format!("{stem} ({k}).pdf") });
        if std::fs::copy(&src, &dest).is_ok() {
            if let Ok(mut g) = EXTERNAL_COPY.lock() {
                g.get_or_insert_with(Default::default).insert(pdf_key(p), dest.clone());
            }
            return Ok(dest.to_string_lossy().to_string());
        }
    }
    Err("No se pudo preparar una copia del PDF para la aplicación externa.".into())
}

/// After the last pass: is there a new, complete PDF? If so the previous one
/// goes and the viewers get their copy; if not, the previous one comes back.
pub(crate) fn settle_pdf(
    park: &mut ParkedPdf,
    out_dir: &Path,
    job: &str,
    engine: &str,
    log: &mut String,
) -> (bool, Option<PdfInfo>) {
    let pdf = park.pdf.clone();
    let written = pdf.exists();
    // …and COMPLETE. A truncated file is not this run's PDF: it is removed, so
    // it can neither be shown nor packed into the .pltx on the next save, and
    // the viewer keeps the last good one. The log says why, in words.
    let fresh = written && pdf_complete(&pdf);
    if written && !fresh {
        let _ = std::fs::remove_file(&pdf);
        log.push_str("===== Pyx: el PDF no se completó =====\n");
        log.push_str(&format!(
            "El motor ({engine}) se detuvo mientras escribía el PDF; se mantiene el anterior.\n"
        ));
        let missing = missing_images(log);
        if !missing.is_empty() {
            log.push_str(&format!(
                "Imágenes que no se encuentran: {}.\n\
                 Con xelatex una imagen que falta impide generar el PDF: \
                 comprueba la ruta y la carpeta de \\graphicspath.\n",
                missing.join(", ")
            ));
        }
    }
    if !fresh {
        return (false, None); // `park` puts the previous PDF back when dropped
    }
    park.keep_new();
    (true, snapshot_pdf(&pdf, out_dir, job))
}
