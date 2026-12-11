//! Anchors: a \celda follows its cell when rows and columns move in Excel.

use super::*;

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

pub(crate) fn fnv(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in bytes {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

pub(crate) fn value_hash(v: &Value) -> Option<u64> {
    match v {
        Value::Null => None,
        Value::String(s) if s.is_empty() => None,
        Value::String(s) => Some(fnv(s.as_bytes())),
        other => Some(fnv(other.to_string().as_bytes())),
    }
}

#[derive(serde::Serialize, serde::Deserialize, Default, Clone)]
pub(crate) struct Photo {
    /// (row, col, hash of the value) of every cell with a value.
    pub(crate) cells: Vec<(u32, u32, u64)>,
}

#[derive(serde::Serialize, serde::Deserialize, Default)]
pub(crate) struct Photos {
    pub(crate) stamp: String,
    pub(crate) sheets: HashMap<String, Photo>,
}

pub(crate) fn photo_of(grid: &Grid) -> Photo {
    let mut cells: Vec<(u32, u32, u64)> = grid.iter().filter_map(|(&(r, c), v)| value_hash(v).map(|h| (r, c, h))).collect();
    cells.sort_unstable();
    Photo { cells }
}

pub(crate) fn photos_file(project: &str, path: &str) -> std::path::PathBuf {
    let key = format!("{:016x}", fnv(format!("{}\u{0}{}", project.to_lowercase(), path.to_lowercase()).as_bytes()));
    crate::config::user_dir().join("anclas").join(format!("{key}.json"))
}

pub(crate) fn read_photos(project: &str, path: &str) -> Photos {
    std::fs::read_to_string(photos_file(project, path)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

pub(crate) fn write_photos(project: &str, path: &str, p: &Photos) {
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
pub(crate) fn align<F: Fn(usize, usize) -> f64>(n: usize, m: usize, sim: F, min: f64) -> Vec<Option<usize>> {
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
pub(crate) fn overlap(a: &[u64], b: &[u64]) -> f64 {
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
pub(crate) fn align_rows(a: &[u64], b: &[u64]) -> Vec<Option<usize>> {
    let mut out = vec![None; a.len()];
    rows_between(a, b, 0, a.len(), 0, b.len(), &mut out, 0);
    out
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn rows_between(a: &[u64], b: &[u64], a0: usize, a1: usize, b0: usize, b1: usize, out: &mut Vec<Option<usize>>, depth: u32) {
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
pub(crate) struct Shift {
    pub(crate) rows: HashMap<u32, Option<u32>>,
    pub(crate) cols: HashMap<u32, Option<u32>>,
}

pub(crate) fn shift_between(old: &Photo, new: &Photo) -> Option<Shift> {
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

pub(crate) fn col_letters(mut c: u32) -> String {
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
pub(crate) fn moved_ref(r: &str, shift: &Shift) -> Result<Option<String>, String> {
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
