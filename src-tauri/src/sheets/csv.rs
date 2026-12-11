//! Reading .csv files as a sheet.

use super::*;

/* ---------------- .csv ---------------- */

pub(crate) fn decode(bytes: &[u8]) -> String {
    let b = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    match std::str::from_utf8(b) {
        Ok(s) => s.to_string(),
        Err(_) => b.iter().map(|&c| c as char).collect(), // Latin-1 / Windows-1252
    }
}

pub(crate) fn csv_value(field: &str, decimal_comma: bool) -> Option<Value> {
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

pub(crate) fn read_csv(p: &Path) -> Result<Book, String> {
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
