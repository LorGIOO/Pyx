//! Cells of an Excel workbook or a CSV, for the document's \hoja and \celda.
//!
//! No Python involved: the compiler asks for the cells a document places and
//! this reads them straight from the file — the values Excel SAVED, formulas
//! included (a workbook keeps each formula's last result). A file is parsed
//! once and kept while its date and size do not change, so a compile after an
//! edit in Excel (and Ctrl+S there) reads the new values, and one without
//! changes costs nothing.
//!
//! .xlsx / .xlsm are zips of XML (the zip crate and quick-xml, both already
//! in Pyx). A CSV is read as Excel shows it: row 1 is the first line, and the
//! Spanish Excel's `;` separator and decimal comma are understood.

use quick_xml::events::Event;
use quick_xml::Reader;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::io::Read;
use std::path::Path;
use std::sync::{Arc, Mutex};

mod xlsx;
pub(crate) use xlsx::*;
mod formulas;
pub(crate) use formulas::*;
mod csv;
pub(crate) use csv::*;
mod addresses;
pub(crate) use addresses::*;
mod anchors;
pub(crate) use anchors::*;

type Grid = HashMap<(u32, u32), Value>; // (row, col) -> value, 1-based

pub(crate) struct Book {
    names: Vec<String>,
    sheets: HashMap<String, Grid>,
    /// Names defined in Excel (Formulas -> Name Manager), lowercase -> "Hoja1!$B$2".
    defined: HashMap<String, String>,
    /// Why a cell has no value (a formula Excel never computed and Pyx could
    /// not either): (sheet, (row, col)) -> message.
    why_empty: HashMap<(String, (u32, u32)), String>,
    /// Formulas without a saved result, until they are worked out.
    pending: HashMap<(String, (u32, u32)), String>,
    /// The number format Excel shows each cell with ("0.000", "h:mm"…),
    /// only for cells whose format is not «General»: sheet -> (row, col) -> code.
    formats: HashMap<String, HashMap<(u32, u32), String>>,
}

/// What a worksheet holds besides its values.
#[derive(Default)]
pub(crate) struct SheetExtra {
    /// Merged areas: (top row, left col, bottom row, right col).
    merges: Vec<(u32, u32, u32, u32)>,
    /// Formulas with no saved result: position -> formula text (no '=').
    formulas: Vec<((u32, u32), String)>,
    /// The style (index into cellXfs) of each cell that has one.
    styles: HashMap<(u32, u32), usize>,
    /// Shared formulas (a formula dragged across cells): si -> (master cell,
    /// formula text), and the cells that use one: (cell, si). Only the first
    /// cell carries the text; the others are «the same, shifted».
    shared_master: HashMap<String, ((u32, u32), String)>,
    shared_uses: Vec<((u32, u32), String)>,
}

/// The UI language, for the messages that end up in the problems panel.
static EN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
pub fn set_english(en: bool) {
    EN.store(en, std::sync::atomic::Ordering::Relaxed);
}
fn tr(es: String, en: String) -> String {
    if EN.load(std::sync::atomic::Ordering::Relaxed) { en } else { es }
}

type Stamp = (u128, u64);
type BookCache = HashMap<String, (Stamp, Arc<Book>)>;
static CACHE: Mutex<Option<BookCache>> = Mutex::new(None);

fn stamp(p: &Path) -> Result<Stamp, String> {
    let m = std::fs::metadata(p).map_err(|_| tr(format!("No existe {}.", p.display()), format!("{} does not exist.", p.display())))?;
    let t = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_nanos()).unwrap_or(0);
    Ok((t, m.len()))
}

fn load(path: &str) -> Result<Arc<Book>, String> {
    let p = Path::new(path);
    let st = stamp(p)?;
    if let Some((s, b)) = CACHE.lock().ok().and_then(|c| c.as_ref().and_then(|m| m.get(path).cloned())) {
        if s == st {
            return Ok(b);
        }
    }
    let ext = p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    let book = match ext.as_str() {
        "xlsx" | "xlsm" => read_xlsx(p)?,
        "csv" | "txt" | "tsv" => read_csv(p)?,
        "xls" => return Err(tr("El formato .xls antiguo no se puede leer: guárdalo como .xlsx desde Excel.".into(), "The old .xls format cannot be read: save it as .xlsx from Excel.".into())),
        "ods" => return Err(tr("Las hojas .ods no se pueden leer: guárdala como .xlsx.".into(), ".ods sheets cannot be read: save it as .xlsx.".into())),
        _ => return Err(tr(format!("{} no es un libro de Excel (.xlsx) ni un .csv.", p.display()), format!("{} is neither an Excel workbook (.xlsx) nor a .csv.", p.display()))),
    };
    let book = Arc::new(book);
    if let Ok(mut c) = CACHE.lock() {
        c.get_or_insert_with(HashMap::new).insert(path.to_string(), (st, book.clone()));
    }
    Ok(book)
}

#[cfg(test)]
mod tests;
