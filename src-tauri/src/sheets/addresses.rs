//! Cell and range addresses (A1, B2:C5, named ranges).

use super::*;

/* ---------------- addresses ---------------- */

/// "Hoja 2!B2:D5" -> (Some("Hoja 2"), (2,2), (5,4)); "E4" -> (None, (4,5), (4,5)).
pub(crate) fn parse_ref(r: &str) -> Result<(Option<String>, Pos, Pos), String> {
    let r = r.trim();
    let (sheet, cells) = match r.rfind('!') {
        Some(i) => (Some(r[..i].trim().trim_matches('\'').to_string()), &r[i + 1..]),
        None => (None, r),
    };
    let cells = cells.replace('$', "");
    let bad = || tr(format!("«{r}» no es una dirección de Excel (E4, E4:F8, Hoja2!B2:D5) ni un nombre definido en el libro."), format!("“{r}” is not an Excel address (E4, E4:F8, Sheet2!B2:D5) nor a name defined in the workbook."));
    let mut parts = cells.split(':');
    let a = cell_pos(parts.next().unwrap_or("").trim()).ok_or_else(bad)?;
    let b = match parts.next() {
        Some(x) => cell_pos(x.trim()).ok_or_else(bad)?,
        None => a,
    };
    if parts.next().is_some() {
        return Err(bad());
    }
    Ok((sheet, (a.0.min(b.0), a.1.min(b.1)), (a.0.max(b.0), a.1.max(b.1))))
}

#[derive(Serialize)]
pub struct Cells {
    pub ok: bool,
    /// Rows of values (one row for a single cell or a row range).
    pub grid: Vec<Vec<Value>>,
    /// The number format Excel shows each cell with, or null («General»).
    pub formats: Vec<Vec<Option<String>>>,
    pub error: String,
}

/// The values at `refs` of `path`, sheet `sheet` by default (the first one
/// when empty). An error that concerns the whole file (missing, unreadable)
/// is the Err; one that concerns one address is that address's `error`.
pub fn values(path: &str, sheet: Option<String>, refs: &[String]) -> Result<Vec<Cells>, String> {
    let book = load(path)?;
    let default = sheet.filter(|s| !s.is_empty());
    Ok(refs
        .iter()
        .map(|r| {
            let fail = |e: String| Cells { ok: false, grid: vec![], formats: vec![], error: e };
            // An address, or else a name defined in the workbook.
            let parsed = parse_ref(r).or_else(|e| match book.defined.get(&r.trim().to_lowercase()) {
                Some(target) => parse_ref(target),
                None => Err(e),
            });
            let (s, (r1, c1), (r2, c2)) = match parsed {
                Ok(x) => x,
                Err(e) => return fail(e),
            };
            let name = s.or_else(|| default.clone()).unwrap_or_else(|| book.names.first().cloned().unwrap_or_default());
            let Some(grid) = book.sheets.get(&name) else {
                return fail(tr(format!("No hay ninguna hoja «{name}». Hojas: {}.", book.names.join(", ")), format!("There is no sheet “{name}”. Sheets: {}.", book.names.join(", "))));
            };
            if (r2 - r1 + 1) as u64 * (c2 - c1 + 1) as u64 > 200_000 {
                return fail(tr(format!("El rango {r} es demasiado grande."), format!("The range {r} is too large.")));
            }
            // Formulas Pyx could not work out: their cells show the error, and
            // the reason travels with the value (a warning, not a failure).
            let why: Vec<String> = (r1..=r2)
                .flat_map(|row| (c1..=c2).map(move |col| (row, col)))
                .filter_map(|pos| book.why_empty.get(&(name.clone(), pos)).cloned())
                .take(3)
                .collect();
            let rows = (r1..=r2).map(|row| (c1..=c2).map(|col| grid.get(&(row, col)).cloned().unwrap_or(Value::Null)).collect()).collect();
            let fm = book.formats.get(&name);
            let formats = (r1..=r2).map(|row| (c1..=c2).map(|col| fm.and_then(|m| m.get(&(row, col)).cloned())).collect()).collect();
            Cells { ok: true, grid: rows, formats, error: why.join(" · ") }
        })
        .collect())
}

/// The sheet names of a workbook, in order (a CSV has one, unnamed).
pub fn sheet_names(path: &str) -> Result<Vec<String>, String> {
    Ok(load(path)?.names.clone())
}
