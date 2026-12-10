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

type Grid = HashMap<(u32, u32), Value>; // (row, col) -> value, 1-based

struct Book {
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
struct SheetExtra {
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

/* ---------------- .xlsx ---------------- */

fn zip_text(z: &mut zip::ZipArchive<std::fs::File>, name: &str) -> Option<String> {
    let mut f = z.by_name(name).ok()?;
    let mut s = String::new();
    f.read_to_string(&mut s).ok()?;
    Some(s)
}

fn entity(name: &[u8]) -> String {
    match name {
        b"amp" => "&".into(),
        b"lt" => "<".into(),
        b"gt" => ">".into(),
        b"quot" => "\"".into(),
        b"apos" => "'".into(),
        n if n.first() == Some(&b'#') => {
            let s = String::from_utf8_lossy(&n[1..]).to_string();
            let code = if let Some(h) = s.strip_prefix('x').or_else(|| s.strip_prefix('X')) {
                u32::from_str_radix(h, 16).ok()
            } else {
                s.parse::<u32>().ok()
            };
            code.and_then(char::from_u32).map(|c| c.to_string()).unwrap_or_default()
        }
        _ => String::new(),
    }
}

fn attr(e: &quick_xml::events::BytesStart, key: &[u8]) -> Option<String> {
    e.attributes().flatten().find(|a| a.key.as_ref() == key || a.key.local_name().as_ref() == key).map(|a| {
        let raw = String::from_utf8_lossy(&a.value).to_string();
        raw.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&")
    })
}

fn shared_strings(xml: &str) -> Vec<String> {
    let mut r = Reader::from_str(xml);
    let mut out = Vec::new();
    let (mut cur, mut in_t, mut in_si, mut in_ph) = (String::new(), false, false, false);
    loop {
        match r.read_event() {
            Ok(Event::Start(e)) => match e.local_name().as_ref() {
                b"si" => { in_si = true; cur.clear(); }
                b"t" if in_si && !in_ph => in_t = true,
                b"rPh" => in_ph = true, // phonetic guide: not part of the text
                _ => {}
            },
            Ok(Event::End(e)) => match e.local_name().as_ref() {
                b"si" => { in_si = false; out.push(std::mem::take(&mut cur)); }
                b"t" => in_t = false,
                b"rPh" => in_ph = false,
                _ => {}
            },
            Ok(Event::Empty(e)) if e.local_name().as_ref() == b"si" => out.push(String::new()),
            Ok(Event::Text(t)) if in_t => cur.push_str(&String::from_utf8_lossy(&t)),
            Ok(Event::GeneralRef(g)) if in_t => cur.push_str(&entity(&g)),
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    out
}

fn cell_pos(r: &str) -> Option<(u32, u32)> {
    let letters: String = r.chars().take_while(|c| c.is_ascii_alphabetic()).collect();
    let digits = &r[letters.len()..];
    if letters.is_empty() || digits.is_empty() {
        return None;
    }
    let mut col = 0u32;
    for ch in letters.to_ascii_uppercase().chars() {
        col = col * 26 + (ch as u32 - 64);
    }
    Some((digits.parse().ok()?, col))
}

fn number(s: &str) -> Value {
    s.trim().parse::<f64>().ok().and_then(serde_json::Number::from_f64).map(Value::Number).unwrap_or_else(|| Value::String(s.to_string()))
}

fn sheet_cells(xml: &str, strings: &[String]) -> (Grid, SheetExtra) {
    let mut r = Reader::from_str(xml);
    let mut g = Grid::new();
    let mut extra = SheetExtra::default();
    let (mut pos, mut kind, mut text, mut formula) = (None::<(u32, u32)>, String::new(), String::new(), String::new());
    let (mut in_v, mut in_t, mut in_f) = (false, false, false);
    // the <f t="shared" si="…"> of the cell being read
    let mut shared_si: Option<String> = None;
    // A <row> or <c> without its r="…" (some programs leave them out): the
    // next row / the next column, as Excel reads them.
    let (mut row_no, mut col_no) = (0u32, 0u32);
    let open_cell = |e: &quick_xml::events::BytesStart, row_no: u32, col_no: &mut u32| -> Option<(u32, u32)> {
        let p = attr(e, b"r").and_then(|s| cell_pos(&s)).unwrap_or((row_no.max(1), *col_no + 1));
        *col_no = p.1;
        Some(p)
    };
    loop {
        match r.read_event() {
            Ok(Event::Start(e)) => match e.local_name().as_ref() {
                b"row" => {
                    row_no = attr(&e, b"r").and_then(|s| s.parse().ok()).unwrap_or(row_no + 1);
                    col_no = 0;
                }
                b"c" => {
                    pos = open_cell(&e, row_no, &mut col_no);
                    if let (Some(p), Some(st)) = (pos, attr(&e, b"s").and_then(|v| v.parse::<usize>().ok())) {
                        if st > 0 {
                            extra.styles.insert(p, st);
                        }
                    }
                    kind = attr(&e, b"t").unwrap_or_default();
                    text.clear();
                    formula.clear();
                    shared_si = None;
                }
                b"v" => in_v = true,
                b"t" => in_t = true,
                b"f" => {
                    in_f = true;
                    shared_si = (attr(&e, b"t").as_deref() == Some("shared")).then(|| attr(&e, b"si")).flatten();
                }
                _ => {}
            },
            Ok(Event::Empty(e)) => match e.local_name().as_ref() {
                b"row" => {
                    row_no = attr(&e, b"r").and_then(|s| s.parse().ok()).unwrap_or(row_no + 1);
                    col_no = 0;
                }
                b"c" => {
                    let _ = open_cell(&e, row_no, &mut col_no);
                }
                b"f" => {
                    if attr(&e, b"t").as_deref() == Some("shared") {
                        shared_si = attr(&e, b"si");
                    }
                }
                b"mergeCell" => {
                    if let Some(rf) = attr(&e, b"ref") {
                        let mut it = rf.split(':');
                        if let (Some(a), Some(b)) = (it.next().and_then(cell_pos), it.next().and_then(cell_pos)) {
                            extra.merges.push((a.0.min(b.0), a.1.min(b.1), a.0.max(b.0), a.1.max(b.1)));
                        }
                    }
                }
                _ => {}
            },
            Ok(Event::End(e)) => match e.local_name().as_ref() {
                b"v" => in_v = false,
                b"t" => in_t = false,
                b"f" => in_f = false,
                b"c" => {
                    if let Some(p) = pos.take() {
                        let v = match kind.as_str() {
                            "s" => text.trim().parse::<usize>().ok().and_then(|i| strings.get(i)).map(|s| Value::String(s.clone())),
                            "b" => Some(Value::Bool(text.trim() == "1")),
                            "str" | "inlineStr" | "e" => Some(Value::String(text.clone())),
                            _ if text.trim().is_empty() => None,
                            _ => Some(number(&text)),
                        };
                        if let Some(si) = shared_si.take() {
                            if !formula.trim().is_empty() {
                                extra.shared_master.insert(si.clone(), (p, formula.trim().to_string()));
                            }
                            extra.shared_uses.push((p, si));
                        }
                        match v {
                            Some(v) if v != Value::String(String::new()) => {
                                g.insert(p, v);
                            }
                            // A formula whose result was never saved.
                            _ if !formula.trim().is_empty() => extra.formulas.push((p, formula.trim().to_string())),
                            _ => {}
                        }
                    }
                }
                _ => {}
            },
            Ok(Event::Text(t)) if in_f => formula.push_str(&String::from_utf8_lossy(&t)),
            Ok(Event::GeneralRef(gr)) if in_f => formula.push_str(&entity(&gr)),
            Ok(Event::Text(t)) if in_v || in_t => text.push_str(&String::from_utf8_lossy(&t)),
            Ok(Event::GeneralRef(gr)) if in_v || in_t => text.push_str(&entity(&gr)),
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    (g, extra)
}

/// A merged area shows the value of its top-left cell in every cell of it:
/// `\celda{D18}` on a cell merged with C18 reads C18.
fn spread_merges(g: &mut Grid, merges: &[(u32, u32, u32, u32)]) {
    for &(r1, c1, r2, c2) in merges {
        let Some(v) = g.get(&(r1, c1)).cloned() else { continue };
        if (r2 - r1 + 1) as u64 * (c2 - c1 + 1) as u64 > 100_000 {
            continue;
        }
        for r in r1..=r2 {
            for c in c1..=c2 {
                g.entry((r, c)).or_insert_with(|| v.clone());
            }
        }
    }
}

/* ---------------- formulas without a saved result ----------------
 * Excel saves each formula's last result next to it, and that is what Pyx
 * reads. A workbook written by another program may carry the formula alone;
 * then the usual ones are worked out here: + - * / ^ & and %, parentheses,
 * references and ranges (of any sheet) and SUM, AVERAGE, MIN, MAX, COUNT,
 * PRODUCT, ROUND, ROUNDUP, ROUNDDOWN, ABS, SQRT, POWER, PI, EXP, LN, LOG10,
 * INT, IF. Anything else says so instead of leaving the cell blank. */
#[derive(Clone, Debug)]
enum Fv {
    N(f64),
    S(String),
    B(bool),
    L(Vec<Fv>),
}

fn fv_num(v: &Fv) -> Result<f64, String> {
    match v {
        Fv::N(n) => Ok(*n),
        Fv::B(b) => Ok(if *b { 1.0 } else { 0.0 }),
        Fv::S(s) if s.trim().is_empty() => Ok(0.0),
        Fv::S(s) => s.trim().replace(',', ".").parse().map_err(|_| format!("«{s}» no es un número")),
        Fv::L(l) => l.first().map(fv_num).unwrap_or(Ok(0.0)),
    }
}

fn flat(v: &Fv, out: &mut Vec<f64>) {
    match v {
        Fv::L(l) => l.iter().for_each(|x| flat(x, out)),
        Fv::N(n) => out.push(*n),
        Fv::B(b) => out.push(if *b { 1.0 } else { 0.0 }),
        Fv::S(_) => {}
    }
}

struct Eval<'a> {
    book: &'a Book,
    sheet: String,
    t: Vec<char>,
    i: usize,
    depth: u32,
}

impl<'a> Eval<'a> {
    fn ws(&mut self) {
        while self.i < self.t.len() && self.t[self.i].is_whitespace() {
            self.i += 1;
        }
    }
    fn peek(&mut self) -> Option<char> {
        self.ws();
        self.t.get(self.i).copied()
    }
    fn eat(&mut self, c: char) -> bool {
        if self.peek() == Some(c) {
            self.i += 1;
            true
        } else {
            false
        }
    }
    fn cell(&self, sheet: &str, p: (u32, u32)) -> Result<Fv, String> {
        if let Some(v) = self.book.sheets.get(sheet).and_then(|g| g.get(&p)) {
            return Ok(match v {
                Value::Number(n) => Fv::N(n.as_f64().unwrap_or(0.0)),
                Value::Bool(b) => Fv::B(*b),
                Value::String(s) => Fv::S(s.clone()),
                _ => Fv::S(String::new()),
            });
        }
        // Another formula without a result: work it out too.
        if self.depth < 40 {
            if let Some(f) = self.book.pending.get(&(sheet.to_string(), p)) {
                return eval_formula(self.book, sheet, f, self.depth + 1);
            }
        }
        Ok(Fv::S(String::new()))
    }
    fn expr(&mut self) -> Result<Fv, String> {
        let a = self.concat()?;
        for op in ["<>", ">=", "<=", "=", "<", ">"] {
            self.ws();
            let s: String = self.t[self.i..].iter().take(op.len()).collect();
            if s == op {
                self.i += op.len();
                let b = self.concat()?;
                // texts compare as texts (case-insensitive, as in Excel)
                let is_txt = |v: &Fv| matches!(v, Fv::S(s) if !s.trim().is_empty() && s.trim().replace(',', ".").parse::<f64>().is_err());
                if is_txt(&a) || is_txt(&b) {
                    let (x, y) = (fv_text(&a).to_lowercase(), fv_text(&b).to_lowercase());
                    return Ok(Fv::B(match op { "<>" => x != y, ">=" => x >= y, "<=" => x <= y, "=" => x == y, "<" => x < y, _ => x > y }));
                }
                let (x, y) = (fv_num(&a).unwrap_or(f64::NAN), fv_num(&b).unwrap_or(f64::NAN));
                return Ok(Fv::B(match op {
                    "<>" => x != y,
                    ">=" => x >= y,
                    "<=" => x <= y,
                    "=" => x == y,
                    "<" => x < y,
                    _ => x > y,
                }));
            }
        }
        Ok(a)
    }
    fn concat(&mut self) -> Result<Fv, String> {
        let mut a = self.add()?;
        while self.eat('&') {
            let b = self.add()?;
            a = Fv::S(fv_text(&a) + &fv_text(&b));
        }
        Ok(a)
    }
    fn add(&mut self) -> Result<Fv, String> {
        let mut a = self.mul()?;
        loop {
            if self.eat('+') {
                a = Fv::N(fv_num(&a)? + fv_num(&self.mul()?)?);
            } else if self.eat('-') {
                a = Fv::N(fv_num(&a)? - fv_num(&self.mul()?)?);
            } else {
                return Ok(a);
            }
        }
    }
    fn mul(&mut self) -> Result<Fv, String> {
        let mut a = self.pow()?;
        loop {
            if self.eat('*') {
                a = Fv::N(fv_num(&a)? * fv_num(&self.pow()?)?);
            } else if self.eat('/') {
                let d = fv_num(&self.pow()?)?;
                if d == 0.0 {
                    return Err("#¡DIV/0!".into());
                }
                a = Fv::N(fv_num(&a)? / d);
            } else {
                return Ok(a);
            }
        }
    }
    fn pow(&mut self) -> Result<Fv, String> {
        let a = self.unary()?;
        if self.eat('^') {
            let b = self.unary()?;
            return Ok(Fv::N(fv_num(&a)?.powf(fv_num(&b)?)));
        }
        Ok(a)
    }
    fn unary(&mut self) -> Result<Fv, String> {
        if self.eat('-') {
            return Ok(Fv::N(-fv_num(&self.unary()?)?));
        }
        if self.eat('+') {
            return self.unary();
        }
        let v = self.primary()?;
        if self.eat('%') {
            return Ok(Fv::N(fv_num(&v)? / 100.0));
        }
        Ok(v)
    }
    fn primary(&mut self) -> Result<Fv, String> {
        match self.peek() {
            Some('(') => {
                self.i += 1;
                let v = self.expr()?;
                if !self.eat(')') {
                    return Err("falta «)»".into());
                }
                Ok(v)
            }
            Some('"') => {
                self.i += 1;
                let mut s = String::new();
                while self.i < self.t.len() {
                    let c = self.t[self.i];
                    self.i += 1;
                    if c == '"' {
                        if self.t.get(self.i) == Some(&'"') {
                            s.push('"');
                            self.i += 1;
                            continue;
                        }
                        return Ok(Fv::S(s));
                    }
                    s.push(c);
                }
                Err("texto sin cerrar".into())
            }
            Some(c) if c.is_ascii_digit() || c == '.' => {
                let st = self.i;
                while self.i < self.t.len() && (self.t[self.i].is_ascii_digit() || self.t[self.i] == '.' || ((self.t[self.i] == 'E' || self.t[self.i] == 'e') && self.i + 1 < self.t.len()) || ((self.t[self.i] == '+' || self.t[self.i] == '-') && matches!(self.t.get(self.i.wrapping_sub(1)), Some('E') | Some('e')))) {
                    self.i += 1;
                }
                let s: String = self.t[st..self.i].iter().collect();
                s.parse().map(Fv::N).map_err(|_| format!("número «{s}»"))
            }
            Some(_) => self.name_or_ref(),
            None => Err("fórmula incompleta".into()),
        }
    }
    fn name_or_ref(&mut self) -> Result<Fv, String> {
        self.ws();
        // 'Sheet name'!A1  or  Sheet!A1
        let mut sheet = None;
        if self.t.get(self.i) == Some(&'\'') {
            let st = self.i + 1;
            let mut j = st;
            while j < self.t.len() && !(self.t[j] == '\'' && self.t.get(j + 1) != Some(&'\'')) {
                j += if self.t[j] == '\'' { 2 } else { 1 };
            }
            let name: String = self.t[st..j.min(self.t.len())].iter().collect::<String>().replace("''", "'");
            self.i = j + 1;
            if !self.eat('!') {
                return Err("referencia de hoja".into());
            }
            sheet = Some(name);
        }
        let st = self.i;
        while self.i < self.t.len() && (self.t[self.i].is_alphanumeric() || matches!(self.t[self.i], '_' | '.' | '$')) {
            self.i += 1;
        }
        let mut word: String = self.t[st..self.i].iter().collect();
        if sheet.is_none() && self.t.get(self.i) == Some(&'!') {
            self.i += 1;
            sheet = Some(word.clone());
            let st = self.i;
            while self.i < self.t.len() && (self.t[self.i].is_alphanumeric() || self.t[self.i] == '$') {
                self.i += 1;
            }
            word = self.t[st..self.i].iter().collect();
        }
        let upper = word.to_uppercase();
        let fname = upper.trim_start_matches("_XLFN.").to_string();
        if sheet.is_none() && self.peek() == Some('(') {
            self.i += 1;
            if fname == "IFERROR" || fname == "IFNA" {
                // the first argument may fail: then the second one
                let first = self.expr();
                if !self.eat(',') && !self.eat(';') {
                    return Err("falta «,»".into());
                }
                let second = self.expr()?;
                if !self.eat(')') {
                    return Err("falta «)»".into());
                }
                return Ok(match first { Ok(v) => v, Err(_) => second });
            }
            let mut args = Vec::new();
            if !self.eat(')') {
                loop {
                    args.push(self.expr()?);
                    if self.eat(')') {
                        break;
                    }
                    if !self.eat(',') && !self.eat(';') {
                        return Err("falta «,» o «)»".into());
                    }
                }
            }
            return call(&fname, args);
        }
        match fname.as_str() {
            "TRUE" if sheet.is_none() => return Ok(Fv::B(true)),
            "FALSE" if sheet.is_none() => return Ok(Fv::B(false)),
            _ => {}
        }
        let sh = sheet.unwrap_or_else(|| self.sheet.clone());
        let a = cell_pos(&word.replace('$', "")).ok_or_else(|| format!("«{word}» no se puede calcular"))?;
        if self.eat(':') {
            let st = self.i;
            while self.i < self.t.len() && (self.t[self.i].is_alphanumeric() || self.t[self.i] == '$') {
                self.i += 1;
            }
            let w2: String = self.t[st..self.i].iter().collect();
            let b = cell_pos(&w2.replace('$', "")).ok_or_else(|| format!("rango «{word}:{w2}»"))?;
            if (b.0.abs_diff(a.0) + 1) as u64 * (b.1.abs_diff(a.1) + 1) as u64 > 200_000 {
                return Err("rango demasiado grande".into());
            }
            let mut l = Vec::new();
            for r in a.0.min(b.0)..=a.0.max(b.0) {
                for c in a.1.min(b.1)..=a.1.max(b.1) {
                    l.push(self.cell(&sh, (r, c))?);
                }
            }
            return Ok(Fv::L(l));
        }
        self.cell(&sh, a)
    }
}

/// A formula's relative references moved by (rows, cols): what Excel does
/// when a formula is dragged. `$` keeps a row or a column fixed; text in
/// quotes, function names and sheet names are left alone.
fn shift_refs(f: &str, dr: i64, dc: i64) -> String {
    let t: Vec<char> = f.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < t.len() {
        let c = t[i];
        if c == '"' {
            // a text: copied as it is
            let st = i;
            i += 1;
            while i < t.len() {
                if t[i] == '"' {
                    if t.get(i + 1) == Some(&'"') { i += 2; continue; }
                    i += 1;
                    break;
                }
                i += 1;
            }
            out.extend(&t[st..i]);
            continue;
        }
        if c == '\'' {
            // 'Sheet name'
            let st = i;
            i += 1;
            while i < t.len() && !(t[i] == '\'' && t.get(i + 1) != Some(&'\'')) { i += if t[i] == '\'' { 2 } else { 1 }; }
            i = (i + 1).min(t.len());
            out.extend(&t[st..i]);
            continue;
        }
        let prev_word = i > 0 && (t[i - 1].is_alphanumeric() || t[i - 1] == '_' || t[i - 1] == '.');
        if !prev_word && (c == '$' || c.is_ascii_alphabetic()) {
            // [$]LETTERS[$]DIGITS, not followed by a letter, «(» or «!»
            let mut j = i;
            let abs_c = t.get(j) == Some(&'$');
            if abs_c { j += 1; }
            let cs = j;
            while j < t.len() && t[j].is_ascii_alphabetic() { j += 1; }
            let col: String = t[cs..j].iter().collect();
            let abs_r = t.get(j) == Some(&'$');
            if abs_r { j += 1; }
            let rs = j;
            while j < t.len() && t[j].is_ascii_digit() { j += 1; }
            let row: String = t[rs..j].iter().collect();
            let next = t.get(j).copied();
            let is_ref = !col.is_empty() && col.len() <= 3 && !row.is_empty()
                && !matches!(next, Some(ch) if ch.is_alphanumeric() || ch == '(' || ch == '!' || ch == '_' || ch == '.');
            if is_ref {
                let mut cn: i64 = 0;
                for ch in col.to_ascii_uppercase().chars() { cn = cn * 26 + (ch as i64 - 'A' as i64 + 1); }
                let mut rn: i64 = row.parse().unwrap_or(1);
                if !abs_c { cn += dc; }
                if !abs_r { rn += dr; }
                let (cn, rn) = (cn.max(1), rn.max(1));
                let mut letters = String::new();
                let mut n = cn;
                while n > 0 { let r = ((n - 1) % 26) as u8; letters.insert(0, (b'A' + r) as char); n = (n - 1) / 26; }
                if abs_c { out.push('$'); }
                out.push_str(&letters);
                if abs_r { out.push('$'); }
                out.push_str(&rn.to_string());
                i = j;
                continue;
            }
            // not a reference: copy the word whole
            let mut k = i;
            while k < t.len() && (t[k].is_alphanumeric() || matches!(t[k], '_' | '.' | '$')) { k += 1; }
            out.extend(&t[i..k.max(i + 1)]);
            i = k.max(i + 1);
            continue;
        }
        out.push(c);
        i += 1;
    }
    out
}

fn fv_text(v: &Fv) -> String {
    match v {
        Fv::S(s) => s.clone(),
        Fv::N(n) => if n.fract() == 0.0 && n.abs() < 1e15 { format!("{}", *n as i64) } else { format!("{n}") },
        Fv::B(b) => if *b { "TRUE".into() } else { "FALSE".into() },
        Fv::L(l) => l.first().map(fv_text).unwrap_or_default(),
    }
}
fn fv_bool(v: &Fv) -> Result<bool, String> {
    match v {
        Fv::B(b) => Ok(*b),
        Fv::S(s) if s.eq_ignore_ascii_case("true") || s.eq_ignore_ascii_case("verdadero") => Ok(true),
        Fv::S(s) if s.eq_ignore_ascii_case("false") || s.eq_ignore_ascii_case("falso") => Ok(false),
        other => Ok(fv_num(other)? != 0.0),
    }
}
/// Every value of the arguments, ranges flattened (texts kept).
fn all_vals(args: &[Fv]) -> Vec<Fv> {
    let mut out = Vec::new();
    fn go(v: &Fv, out: &mut Vec<Fv>) {
        match v { Fv::L(l) => l.iter().for_each(|x| go(x, out)), x => out.push(x.clone()) }
    }
    args.iter().for_each(|a| go(a, &mut out));
    out
}
/// A COUNTIF/SUMIF criterion: «>5», «<=2», «<>0», «bien», 3…
fn criterion(c: &Fv) -> impl Fn(&Fv) -> bool {
    let txt = fv_text(c);
    let (op, rest) = ["<>", ">=", "<=", "=", "<", ">"].iter().find(|o| txt.starts_with(**o)).map(|o| (o.to_string(), txt[o.len()..].to_string())).unwrap_or(("=".into(), txt.clone()));
    let num = rest.trim().replace(',', ".").parse::<f64>().ok();
    move |v: &Fv| {
        if let (Some(n), Ok(x)) = (num, fv_num(v)) {
            if !matches!(v, Fv::S(s) if s.trim().is_empty()) {
                return match op.as_str() { "<>" => x != n, ">=" => x >= n, "<=" => x <= n, "<" => x < n, ">" => x > n, _ => x == n };
            }
        }
        let s = fv_text(v);
        match op.as_str() { "<>" => !s.eq_ignore_ascii_case(rest.trim()), "=" => s.eq_ignore_ascii_case(rest.trim()), _ => false }
    }
}

fn call(f: &str, args: Vec<Fv>) -> Result<Fv, String> {
    let nums = |args: &[Fv]| {
        let mut v = Vec::new();
        args.iter().for_each(|a| flat(a, &mut v));
        v
    };
    let arg = |i: usize| args.get(i).map(fv_num).unwrap_or(Ok(0.0));
    let txt = |i: usize| args.get(i).map(fv_text).unwrap_or_default();
    let round = |x: f64, d: f64, mode: i8| {
        let k = 10f64.powi(d as i32);
        let y = x * k;
        let r = match mode { 0 => y.abs().round().copysign(y), 1 => y.abs().ceil().copysign(y), _ => y.abs().floor().copysign(y) };
        r / k
    };
    let stat = |v: &[f64], sample: bool| -> Result<f64, String> {
        let n = v.len() as f64;
        if n < if sample { 2.0 } else { 1.0 } { return Err("#¡DIV/0!".into()); }
        let m = v.iter().sum::<f64>() / n;
        Ok(v.iter().map(|x| (x - m).powi(2)).sum::<f64>() / if sample { n - 1.0 } else { n })
    };
    let percentile = |mut v: Vec<f64>, k: f64| -> Result<f64, String> {
        if v.is_empty() || !(0.0..=1.0).contains(&k) { return Err("#¡NUM!".into()); }
        v.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let r = k * (v.len() - 1) as f64;
        let (lo, hi) = (r.floor() as usize, r.ceil() as usize);
        Ok(v[lo] + (v[hi] - v[lo]) * (r - lo as f64))
    };
    Ok(Fv::N(match f {
        "SUM" => nums(&args).iter().sum(),
        "AVERAGE" => { let v = nums(&args); if v.is_empty() { return Err("#¡DIV/0!".into()) } v.iter().sum::<f64>() / v.len() as f64 }
        "MIN" => { let v = nums(&args); if v.is_empty() { 0.0 } else { v.into_iter().fold(f64::INFINITY, f64::min) } }
        "MAX" => { let v = nums(&args); if v.is_empty() { 0.0 } else { v.into_iter().fold(f64::NEG_INFINITY, f64::max) } }
        "COUNT" => nums(&args).len() as f64,
        "COUNTA" => all_vals(&args).iter().filter(|v| !matches!(v, Fv::S(s) if s.is_empty())).count() as f64,
        "COUNTBLANK" => all_vals(&args).iter().filter(|v| matches!(v, Fv::S(s) if s.is_empty())).count() as f64,
        "PRODUCT" => nums(&args).iter().product(),
        "SUMSQ" => nums(&args).iter().map(|x| x * x).sum(),
        "MEDIAN" => percentile(nums(&args), 0.5)?,
        "PERCENTILE" | "PERCENTILE.INC" => percentile(nums(&args[..1.min(args.len())]), arg(1)?)?,
        "QUARTILE" | "QUARTILE.INC" => percentile(nums(&args[..1.min(args.len())]), arg(1)? / 4.0)?,
        "STDEV" | "STDEV.S" => stat(&nums(&args), true)?.sqrt(),
        "STDEVP" | "STDEV.P" => stat(&nums(&args), false)?.sqrt(),
        "VAR" | "VAR.S" => stat(&nums(&args), true)?,
        "VARP" | "VAR.P" => stat(&nums(&args), false)?,
        "SUMPRODUCT" => {
            let cols: Vec<Vec<f64>> = args.iter().map(|a| { let mut v = Vec::new(); match a { Fv::L(l) => l.iter().for_each(|x| v.push(fv_num(x).unwrap_or(0.0))), x => v.push(fv_num(x).unwrap_or(0.0)) } v }).collect();
            let n = cols.iter().map(|c| c.len()).min().unwrap_or(0);
            (0..n).map(|i| cols.iter().map(|c| c[i]).product::<f64>()).sum()
        }
        "COUNTIF" => { let ok = criterion(args.get(1).unwrap_or(&Fv::S(String::new()))); all_vals(&args[..1.min(args.len())]).iter().filter(|v| ok(v)).count() as f64 }
        "SUMIF" | "AVERAGEIF" => {
            let ok = criterion(args.get(1).unwrap_or(&Fv::S(String::new())));
            let test = all_vals(&args[..1.min(args.len())]);
            let sum_range = if args.len() > 2 { all_vals(&args[2..3]) } else { test.clone() };
            let picked: Vec<f64> = test.iter().zip(sum_range.iter()).filter(|(t, _)| ok(t)).filter_map(|(_, s)| fv_num(s).ok()).collect();
            if f == "SUMIF" { picked.iter().sum() } else if picked.is_empty() { return Err("#¡DIV/0!".into()) } else { picked.iter().sum::<f64>() / picked.len() as f64 }
        }
        "ROUND" => round(arg(0)?, arg(1)?, 0),
        "ROUNDUP" => round(arg(0)?, arg(1)?, 1),
        "ROUNDDOWN" | "TRUNC" => round(arg(0)?, if args.len() > 1 { arg(1)? } else { 0.0 }, 2),
        "MROUND" => { let m = arg(1)?; if m == 0.0 { 0.0 } else { (arg(0)? / m).round() * m } }
        "CEILING" | "CEILING.MATH" => { let m = if args.len() > 1 { arg(1)? } else { 1.0 }; if m == 0.0 { 0.0 } else { (arg(0)? / m).ceil() * m } }
        "FLOOR" | "FLOOR.MATH" => { let m = if args.len() > 1 { arg(1)? } else { 1.0 }; if m == 0.0 { 0.0 } else { (arg(0)? / m).floor() * m } }
        "ABS" => arg(0)?.abs(),
        "SIGN" => { let x = arg(0)?; if x > 0.0 { 1.0 } else if x < 0.0 { -1.0 } else { 0.0 } }
        "SQRT" => { let x = arg(0)?; if x < 0.0 { return Err("#¡NUM!".into()) } x.sqrt() }
        "POWER" => arg(0)?.powf(arg(1)?),
        "MOD" => { let d = arg(1)?; if d == 0.0 { return Err("#¡DIV/0!".into()) } let x = arg(0)?; x - d * (x / d).floor() }
        "QUOTIENT" => { let d = arg(1)?; if d == 0.0 { return Err("#¡DIV/0!".into()) } (arg(0)? / d).trunc() }
        "PI" => std::f64::consts::PI,
        "EXP" => arg(0)?.exp(),
        "LN" => { let x = arg(0)?; if x <= 0.0 { return Err("#¡NUM!".into()) } x.ln() }
        "LOG10" => { let x = arg(0)?; if x <= 0.0 { return Err("#¡NUM!".into()) } x.log10() }
        "LOG" => { let x = arg(0)?; let b = if args.len() > 1 { arg(1)? } else { 10.0 }; if x <= 0.0 || b <= 0.0 || b == 1.0 { return Err("#¡NUM!".into()) } x.ln() / b.ln() }
        "INT" => arg(0)?.floor(),
        "SIN" => arg(0)?.sin(), "COS" => arg(0)?.cos(), "TAN" => arg(0)?.tan(),
        "ASIN" => arg(0)?.asin(), "ACOS" => arg(0)?.acos(), "ATAN" => arg(0)?.atan(),
        "ATAN2" => arg(1)?.atan2(arg(0)?),
        "SINH" => arg(0)?.sinh(), "COSH" => arg(0)?.cosh(), "TANH" => arg(0)?.tanh(),
        "DEGREES" => arg(0)?.to_degrees(), "RADIANS" => arg(0)?.to_radians(),
        "LEN" => txt(0).chars().count() as f64,
        "VALUE" => fv_num(&Fv::S(txt(0)))?,
        "TRUE" => return Ok(Fv::B(true)),
        "FALSE" => return Ok(Fv::B(false)),
        "IF" => {
            let c = fv_bool(args.first().unwrap_or(&Fv::B(false)))?;
            return Ok(args.get(if c { 1 } else { 2 }).cloned().unwrap_or(Fv::B(c)));
        }
        "IFS" => {
            for pair in args.chunks(2) {
                if pair.len() == 2 && fv_bool(&pair[0])? { return Ok(pair[1].clone()); }
            }
            return Err("#N/A".into());
        }
        "AND" => return Ok(Fv::B(all_vals(&args).iter().map(fv_bool).collect::<Result<Vec<_>, _>>()?.iter().all(|b| *b))),
        "OR" => return Ok(Fv::B(all_vals(&args).iter().map(fv_bool).collect::<Result<Vec<_>, _>>()?.iter().any(|b| *b))),
        "NOT" => return Ok(Fv::B(!fv_bool(args.first().unwrap_or(&Fv::B(false)))?)),
        "CHOOSE" => { let k = arg(0)? as usize; return args.get(k).cloned().ok_or_else(|| "#¡VALOR!".to_string()) }
        "CONCATENATE" | "CONCAT" | "TEXTJOIN" if f != "TEXTJOIN" => return Ok(Fv::S(all_vals(&args).iter().map(fv_text).collect())),
        "TEXTJOIN" => { let sep = txt(0); let skip = args.get(1).map(fv_bool).transpose()?.unwrap_or(true); let parts: Vec<String> = all_vals(&args[2.min(args.len())..]).iter().map(fv_text).filter(|s| !(skip && s.is_empty())).collect(); return Ok(Fv::S(parts.join(&sep))) }
        "UPPER" => return Ok(Fv::S(txt(0).to_uppercase())),
        "LOWER" => return Ok(Fv::S(txt(0).to_lowercase())),
        "TRIM" => return Ok(Fv::S(txt(0).split_whitespace().collect::<Vec<_>>().join(" "))),
        "LEFT" => { let n = if args.len() > 1 { arg(1)? as usize } else { 1 }; return Ok(Fv::S(txt(0).chars().take(n).collect())) }
        "RIGHT" => { let n = if args.len() > 1 { arg(1)? as usize } else { 1 }; let s: Vec<char> = txt(0).chars().collect(); return Ok(Fv::S(s[s.len().saturating_sub(n)..].iter().collect())) }
        "MID" => { let st = (arg(1)? as usize).max(1) - 1; let n = arg(2)? as usize; return Ok(Fv::S(txt(0).chars().skip(st).take(n).collect())) }
        "TEXT" => return Ok(Fv::S(fv_text(args.first().unwrap_or(&Fv::S(String::new()))))),
        "ISBLANK" => return Ok(Fv::B(matches!(args.first(), Some(Fv::S(s)) if s.is_empty()))),
        "ISNUMBER" => return Ok(Fv::B(matches!(args.first(), Some(Fv::N(_))))),
        "ISTEXT" => return Ok(Fv::B(matches!(args.first(), Some(Fv::S(s)) if !s.is_empty()))),
        "NA" => return Err("#N/A".into()),
        "INDEX" => {
            let l = all_vals(&args[..1.min(args.len())]);
            let k = (arg(1)? as usize).max(1) - 1;
            return l.get(k).cloned().ok_or_else(|| "#¡REF!".to_string());
        }
        "MATCH" => {
            let want = args.first().cloned().unwrap_or(Fv::S(String::new()));
            let l = all_vals(&args[1.min(args.len())..2.min(args.len())]);
            let exact = args.len() > 2 && arg(2)? == 0.0;
            let wn = fv_num(&want).ok();
            let pos = if exact || wn.is_none() {
                l.iter().position(|v| fv_text(v).eq_ignore_ascii_case(&fv_text(&want)) || (wn.is_some() && fv_num(v).ok() == wn))
            } else {
                l.iter().rposition(|v| fv_num(v).map(|x| x <= wn.unwrap_or(f64::NAN)).unwrap_or(false))
            };
            pos.map(|p| (p + 1) as f64).ok_or_else(|| "#N/A".to_string())?
        }
        _ => return Err(format!("la función {f} no se puede calcular")),
    }))
}

fn eval_formula(book: &Book, sheet: &str, f: &str, depth: u32) -> Result<Fv, String> {
    let mut e = Eval { book, sheet: sheet.to_string(), t: f.trim_start_matches('=').chars().collect(), i: 0, depth };
    let v = e.expr()?;
    if e.peek().is_some() {
        return Err("no se entiende la fórmula".into());
    }
    Ok(v)
}

/// (row, column), 1-based.
type Pos = (u32, u32);
/// A cell of the book: its sheet and position.
type CellKey = (String, Pos);

/// Work out every formula that came without its result.
fn resolve_formulas(book: &mut Book) {
    let pending: Vec<(CellKey, String)> = book.pending.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
    let mut done = Vec::new();
    for ((sheet, p), f) in pending {
        match eval_formula(book, &sheet, &f, 0) {
            Ok(v) => {
                let v = match v {
                    Fv::N(n) if n.is_finite() => serde_json::Number::from_f64(n).map(Value::Number).unwrap_or(Value::Null),
                    Fv::S(s) => Value::String(s),
                    Fv::B(b) => Value::Bool(b),
                    Fv::L(l) => l.first().map(|x| match x { Fv::N(n) => serde_json::Number::from_f64(*n).map(Value::Number).unwrap_or(Value::Null), Fv::S(s) => Value::String(s.clone()), Fv::B(b) => Value::Bool(*b), _ => Value::Null }).unwrap_or(Value::Null),
                    _ => Value::Null,
                };
                done.push((sheet, p, Ok(v)));
            }
            Err(e) => done.push((sheet, p, Err(format!("={f}: {e}")))),
        }
    }
    for (sheet, p, r) in done {
        match r {
            Ok(v) => {
                if let Some(g) = book.sheets.get_mut(&sheet) {
                    g.insert(p, v);
                }
            }
            Err(e) => {
                // shown in the document as Excel would show an error, so a
                // table keeps its columns (and the reason goes to the log)
                let shown = e.rsplit(": ").next().filter(|x| x.starts_with('#')).unwrap_or("#¡VALOR!").to_string();
                if let Some(g) = book.sheets.get_mut(&sheet) {
                    g.insert(p, Value::String(shown));
                }
                book.why_empty.insert((sheet, p), tr(
                    format!("la fórmula no tiene resultado guardado y Pyx no la sabe calcular ({e}). Ábrelo en Excel y guárdalo."),
                    format!("the formula has no saved result and Pyx cannot work it out ({e}). Open it in Excel and save it."),
                ));
            }
        }
    }
}

/// Excel's built-in number formats (the ones a workbook does not spell out).
fn builtin_format(id: u32) -> Option<&'static str> {
    Some(match id {
        1 => "0",
        2 => "0.00",
        3 => "#,##0",
        4 => "#,##0.00",
        9 => "0%",
        10 => "0.00%",
        11 => "0.00E+00",
        12 => "# ?/?",
        13 => "# ??/??",
        14 => "dd/mm/yyyy",
        15 => "d-mmm-yy",
        16 => "d-mmm",
        17 => "mmm-yy",
        18 => "h:mm AM/PM",
        19 => "h:mm:ss AM/PM",
        20 => "h:mm",
        21 => "h:mm:ss",
        22 => "dd/mm/yyyy h:mm",
        37 => "#,##0 ;(#,##0)",
        38 => "#,##0 ;[Red](#,##0)",
        39 => "#,##0.00;(#,##0.00)",
        40 => "#,##0.00;[Red](#,##0.00)",
        45 => "mm:ss",
        46 => "[h]:mm:ss",
        47 => "mm:ss.0",
        48 => "##0.0E+0",
        49 => "@",
        _ => return None,
    })
}

/// xl/styles.xml: the number format of each cell style (index of cellXfs),
/// None for «General».
fn style_formats(xml: &str) -> Vec<Option<String>> {
    let mut custom: HashMap<u32, String> = HashMap::new();
    let mut ids: Vec<u32> = Vec::new();
    let mut r = Reader::from_str(xml);
    let mut in_xfs = false;
    // only <numFmts>' own: a conditional format (<dxfs>) has numFmt too
    let mut in_fmts = false;
    loop {
        match r.read_event() {
            Ok(Event::Start(e)) if e.local_name().as_ref() == b"numFmts" => in_fmts = true,
            Ok(Event::End(e)) if e.local_name().as_ref() == b"numFmts" => in_fmts = false,
            Ok(Event::Start(e)) | Ok(Event::Empty(e)) => match e.local_name().as_ref() {
                b"numFmt" if in_fmts => {
                    if let (Some(id), Some(code)) = (attr(&e, b"numFmtId").and_then(|v| v.parse().ok()), attr(&e, b"formatCode")) {
                        custom.insert(id, code);
                    }
                }
                b"cellXfs" => in_xfs = true,
                b"xf" if in_xfs => ids.push(attr(&e, b"numFmtId").and_then(|v| v.parse().ok()).unwrap_or(0)),
                _ => {}
            },
            Ok(Event::End(e)) if e.local_name().as_ref() == b"cellXfs" => in_xfs = false,
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    ids.into_iter()
        .map(|id| {
            let code = custom.get(&id).cloned().or_else(|| builtin_format(id).map(String::from))?;
            (!code.eq_ignore_ascii_case("general")).then_some(code)
        })
        .collect()
}

fn read_xlsx(p: &Path) -> Result<Book, String> {
    let f = std::fs::File::open(p).map_err(|e| tr(format!("No se pudo abrir {}: {e}", p.display()), format!("Could not open {}: {e}", p.display())))?;
    let mut z = zip::ZipArchive::new(f).map_err(|_| tr(format!("{} no es un .xlsx válido.", p.display()), format!("{} is not a valid .xlsx.", p.display())))?;
    let wb = zip_text(&mut z, "xl/workbook.xml").ok_or_else(|| tr("El libro no tiene xl/workbook.xml.".into(), "The workbook has no xl/workbook.xml.".into()))?;
    let rels = zip_text(&mut z, "xl/_rels/workbook.xml.rels").unwrap_or_default();
    let strings = zip_text(&mut z, "xl/sharedStrings.xml").map(|s| shared_strings(&s)).unwrap_or_default();
    let style_fmt = zip_text(&mut z, "xl/styles.xml").map(|s| style_formats(&s)).unwrap_or_default();
    // rId -> target part
    let mut targets = HashMap::new();
    let mut rr = Reader::from_str(&rels);
    loop {
        match rr.read_event() {
            Ok(Event::Empty(e)) | Ok(Event::Start(e)) if e.local_name().as_ref() == b"Relationship" => {
                if let (Some(id), Some(t)) = (attr(&e, b"Id"), attr(&e, b"Target")) {
                    let t = t.trim_start_matches('/');
                    let t = if t.starts_with("xl/") { t.to_string() } else { format!("xl/{t}") };
                    targets.insert(id, t);
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    let mut names = Vec::new();
    let mut sheets = HashMap::new();
    let mut wr = Reader::from_str(&wb);
    let mut order = Vec::new();
    let mut defined = HashMap::new();
    let mut in_name: Option<(String, String)> = None; // (name, text so far)
    loop {
        match wr.read_event() {
            Ok(Event::Empty(e)) | Ok(Event::Start(e)) if e.local_name().as_ref() == b"sheet" => {
                if let (Some(n), Some(id)) = (attr(&e, b"name"), attr(&e, b"id")) {
                    order.push((n, id));
                }
            }
            // <definedName name="Caudal">Datos!$B$4</definedName> (built-in
            // ones like _xlnm.Print_Area are skipped)
            Ok(Event::Start(e)) if e.local_name().as_ref() == b"definedName" => {
                in_name = attr(&e, b"name").filter(|n| !n.starts_with("_xlnm.")).map(|n| (n, String::new()));
            }
            Ok(Event::Text(t)) if in_name.is_some() => {
                if let Some((_, buf)) = in_name.as_mut() {
                    buf.push_str(&String::from_utf8_lossy(t.as_ref()));
                }
            }
            Ok(Event::GeneralRef(r)) if in_name.is_some() => {
                if let Some((_, buf)) = in_name.as_mut() {
                    buf.push_str(&entity(r.as_ref()));
                }
            }
            Ok(Event::End(e)) if e.local_name().as_ref() == b"definedName" => {
                if let Some((n, txt)) = in_name.take() {
                    defined.insert(n.to_lowercase(), txt.trim().to_string());
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    let mut pending = HashMap::new();
    let mut merges = Vec::new();
    let mut formats = HashMap::new();
    for (n, id) in order {
        let part = targets.get(&id).cloned().unwrap_or_default();
        let (grid, extra) = zip_text(&mut z, &part).map(|x| sheet_cells(&x, &strings)).unwrap_or_default();
        for (p, f) in extra.formulas {
            pending.insert((n.clone(), p), f);
        }
        // A dragged formula: the cells after the first carry no text of their
        // own; theirs is the first one's, its relative references shifted.
        for (p, si) in &extra.shared_uses {
            if grid.contains_key(p) || pending.contains_key(&(n.clone(), *p)) {
                continue;
            }
            if let Some((m, f)) = extra.shared_master.get(si) {
                let shifted = shift_refs(f, p.0 as i64 - m.0 as i64, p.1 as i64 - m.1 as i64);
                pending.insert((n.clone(), *p), shifted);
            }
        }
        merges.push((n.clone(), extra.merges));
        let f: HashMap<(u32, u32), String> = extra
            .styles
            .iter()
            .filter_map(|(p, st)| style_fmt.get(*st).cloned().flatten().map(|c| (*p, c)))
            .collect();
        formats.insert(n.clone(), f);
        names.push(n.clone());
        sheets.insert(n, grid);
    }
    let mut book = Book { names, sheets, defined, why_empty: HashMap::new(), pending, formats };
    resolve_formulas(&mut book);
    book.pending.clear();
    // Merged areas last: a merged formula cell spreads its computed value too.
    for (n, m) in merges {
        if let Some(g) = book.sheets.get_mut(&n) {
            spread_merges(g, &m);
        }
    }
    Ok(book)
}

/* ---------------- .csv ---------------- */

fn decode(bytes: &[u8]) -> String {
    let b = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    match std::str::from_utf8(b) {
        Ok(s) => s.to_string(),
        Err(_) => b.iter().map(|&c| c as char).collect(), // Latin-1 / Windows-1252
    }
}

fn csv_value(field: &str, decimal_comma: bool) -> Option<Value> {
    let t = field.trim();
    if t.is_empty() {
        return None;
    }
    let s: String = t.chars().filter(|c| *c != '\u{a0}' && *c != ' ').collect();
    let s = if decimal_comma && s.contains(',') { s.replace('.', "").replace(',', ".") } else { s };
    let numeric = !s.is_empty() && s.chars().all(|c| c.is_ascii_digit() || "+-.eE".contains(c)) && s.chars().any(|c| c.is_ascii_digit());
    if numeric {
        if let Some(n) = s.parse::<f64>().ok().and_then(serde_json::Number::from_f64) {
            return Some(Value::Number(n));
        }
    }
    Some(Value::String(t.to_string()))
}

fn read_csv(p: &Path) -> Result<Book, String> {
    let text = decode(&std::fs::read(p).map_err(|e| tr(format!("No se pudo leer {}: {e}", p.display()), format!("Could not read {}: {e}", p.display())))?);
    let sample: String = text.lines().take(20).collect::<Vec<_>>().join("\n");
    let count = |c: char| sample.matches(c).count();
    let delim = [';', '\t', '|', ',']
        .into_iter()
        .max_by_key(|&c| (count(c), if c == ';' { 1 } else { 0 }))
        .filter(|&c| count(c) > 0)
        .unwrap_or(',');
    let decimal_comma = delim != ',';
    let mut g = Grid::new();
    let (mut row, mut col) = (1u32, 1u32);
    let (mut field, mut quoted) = (String::new(), false);
    let mut chars = text.chars().peekable();
    let push = |row: u32, col: u32, f: &mut String, g: &mut Grid| {
        if let Some(v) = csv_value(f, decimal_comma) {
            g.insert((row, col), v);
        }
        f.clear();
    };
    while let Some(c) = chars.next() {
        if quoted {
            if c == '"' {
                if chars.peek() == Some(&'"') { field.push('"'); chars.next(); } else { quoted = false; }
            } else {
                field.push(c);
            }
        } else if c == '"' && field.trim().is_empty() {
            field.clear();
            quoted = true;
        } else if c == delim {
            push(row, col, &mut field, &mut g);
            col += 1;
        } else if c == '\n' || c == '\r' {
            if c == '\r' && chars.peek() == Some(&'\n') { chars.next(); }
            push(row, col, &mut field, &mut g);
            row += 1;
            col = 1;
        } else {
            field.push(c);
        }
    }
    push(row, col, &mut field, &mut g);
    Ok(Book { names: vec![String::new()], sheets: HashMap::from([(String::new(), g)]), defined: HashMap::new(), why_empty: HashMap::new(), pending: HashMap::new(), formats: HashMap::new() })
}

/* ---------------- addresses ---------------- */

/// "Hoja 2!B2:D5" -> (Some("Hoja 2"), (2,2), (5,4)); "E4" -> (None, (4,5), (4,5)).
fn parse_ref(r: &str) -> Result<(Option<String>, Pos, Pos), String> {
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


/* ---------------- anchors: a \celda follows its cell ----------------
 *
 * Excel has no lasting identity for a cell: insert a column before E and
 * what was E44 is F44, while \celda{E44} goes on reading E44 — now another
 * cell, or an empty one. So Pyx keeps a «photo» of each sheet a project
 * places (a hash of every cell's value, per project and workbook). When the
 * workbook changes, the old and the new sheet are lined up — columns by what
 * they hold (insertions and deletions keep the order), then rows by the
 * values they hold in the matched columns, as a text diff lines up lines —
 * and every address is carried to where its cell went. The compiler then
 * rewrites the document (\celda{E44} → \celda{F44}), so the .tex keeps
 * saying the truth, also outside Pyx. Names defined in Excel need none of
 * this: Excel moves them itself.
 */

fn fnv(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in bytes {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

fn value_hash(v: &Value) -> Option<u64> {
    match v {
        Value::Null => None,
        Value::String(s) if s.is_empty() => None,
        Value::String(s) => Some(fnv(s.as_bytes())),
        other => Some(fnv(other.to_string().as_bytes())),
    }
}

#[derive(serde::Serialize, serde::Deserialize, Default, Clone)]
struct Photo {
    /// (row, col, hash of the value) of every cell with a value.
    cells: Vec<(u32, u32, u64)>,
}

#[derive(serde::Serialize, serde::Deserialize, Default)]
struct Photos {
    stamp: String,
    sheets: HashMap<String, Photo>,
}

fn photo_of(grid: &Grid) -> Photo {
    let mut cells: Vec<(u32, u32, u64)> = grid.iter().filter_map(|(&(r, c), v)| value_hash(v).map(|h| (r, c, h))).collect();
    cells.sort_unstable();
    Photo { cells }
}

fn photos_file(project: &str, path: &str) -> std::path::PathBuf {
    let key = format!("{:016x}", fnv(format!("{}\u{0}{}", project.to_lowercase(), path.to_lowercase()).as_bytes()));
    crate::config::user_dir().join("anclas").join(format!("{key}.json"))
}

fn read_photos(project: &str, path: &str) -> Photos {
    std::fs::read_to_string(photos_file(project, path)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

fn write_photos(project: &str, path: &str, p: &Photos) {
    let f = photos_file(project, path);
    if let Some(d) = f.parent() {
        let _ = std::fs::create_dir_all(d);
    }
    if let Ok(t) = serde_json::to_string(p) {
        let tmp = f.with_extension("tmp");
        if std::fs::write(&tmp, t).is_ok() {
            let _ = std::fs::rename(&tmp, &f);
        }
    }
}

/// Monotone alignment of two sequences (Needleman–Wunsch): the pairs whose
/// similarity reaches `min`, as many and as similar as possible, in order.
fn align<F: Fn(usize, usize) -> f64>(n: usize, m: usize, sim: F, min: f64) -> Vec<Option<usize>> {
    let mut dp = vec![vec![0f64; m + 1]; n + 1];
    let mut s = vec![vec![f64::NEG_INFINITY; m + 1]; n + 1];
    for i in 1..=n {
        for j in 1..=m {
            let x = sim(i - 1, j - 1);
            if x >= min {
                s[i][j] = x;
            }
            let mut best = dp[i - 1][j].max(dp[i][j - 1]);
            if s[i][j] > f64::NEG_INFINITY {
                best = best.max(dp[i - 1][j - 1] + s[i][j]);
            }
            dp[i][j] = best;
        }
    }
    let mut out = vec![None; n];
    let (mut i, mut j) = (n, m);
    while i > 0 && j > 0 {
        if s[i][j] > f64::NEG_INFINITY && (dp[i][j] - (dp[i - 1][j - 1] + s[i][j])).abs() < 1e-9 {
            out[i - 1] = Some(j - 1);
            i -= 1;
            j -= 1;
        } else if (dp[i][j] - dp[i - 1][j]).abs() < 1e-9 {
            i -= 1;
        } else {
            j -= 1;
        }
    }
    out
}

/// How much two columns hold the same values (a multiset, so rows inserted
/// in between do not matter): shared / larger. Two empty columns: 1.
fn overlap(a: &[u64], b: &[u64]) -> f64 {
    if a.is_empty() && b.is_empty() {
        return 1.0;
    }
    let (mut i, mut j, mut k) = (0, 0, 0usize);
    while i < a.len() && j < b.len() {
        if a[i] == b[j] {
            k += 1;
            i += 1;
            j += 1;
        } else if a[i] < b[j] {
            i += 1;
        } else {
            j += 1;
        }
    }
    k as f64 / a.len().max(b.len()) as f64
}

/// Rows lined up as a diff lines up lines: rows found once in each sheet
/// are fixed points (patience), and between two of them the rows that match
/// exactly go together; a stretch with as many rows on each side (values
/// edited in place) pairs row by row.
fn align_rows(a: &[u64], b: &[u64]) -> Vec<Option<usize>> {
    let mut out = vec![None; a.len()];
    rows_between(a, b, 0, a.len(), 0, b.len(), &mut out, 0);
    out
}

#[allow(clippy::too_many_arguments)]
fn rows_between(a: &[u64], b: &[u64], a0: usize, a1: usize, b0: usize, b1: usize, out: &mut Vec<Option<usize>>, depth: u32) {
    let (mut a0, mut a1, mut b0, mut b1) = (a0, a1, b0, b1);
    // equal ends
    while a0 < a1 && b0 < b1 && a[a0] == b[b0] {
        out[a0] = Some(b0);
        a0 += 1;
        b0 += 1;
    }
    while a0 < a1 && b0 < b1 && a[a1 - 1] == b[b1 - 1] {
        out[a1 - 1] = Some(b1 - 1);
        a1 -= 1;
        b1 -= 1;
    }
    if a0 >= a1 || b0 >= b1 {
        return;
    }
    // rows unique in both stretches, in increasing order on both sides
    let mut ca: HashMap<u64, (usize, usize)> = HashMap::new();
    for (i, k) in a.iter().enumerate().take(a1).skip(a0) {
        let e = ca.entry(*k).or_insert((0, i));
        e.0 += 1;
    }
    let mut cb: HashMap<u64, (usize, usize)> = HashMap::new();
    for (j, k) in b.iter().enumerate().take(b1).skip(b0) {
        let e = cb.entry(*k).or_insert((0, j));
        e.0 += 1;
    }
    let mut pairs: Vec<(usize, usize)> = ca
        .iter()
        .filter(|(_, (n, _))| *n == 1)
        .filter_map(|(k, (_, i))| cb.get(k).filter(|(n, _)| *n == 1).map(|(_, j)| (*i, *j)))
        .collect();
    pairs.sort_unstable();
    // longest increasing run on j (patience)
    let mut tails: Vec<usize> = vec![];
    let mut prev: Vec<Option<usize>> = vec![None; pairs.len()];
    for (idx, &(_, j)) in pairs.iter().enumerate() {
        let pos = tails.partition_point(|&t| pairs[t].1 < j);
        if pos > 0 {
            prev[idx] = Some(tails[pos - 1]);
        }
        if pos == tails.len() {
            tails.push(idx);
        } else {
            tails[pos] = idx;
        }
    }
    let mut lis = vec![];
    let mut cur = tails.last().copied();
    while let Some(c) = cur {
        lis.push(pairs[c]);
        cur = prev[c];
    }
    lis.reverse();
    if lis.is_empty() || depth > 40 {
        // no fixed point: a stretch the same size on each side was edited
        // in place; otherwise only exact matches, in order
        if a1 - a0 == b1 - b0 {
            for k in 0..(a1 - a0) {
                out[a0 + k] = Some(b0 + k);
            }
        } else {
            let mut j = b0;
            for i in a0..a1 {
                if let Some(f) = (j..b1).find(|&q| b[q] == a[i]) {
                    out[i] = Some(f);
                    j = f + 1;
                }
            }
        }
        return;
    }
    let (mut pa, mut pb) = (a0, b0);
    for (i, j) in lis {
        rows_between(a, b, pa, i, pb, j, out, depth + 1);
        out[i] = Some(j);
        pa = i + 1;
        pb = j + 1;
    }
    rows_between(a, b, pa, a1, pb, b1, out, depth + 1);
}

/// Where each old row and column went: (rows, cols), 1-based, None = gone.
struct Shift {
    rows: HashMap<u32, Option<u32>>,
    cols: HashMap<u32, Option<u32>>,
}

fn shift_between(old: &Photo, new: &Photo) -> Option<Shift> {
    let dims = |p: &Photo| p.cells.iter().fold((0u32, 0u32), |(r, c), &(rr, cc, _)| (r.max(rr), c.max(cc)));
    let (or, oc) = dims(old);
    let (nr, nc) = dims(new);
    if or == 0 || nr == 0 || oc > 400 || nc > 400 || or > 200_000 || nr > 200_000 {
        return None;
    }
    let omap: HashMap<(u32, u32), u64> = old.cells.iter().map(|&(r, c, h)| ((r, c), h)).collect();
    let nmap: HashMap<(u32, u32), u64> = new.cells.iter().map(|&(r, c, h)| ((r, c), h)).collect();
    // nothing moved: almost every value still where it was
    let same = omap.iter().filter(|(k, h)| nmap.get(k) == Some(h)).count();
    if or == nr && oc == nc && same * 10 >= omap.len() * 9 {
        return None;
    }
    // columns, by what they hold
    let col_vals = |p: &Photo, n: u32| {
        let mut v: Vec<Vec<u64>> = vec![vec![]; n as usize];
        for &(_, c, h) in &p.cells {
            v[(c - 1) as usize].push(h);
        }
        for x in &mut v {
            x.sort_unstable();
        }
        v
    };
    let ocv = col_vals(old, oc);
    let ncv = col_vals(new, nc);
    let cmap = align(oc as usize, nc as usize, |i, j| overlap(&ocv[i], &ncv[j]), 0.5);
    let matched: Vec<(u32, u32)> = cmap.iter().enumerate().filter_map(|(i, j)| j.map(|j| (i as u32 + 1, j as u32 + 1))).collect();
    if matched.is_empty() {
        return None;
    }
    // rows, by their values in the matched columns
    let key = |m: &HashMap<(u32, u32), u64>, r: u32, side: usize| {
        let mut bytes = Vec::with_capacity(matched.len() * 8);
        for (oc_, nc_) in &matched {
            let c = if side == 0 { *oc_ } else { *nc_ };
            bytes.extend_from_slice(&m.get(&(r, c)).copied().unwrap_or(0).to_le_bytes());
        }
        fnv(&bytes)
    };
    let orows: Vec<u64> = (1..=or).map(|r| key(&omap, r, 0)).collect();
    let nrows: Vec<u64> = (1..=nr).map(|r| key(&nmap, r, 1)).collect();
    let rmap = align_rows(&orows, &nrows);
    Some(Shift {
        rows: rmap.iter().enumerate().map(|(i, j)| (i as u32 + 1, j.map(|j| j as u32 + 1))).collect(),
        cols: cmap.iter().enumerate().map(|(i, j)| (i as u32 + 1, j.map(|j| j as u32 + 1))).collect(),
    })
}

fn col_letters(mut c: u32) -> String {
    let mut s = Vec::new();
    while c > 0 {
        let r = (c - 1) % 26;
        s.push((b'A' + r as u8) as char);
        c = (c - 1) / 26;
    }
    s.iter().rev().collect()
}

/// `ref` with its cells carried by `shift`; Err(why) when one was deleted.
/// The sheet prefix and the `$` signs are kept as written.
fn moved_ref(r: &str, shift: &Shift) -> Result<Option<String>, String> {
    let (prefix, cells) = match r.rfind('!') {
        Some(i) => (&r[..=i], &r[i + 1..]),
        None => ("", r),
    };
    let mut parts = vec![];
    let mut changed = false;
    for part in cells.split(':') {
        let p = part.trim();
        let dcol = p.starts_with('$');
        let body = p.trim_start_matches('$');
        let letters: String = body.chars().take_while(|c| c.is_ascii_alphabetic()).collect();
        let rest = &body[letters.len()..];
        let drow = rest.starts_with('$');
        let Some((row, col)) = cell_pos(&format!("{letters}{}", rest.trim_start_matches('$'))) else { return Ok(None) };
        let nrow = match shift.rows.get(&row) {
            Some(Some(x)) => *x,
            Some(None) => return Err(tr(format!("la fila {row} ya no está en el libro (se eliminó en Excel)"), format!("row {row} is no longer in the workbook (deleted in Excel)"))),
            None => row, // past the end of the old sheet: as it was
        };
        let ncol = match shift.cols.get(&col) {
            Some(Some(x)) => *x,
            Some(None) => return Err(tr(format!("la columna {} ya no está en el libro (se eliminó en Excel)", col_letters(col)), format!("column {} is no longer in the workbook (deleted in Excel)", col_letters(col)))),
            None => col,
        };
        if nrow != row || ncol != col {
            changed = true;
        }
        parts.push(format!("{}{}{}{}", if dcol { "$" } else { "" }, col_letters(ncol), if drow { "$" } else { "" }, nrow));
    }
    Ok(changed.then(|| format!("{prefix}{}", parts.join(":"))))
}

#[derive(Serialize, Default)]
pub struct Track {
    /// The address the cell has now, when it moved.
    pub moved: Option<String>,
    /// Why it cannot be followed (its row or column was deleted).
    pub error: String,
}

/// Where the cells at `refs` went since the last photo of their sheets
/// (`project`: the main document's folder — each project keeps its own).
/// `commit` takes a new photo of those sheets afterwards: the compiler does
/// it once the document says the new addresses.
pub fn track(project: &str, path: &str, sheet: Option<String>, refs: &[String], commit: bool) -> Result<Vec<Track>, String> {
    let book = load(path)?;
    let st = stamp(Path::new(path))?;
    let now = format!("{}:{}", st.0, st.1);
    let mut photos = read_photos(project, path);
    let default = sheet.filter(|s| !s.is_empty()).unwrap_or_else(|| book.names.first().cloned().unwrap_or_default());
    let sheet_of = |r: &str| -> Option<String> {
        if book.defined.contains_key(&r.trim().to_lowercase()) {
            return None; // a defined name: Excel follows it itself
        }
        let (s, _, _) = parse_ref(r).ok()?;
        Some(s.unwrap_or_else(|| default.clone()))
    };
    let mut shifts: HashMap<String, Option<Shift>> = HashMap::new();
    let mut out = vec![];
    for r in refs {
        let Some(name) = sheet_of(r) else {
            out.push(Track::default());
            continue;
        };
        if photos.stamp != now && !shifts.contains_key(&name) {
            let sh = match (photos.sheets.get(&name), book.sheets.get(&name)) {
                (Some(old), Some(grid)) => shift_between(old, &photo_of(grid)),
                _ => None,
            };
            shifts.insert(name.clone(), sh);
        }
        out.push(match shifts.get(&name).and_then(|s| s.as_ref()) {
            Some(sh) => match moved_ref(r.trim(), sh) {
                Ok(m) => Track { moved: m, error: String::new() },
                Err(e) => Track { moved: None, error: e },
            },
            None => Track::default(),
        });
    }
    if commit {
        let mut names: Vec<String> = refs.iter().filter_map(|r| sheet_of(r)).collect();
        names.push(default.clone());
        names.sort();
        names.dedup();
        let mut changed = photos.stamp != now;
        for n in names {
            if let Some(g) = book.sheets.get(&n) {
                if changed || !photos.sheets.contains_key(&n) {
                    photos.sheets.insert(n, photo_of(g));
                    changed = true;
                }
            }
        }
        if changed {
            photos.stamp = now;
            write_photos(project, path, &photos);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn tmp(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("pyx-sheets-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        d.join(name)
    }

    fn xlsx(path: &Path) {
        let f = std::fs::File::create(path).unwrap();
        let mut z = zip::ZipWriter::new(f);
        let o = zip::write::SimpleFileOptions::default();
        let put = |z: &mut zip::ZipWriter<std::fs::File>, n: &str, s: &str| { z.start_file(n, o).unwrap(); z.write_all(s.as_bytes()).unwrap(); };
        put(&mut z, "xl/workbook.xml", r#"<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Datos" sheetId="1" r:id="rId1"/><sheet name="Cargas &amp; usos" sheetId="2" r:id="rId2"/></sheets><definedNames><definedName name="Caudal">Datos!$E$4</definedName><definedName name="Usos">'Cargas &amp; usos'!$B$2:$C$2</definedName><definedName name="_xlnm.Print_Area" localSheetId="0">Datos!$A$1:$F$9</definedName></definedNames></workbook>"#);
        put(&mut z, "xl/_rels/workbook.xml.rels", r#"<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>"#);
        put(&mut z, "xl/sharedStrings.xml", r#"<sst><si><t>S275</t></si><si><r><t>I+D </t></r><r><t>&amp; Co</t></r></si></sst>"#);
        put(&mut z, "xl/worksheets/sheet1.xml", r#"<worksheet><sheetData><row r="4"><c r="E4"><v>12.5</v></c><c r="F4" t="s"><v>0</v></c></row><row r="5"><c r="E5"><f>E4*2</f><v>25</v></c><c r="F5" t="s"><v>1</v></c></row></sheetData></worksheet>"#);
        put(&mut z, "xl/worksheets/sheet2.xml", r#"<worksheet><sheetData><row r="2"><c r="B2" t="inlineStr"><is><t>sobrecarga</t></is></c><c r="C2"><v>3.75</v></c></row></sheetData></worksheet>"#);
        z.finish().unwrap();
    }

    #[test]
    fn works_out_dragged_formulas_nested_ifs_with_text_and_errors() {
        let p = tmp("formulas.xlsx");
        {
            let f = std::fs::File::create(&p).unwrap();
            let mut z = zip::ZipWriter::new(f);
            let o = zip::write::SimpleFileOptions::default();
            let put = |z: &mut zip::ZipWriter<std::fs::File>, n: &str, s: &str| { z.start_file(n, o).unwrap(); z.write_all(s.as_bytes()).unwrap(); };
            put(&mut z, "xl/workbook.xml", r#"<workbook xmlns:r="r"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>"#);
            put(&mut z, "xl/_rels/workbook.xml.rels", r#"<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>"#);
            // row 65: sigma values; row 66: a nested IF dragged from D66 to G66 (shared formula, no saved results)
            put(&mut z, "xl/worksheets/sheet1.xml", r#"<worksheet><sheetData>
<row r="65"><c r="D65"><v>0.2</v></c><c r="E65"><v>0.45</v></c><c r="F65"><v>0.9</v></c><c r="G65"><v>3</v></c></row>
<row r="66"><c r="D66" t="str"><f t="shared" ref="D66:G66" si="0">IF(D65&lt;0.35,"muy bien",IF(D65&lt;0.5,"bien",IF(D65&lt;1,"moderadam.","mal")))</f></c><c r="E66" t="str"><f t="shared" si="0"/></c><c r="F66" t="str"><f t="shared" si="0"/></c><c r="G66" t="str"><f t="shared" si="0"/></c></row>
<row r="67"><c r="D67"><f>LOG(8,2)</f></c><c r="E67"><f>IFERROR(1/0,"—")</f></c><c r="F67"><f>1/0</f></c><c r="G67"><f>IF(D66="muy bien",1,0)</f></c><c r="H67"><f>STDEV.S(D65:G65)</f></c></row>
</sheetData></worksheet>"#);
            z.finish().unwrap();
        }
        let c = values(p.to_str().unwrap(), None, &["D66:G66".into(), "D67:H67".into()]).unwrap();
        let row = |i: usize| c[i].grid[0].iter().map(|v| match v { Value::String(s) => s.clone(), Value::Number(n) => format!("{}", n.as_f64().unwrap()), other => format!("{other}") }).collect::<Vec<_>>();
        assert_eq!(row(0), vec!["muy bien", "bien", "moderadam.", "mal"]);
        let r1 = row(1);
        assert_eq!(&r1[..4], &["3", "—", "#¡DIV/0!", "1"]);
        assert!(r1[4].starts_with("1.27"), "{r1:?}");
    }

    #[test]
    fn shifts_relative_references_only() {
        assert_eq!(shift_refs("IF(D65<0.35,\"A1\",$B$2+C$3+$D4+SUM(E1:E3))", 1, 2), "IF(F66<0.35,\"A1\",$B$2+E$3+$D5+SUM(G2:G4))");
        assert_eq!(shift_refs("'Hoja 1'!A1*LOG10(B2)", 0, 1), "'Hoja 1'!B1*LOG10(C2)");
    }

    #[test]
    fn gives_the_number_format_excel_shows_each_cell_with() {
        let p = tmp("formatos.xlsx");
        {
            let f = std::fs::File::create(&p).unwrap();
            let mut z = zip::ZipWriter::new(f);
            let o = zip::write::SimpleFileOptions::default();
            let put = |z: &mut zip::ZipWriter<std::fs::File>, n: &str, s: &str| { z.start_file(n, o).unwrap(); z.write_all(s.as_bytes()).unwrap(); };
            put(&mut z, "xl/workbook.xml", r#"<workbook xmlns:r="r"><sheets><sheet name="H" sheetId="1" r:id="rId1"/></sheets></workbook>"#);
            put(&mut z, "xl/_rels/workbook.xml.rels", r#"<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>"#);
            put(&mut z, "xl/styles.xml", r#"<styleSheet><numFmts count="1"><numFmt numFmtId="164" formatCode="0.000"/></numFmts><cellStyleXfs><xf numFmtId="4"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="20"/><xf numFmtId="164"/><xf numFmtId="9"/></cellXfs></styleSheet>"#);
            put(&mut z, "xl/worksheets/sheet1.xml", r#"<worksheet><sheetData><row r="1"><c r="A1" s="1"><v>0.415972222</v></c><c r="B1" s="2"><v>1.5</v></c><c r="C1" s="3"><v>0.25</v></c><c r="D1"><v>7</v></c></row></sheetData></worksheet>"#);
            z.finish().unwrap();
        }
        let c = values(p.to_str().unwrap(), None, &["A1:D1".into()]).unwrap();
        assert_eq!(c[0].formats, vec![vec![Some("h:mm".to_string()), Some("0.000".to_string()), Some("0%".to_string()), None]]);
    }

    #[test]
    fn reads_cells_ranges_formulas_and_sheets_of_an_xlsx() {
        let p = tmp("libro.xlsx");
        xlsx(&p);
        let refs: Vec<String> = ["E4", "E4:E5", "E4:F5", "F5", "'Cargas & usos'!B2:C2", "Nada!A1", "ZZ"].iter().map(|s| s.to_string()).collect();
        let v = values(p.to_str().unwrap(), Some("Datos".into()), &refs).unwrap();
        assert_eq!(v[0].grid, vec![vec![serde_json::json!(12.5)]]);
        assert_eq!(v[1].grid, vec![vec![serde_json::json!(12.5)], vec![serde_json::json!(25.0)]]); // a formula's saved result
        assert_eq!(v[2].grid[0][1], serde_json::json!("S275"));
        assert_eq!(v[3].grid, vec![vec![serde_json::json!("I+D & Co")]]);
        assert_eq!(v[4].grid, vec![vec![serde_json::json!("sobrecarga"), serde_json::json!(3.75)]]);
        assert!(!v[5].ok && v[5].error.contains("Datos"));
        assert!(!v[6].ok);
    }

    #[test]
    fn resolves_names_defined_in_the_workbook_and_lists_sheets() {
        let p = tmp("nombres.xlsx");
        xlsx(&p);
        let ps = p.to_string_lossy().to_string();
        let v = values(&ps, None, &["Caudal".into(), "usos".into(), "Nada".into()]).unwrap();
        assert_eq!(v[0].grid, vec![vec![serde_json::json!(12.5)]]);
        assert_eq!(v[1].grid, vec![vec![serde_json::json!("sobrecarga"), serde_json::json!(3.75)]]);
        assert!(!v[2].ok);
        assert_eq!(sheet_names(&ps).unwrap(), vec!["Datos".to_string(), "Cargas & usos".to_string()]);
    }

    #[test]
    fn merged_cells_missing_addresses_and_formulas_without_results() {
        let p = tmp("raro.xlsx");
        {
            let f = std::fs::File::create(&p).unwrap();
            let mut z = zip::ZipWriter::new(f);
            let o = zip::write::SimpleFileOptions::default();
            let put = |z: &mut zip::ZipWriter<std::fs::File>, n: &str, s: &str| { z.start_file(n, o).unwrap(); z.write_all(s.as_bytes()).unwrap(); };
            put(&mut z, "xl/workbook.xml", r#"<workbook xmlns:r="r"><sheets><sheet name="Sedimentos" sheetId="1" r:id="rId1"/></sheets></workbook>"#);
            put(&mut z, "xl/_rels/workbook.xml.rels", r#"<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>"#);
            put(&mut z, "xl/sharedStrings.xml", r#"<sst><si><t>arena</t></si></sst>"#);
            // C18:E18 merged (value in C18); row 2 has cells without r="…";
            // B4/B5 are formulas with no saved result.
            put(&mut z, "xl/worksheets/sheet1.xml", r#"<worksheet><sheetData>
              <row r="2"><c><v>1.5</v></c><c t="s"><v>0</v></c></row>
              <row r="3"><c r="A3"><v>2</v></c><c r="B3"><v>3</v></c></row>
              <row r="4"><c r="B4"><f>A3*B3+SUM(A3:B3)</f></c></row>
              <row r="5"><c r="B5"><f>ROUND(B4/7,2)&amp;" kg"</f></c><c r="C5"><f>VLOOKUP(A3,A3:B3,2)</f></c></row>
              <row r="18"><c r="C18"><v>42.7</v></c><c r="D18"/><c r="E18"/></row>
            </sheetData><mergeCells><mergeCell ref="C18:E18"/></mergeCells></worksheet>"#);
            z.finish().unwrap();
        }
        let ps = p.to_string_lossy().to_string();
        let v = values(&ps, Some("Sedimentos".into()), &["D18".into(), "A2".into(), "B2".into(), "B4".into(), "B5".into(), "C5".into()]).unwrap();
        assert_eq!(v[0].grid, vec![vec![serde_json::json!(42.7)]]);
        assert_eq!(v[1].grid, vec![vec![serde_json::json!(1.5)]]);
        assert_eq!(v[2].grid, vec![vec![serde_json::json!("arena")]]);
        assert_eq!(v[3].grid, vec![vec![serde_json::json!(11.0)]]);
        assert_eq!(v[4].grid, vec![vec![serde_json::json!("1.57 kg")]]);
        // shown as an error in the document (the table keeps its columns), with the reason
        assert!(v[5].ok && v[5].error.contains("VLOOKUP") && v[5].grid == vec![vec![serde_json::json!("#¡VALOR!")]], "{:?}", v[5].grid);
    }

    #[test]
    fn reads_a_spanish_csv_and_rereads_it_when_it_changes() {
        let p = tmp("cargas.csv");
        std::fs::write(&p, "carga;valor\nPeso propio;0,49\n\"Tablero; madera\";1.234,5\n").unwrap();
        let refs: Vec<String> = ["B2", "A3", "B3", "A1:B1"].iter().map(|s| s.to_string()).collect();
        let v = values(p.to_str().unwrap(), None, &refs).unwrap();
        assert_eq!(v[0].grid[0][0], serde_json::json!(0.49));
        assert_eq!(v[1].grid[0][0], serde_json::json!("Tablero; madera"));
        assert_eq!(v[2].grid[0][0], serde_json::json!(1234.5));
        assert_eq!(v[3].grid[0], vec![serde_json::json!("carga"), serde_json::json!("valor")]);
        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::write(&p, "carga;valor\nPeso propio;7\n").unwrap();
        let v = values(p.to_str().unwrap(), None, &["B2".to_string()]).unwrap();
        assert_eq!(v[0].grid[0][0], serde_json::json!(7.0));
    }

    fn photo(rows: &[&[&str]]) -> Photo {
        let mut g: Grid = HashMap::new();
        for (i, row) in rows.iter().enumerate() {
            for (j, v) in row.iter().enumerate() {
                if !v.is_empty() {
                    g.insert((i as u32 + 1, j as u32 + 1), number(v));
                }
            }
        }
        photo_of(&g)
    }

    #[test]
    fn a_cell_follows_inserted_and_deleted_rows_and_columns() {
        let old = photo(&[&["Perfil", "P1", "P2"], &["Mz", "0.5", "0.7"], &["s", "0.12", "0.13"], &["K", "1", "2"]]);
        // a column inserted before B and a row inserted before row 3
        let new = photo(&[&["Perfil", "", "P1", "P2"], &["Mz", "", "0.5", "0.7"], &["nueva", "", "9", "9"], &["s", "", "0.12", "0.13"], &["K", "", "1", "2"]]);
        let sh = shift_between(&old, &new).expect("moved");
        assert_eq!(moved_ref("B2", &sh).unwrap(), Some("C2".into()));
        assert_eq!(moved_ref("C3", &sh).unwrap(), Some("D4".into()));
        assert_eq!(moved_ref("Datos!$B$4:C4", &sh).unwrap(), Some("Datos!$C$5:D5".into()));
        assert_eq!(moved_ref("A1", &sh).unwrap(), None);
        // the row of «s» deleted
        let gone = photo(&[&["Perfil", "P1", "P2"], &["Mz", "0.5", "0.7"], &["K", "1", "2"]]);
        let sh = shift_between(&old, &gone).expect("moved");
        assert!(moved_ref("B3", &sh).is_err());
        assert_eq!(moved_ref("B4", &sh).unwrap(), Some("B3".into()));
        // a value edited in place: nothing moves
        let edited = photo(&[&["Perfil", "P1", "P2"], &["Mz", "0.5", "0.8"], &["s", "0.12", "0.13"], &["K", "1", "2"]]);
        assert!(shift_between(&old, &edited).is_none());
    }

    #[test]
    fn track_follows_a_column_inserted_in_the_file() {
        let p = tmp("ancla.csv");
        std::fs::write(&p, "Perfil;P1;P2\nMz;0,5;0,7\ns;0,12;0,13\n").unwrap();
        let path = p.to_string_lossy().to_string();
        let proj = format!("proj-{}", std::process::id());
        let refs = vec!["B2".to_string(), "C3".to_string()];
        let first = track(&proj, &path, None, &refs, true).unwrap();
        assert!(first.iter().all(|t| t.moved.is_none()));
        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::write(&p, "Perfil;Nueva;P1;P2\nMz;;0,5;0,7\ns;;0,12;0,13\n").unwrap();
        let t = track(&proj, &path, None, &refs, false).unwrap();
        assert_eq!(t[0].moved.as_deref(), Some("C2"));
        assert_eq!(t[1].moved.as_deref(), Some("D3"));
        // after the commit (the document says C2 / D3), nothing moves any more
        track(&proj, &path, None, &["C2".to_string(), "D3".to_string()], true).unwrap();
        let again = track(&proj, &path, None, &["C2".to_string()], false).unwrap();
        assert!(again[0].moved.is_none());
        let _ = std::fs::remove_file(photos_file(&proj, &path));
    }
}
