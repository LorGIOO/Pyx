//! Reading .xlsx workbooks: sheets, shared strings, styles and cached values.

use super::*;

/* ---------------- .xlsx ---------------- */

pub(crate) fn zip_text(z: &mut zip::ZipArchive<std::fs::File>, name: &str) -> Option<String> {
    let mut f = z.by_name(name).ok()?;
    let mut s = String::new();
    f.read_to_string(&mut s).ok()?;
    Some(s)
}

pub(crate) fn entity(name: &str) -> String {
    match name {
        "amp" => "&".into(),
        "lt" => "<".into(),
        "gt" => ">".into(),
        "quot" => "\"".into(),
        "apos" => "'".into(),
        n if n.starts_with('#') => {
            let s = &n[1..];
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

pub(crate) fn attr(e: &quick_xml::events::BytesStart, key: &str) -> Option<String> {
    e.attributes().flatten().find(|a| a.key.as_ref() == key || a.key.local_name().as_ref() == key).map(|a| {
        let raw = a.value.to_string();
        raw.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&")
    })
}

pub(crate) fn shared_strings(xml: &str) -> Vec<String> {
    let mut r = Reader::from_str(xml);
    let mut out = Vec::new();
    let (mut cur, mut in_t, mut in_si, mut in_ph) = (String::new(), false, false, false);
    loop {
        match r.read_event() {
            Ok(Event::Start(e)) => match e.local_name().as_ref() {
                "si" => { in_si = true; cur.clear(); }
                "t" if in_si && !in_ph => in_t = true,
                "rPh" => in_ph = true, // phonetic guide: not part of the text
                _ => {}
            },
            Ok(Event::End(e)) => match e.local_name().as_ref() {
                "si" => { in_si = false; out.push(std::mem::take(&mut cur)); }
                "t" => in_t = false,
                "rPh" => in_ph = false,
                _ => {}
            },
            Ok(Event::Empty(e)) if e.local_name().as_ref() == "si" => out.push(String::new()),
            Ok(Event::Text(t)) if in_t => cur.push_str(&t),
            Ok(Event::GeneralRef(g)) if in_t => cur.push_str(&entity(&g)),
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    out
}

pub(crate) fn cell_pos(r: &str) -> Option<(u32, u32)> {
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

pub(crate) fn number(s: &str) -> Value {
    s.trim().parse::<f64>().ok().and_then(serde_json::Number::from_f64).map(Value::Number).unwrap_or_else(|| Value::String(s.to_string()))
}

pub(crate) fn sheet_cells(xml: &str, strings: &[String]) -> (Grid, SheetExtra) {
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
        let p = attr(e, "r").and_then(|s| cell_pos(&s)).unwrap_or((row_no.max(1), *col_no + 1));
        *col_no = p.1;
        Some(p)
    };
    loop {
        match r.read_event() {
            Ok(Event::Start(e)) => match e.local_name().as_ref() {
                "row" => {
                    row_no = attr(&e, "r").and_then(|s| s.parse().ok()).unwrap_or(row_no + 1);
                    col_no = 0;
                }
                "c" => {
                    pos = open_cell(&e, row_no, &mut col_no);
                    if let (Some(p), Some(st)) = (pos, attr(&e, "s").and_then(|v| v.parse::<usize>().ok())) {
                        if st > 0 {
                            extra.styles.insert(p, st);
                        }
                    }
                    kind = attr(&e, "t").unwrap_or_default();
                    text.clear();
                    formula.clear();
                    shared_si = None;
                }
                "v" => in_v = true,
                "t" => in_t = true,
                "f" => {
                    in_f = true;
                    shared_si = (attr(&e, "t").as_deref() == Some("shared")).then(|| attr(&e, "si")).flatten();
                }
                _ => {}
            },
            Ok(Event::Empty(e)) => match e.local_name().as_ref() {
                "row" => {
                    row_no = attr(&e, "r").and_then(|s| s.parse().ok()).unwrap_or(row_no + 1);
                    col_no = 0;
                }
                "c" => {
                    let _ = open_cell(&e, row_no, &mut col_no);
                }
                "f" => {
                    if attr(&e, "t").as_deref() == Some("shared") {
                        shared_si = attr(&e, "si");
                    }
                }
                "mergeCell" => {
                    if let Some(rf) = attr(&e, "ref") {
                        let mut it = rf.split(':');
                        if let (Some(a), Some(b)) = (it.next().and_then(cell_pos), it.next().and_then(cell_pos)) {
                            extra.merges.push((a.0.min(b.0), a.1.min(b.1), a.0.max(b.0), a.1.max(b.1)));
                        }
                    }
                }
                _ => {}
            },
            Ok(Event::End(e)) => match e.local_name().as_ref() {
                "v" => in_v = false,
                "t" => in_t = false,
                "f" => in_f = false,
                "c" => {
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
            Ok(Event::Text(t)) if in_f => formula.push_str(&t),
            Ok(Event::GeneralRef(gr)) if in_f => formula.push_str(&entity(&gr)),
            Ok(Event::Text(t)) if in_v || in_t => text.push_str(&t),
            Ok(Event::GeneralRef(gr)) if in_v || in_t => text.push_str(&entity(&gr)),
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    (g, extra)
}

/// A merged area shows the value of its top-left cell in every cell of it:
/// `\celda{D18}` on a cell merged with C18 reads C18.
pub(crate) fn spread_merges(g: &mut Grid, merges: &[(u32, u32, u32, u32)]) {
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
