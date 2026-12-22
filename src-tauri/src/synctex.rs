//! SyncTeX read directly from the `.synctex.gz` index, without the `synctex`
//! program.
//!
//! Every Ctrl+click (both ways) and every "PDF follows what you write" used
//! to START the `synctex` command-line tool. That cost a process launch each
//! time, and it does not exist at all next to Tectonic, which ships no such
//! tool — so SyncTeX simply did not work with that engine. The index is a
//! documented text format (gzip-compressed); reading it here answers in a
//! fraction of a millisecond once it is parsed, and the parse is cached until
//! the next compile rewrites the file. The command-line tool stays as the
//! fallback (latex.rs) for anything this reader cannot answer.
//!
//! Units: positions are TeX scaled points (sp); 1 PDF point (bp) is
//! 65781.76 sp. `Unit:` and `Magnification:` scale them, `X/Y Offset:` shift
//! them — the same arithmetic the official parser does, checked against its
//! answers in the tests below.

use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

const SP_PER_BP: f64 = 65781.76;

#[derive(Clone, Copy, Debug)]
struct Rec {
    /// `(` / `[` box, `h` / `v` void box, or a point record (`g k $ x`…).
    kind: u8,
    page: u32,
    tag: u32,
    line: u32,
    h: f64,
    v: f64,
    w: f64,
    ht: f64,
    dp: f64,
    /// Index of the box (`(` or `[`) it sits directly in, if any.
    up: Option<usize>,
}

/// A table row as TeX built it: a box per COLUMN — empty cells and the
/// columns under a \multicolumn included — so the position of a cell is known
/// even when nothing is printed in it.
#[derive(serde::Serialize, Clone, Debug)]
pub struct TableRow {
    /// Source line where its first cell ends (its `&`; a `\\` may give the next
    /// line, because LaTeX looks past it for a `[`).
    pub line: u32,
    pub top: f64,
    pub bottom: f64,
    /// (left edge, width) of each column.
    pub cells: Vec<(f64, f64)>,
}

/// What may be a table around a point of the page, and where in it the point is.
#[derive(serde::Serialize, Clone, Debug)]
pub struct TableHit {
    pub input: String,
    pub row: usize,
    pub col: usize,
    pub rows: Vec<TableRow>,
}

#[derive(Default)]
pub struct Index {
    inputs: HashMap<u32, String>,
    recs: Vec<Rec>,
}

fn norm(p: &str) -> String {
    let s = p.replace('\\', "/").replace("/./", "/");
    let s = s.strip_prefix("./").unwrap_or(&s).to_string();
    if cfg!(windows) { s.to_lowercase() } else { s }
}

fn base(p: &str) -> String {
    norm(p).rsplit('/').next().unwrap_or("").to_lowercase()
}

/// Parse the text of a SyncTeX file.
pub fn parse(text: &str) -> Index {
    let mut idx = Index::default();
    let (mut unit, mut mag, mut xo, mut yo) = (1.0f64, 1000.0f64, 0.0f64, 0.0f64);
    let mut page = 0u32;
    let mut stack: Vec<usize> = Vec::new();
    let mut in_content = false;
    for line in text.lines() {
        if !in_content {
            if let Some(r) = line.strip_prefix("Input:") {
                if let Some((n, p)) = r.split_once(':') {
                    if let Ok(n) = n.parse() {
                        idx.inputs.insert(n, p.to_string());
                    }
                }
            } else if let Some(r) = line.strip_prefix("Unit:") {
                unit = r.trim().parse().unwrap_or(1.0);
            } else if let Some(r) = line.strip_prefix("Magnification:") {
                mag = r.trim().parse().unwrap_or(1000.0);
            } else if let Some(r) = line.strip_prefix("X Offset:") {
                xo = r.trim().parse().unwrap_or(0.0);
            } else if let Some(r) = line.strip_prefix("Y Offset:") {
                yo = r.trim().parse().unwrap_or(0.0);
            } else if line.starts_with("Content:") {
                in_content = true;
            }
            continue;
        }
        let Some(&k) = line.as_bytes().first() else { continue };
        match k {
            b'{' => {
                page = line[1..].trim().parse().unwrap_or(page + 1);
                stack.clear();
            }
            b'}' => stack.clear(),
            b')' | b']' => {
                stack.pop();
            }
            b'(' | b'[' | b'h' | b'v' | b'g' | b'k' | b'$' | b'x' => {
                if let Some(rec) = record(line, k, page, unit * mag / 1000.0, xo, yo) {
                    idx.recs.push(Rec { up: stack.last().copied(), ..rec });
                    if k == b'(' || k == b'[' {
                        stack.push(idx.recs.len() - 1);
                    }
                }
            }
            b'I' => {
                // An input declared after the content started.
                if let Some(r) = line.strip_prefix("Input:") {
                    if let Some((n, p)) = r.split_once(':') {
                        if let Ok(n) = n.parse() {
                            idx.inputs.insert(n, p.to_string());
                        }
                    }
                }
            }
            _ => {}
        }
    }
    idx
}

/// `K tag,line[,col]:h,v[:W,H,D]`
fn record(line: &str, kind: u8, page: u32, scale: f64, xo: f64, yo: f64) -> Option<Rec> {
    let body = &line[1..];
    let (link, rest) = body.split_once(':')?;
    let mut lk = link.split(',');
    let tag = lk.next()?.trim().parse().ok()?;
    let ln = lk.next()?.trim().parse().ok()?;
    let mut parts = rest.split(':');
    let mut hv = parts.next()?.split(',');
    let h: f64 = hv.next()?.trim().parse().ok()?;
    let v: f64 = hv.next()?.trim().parse().ok()?;
    let (mut w, mut ht, mut dp) = (0.0, 0.0, 0.0);
    if let Some(dims) = parts.next() {
        // A kern carries one dimension, its width; a box three (W,H,D).
        let mut d = dims.split(',');
        w = d.next().and_then(|s| s.trim().parse().ok()).unwrap_or(0.0);
        ht = d.next().and_then(|s| s.trim().parse().ok()).unwrap_or(0.0);
        dp = d.next().and_then(|s| s.trim().parse().ok()).unwrap_or(0.0);
    }
    let bp = |x: f64| x * scale / SP_PER_BP;
    Some(Rec {
        kind,
        page,
        tag,
        line: ln,
        h: bp(h + xo),
        v: bp(v + yo),
        w: bp(w),
        ht: bp(ht),
        dp: bp(dp),
        up: None,
    })
}

impl Index {
    /// The enclosing HBOX: only those contain the lines of text an inverse
    /// search looks for.
    fn hbox(&self, r: &Rec) -> Option<usize> {
        let mut up = r.up;
        while let Some(i) = up {
            if self.recs[i].kind == b'(' {
                return up;
            }
            up = self.recs[i].up;
        }
        None
    }

    /// The possible table rows around a point, innermost first. In TeX a row is
    /// an hbox, directly in a vbox, whose children are one box per column; the
    /// other rows of the table are its siblings with as many columns and the
    /// same width. A line of a paragraph can look like that too: the caller
    /// checks it against the source.
    pub fn tables_at(&self, page: u32, x: f64, y: f64) -> Vec<TableHit> {
        // The records of the page (they come page after page); `i` below is
        // a position in this slice, `local` turns an index of `recs` into one.
        let start = self.recs.partition_point(|r| r.page < page);
        let end = self.recs.partition_point(|r| r.page <= page);
        let recs = &self.recs[start..end];
        let local = |up: Option<usize>| up.and_then(|u| u.checked_sub(start));

        // What \resizebox and \scalebox shrink is recorded at its natural size.
        // graphics puts it in a box of no width, in another one as high as the
        // RESULT, in the box of the result: that gives the scale. Per record:
        // the result's box it is drawn in, and the scale in each direction.
        let mut scaled: Vec<Option<(usize, f64, f64)>> = Vec::with_capacity(recs.len());
        for (i, r) in recs.iter().enumerate() {
            let outer = local(r.up);
            let own = || {
                let z = outer.filter(|&z| r.kind == b'(' && r.w == 0.0 && recs[z].w == 0.0)?;
                let s = local(recs[z].up)?;
                let inner = recs.get(i + 1).filter(|b| local(b.up) == Some(i) && b.w > 0.0)?;
                let (big, small) = (recs[s].ht + recs[s].dp, r.ht + r.dp);
                let same = (recs[s].ht - recs[z].ht).abs() + (recs[s].dp - recs[z].dp).abs() < 0.01;
                (same && small > 0.0 && big > 0.0 && recs[s].w > 0.0 && (big - small).abs() > 0.01)
                    .then(|| (s, recs[s].w / inner.w, big / small))
            };
            scaled.push(own().or_else(|| scaled[outer?]));
        }
        // Where a point of record `i` really is on the page.
        let place = |i: usize, mut x: f64, mut y: f64| {
            let mut by = scaled[i];
            while let Some((s, kx, ky)) = by {
                x = recs[s].h + (x - recs[s].h) * kx;
                y = recs[s].v + (y - recs[s].v) * ky;
                by = scaled[s];
            }
            (x, y)
        };
        let rect = |i: usize| {
            let r = &recs[i];
            (place(i, r.h, r.v - r.ht), place(i, r.h + r.w, r.v + r.dp))
        };

        // Rules (\cline, \cmidrule) are rows as well, a fraction of a point high.
        let is_row = |i: usize| {
            let r = &recs[i];
            r.kind == b'(' && r.ht + r.dp > 2.0 && local(r.up).is_some_and(|u| recs[u].kind == b'[')
        };
        let mut hits: Vec<usize> = (0..recs.len())
            .filter(|&i| {
                is_row(i) && {
                    let ((x0, y0), (x1, y1)) = rect(i);
                    x0 <= x && x <= x1 && y0 <= y && y <= y1
                }
            })
            .collect();
        let area = |i: usize| recs[i].w * (recs[i].ht + recs[i].dp);
        hits.sort_by(|&a, &b| area(a).total_cmp(&area(b)));

        // The rows beside each hit, and the boxes in every one of those rows.
        let bodies: Vec<Option<usize>> = hits.iter().map(|&i| local(recs[i].up)).collect();
        let mut cells: HashMap<usize, (u32, Vec<(f64, f64)>)> =
            (0..recs.len()).filter(|&i| is_row(i) && bodies.contains(&local(recs[i].up))).map(|i| (i, (recs[i].line, Vec::new()))).collect();
        for (i, r) in recs.iter().enumerate() {
            let Some(row) = local(r.up).filter(|_| matches!(r.kind, b'(' | b'[' | b'h' | b'v')) else { continue };
            let Some((line, v)) = cells.get_mut(&row) else { continue };
            let x0 = place(i, r.h, r.v).0;
            v.push((x0, place(i, r.h + r.w, r.v).0 - x0));
            if r.kind == b'(' {
                *line = r.line.min(*line);
            }
        }
        for (&i, (_, v)) in cells.iter_mut() {
            // tabularray lays one more box, as wide as the row, over it.
            let ((x0, _), (x1, _)) = rect(i);
            if v.len() > 1 {
                v.retain(|c| c.1 < x1 - x0 - 0.01);
            }
        }
        hits.iter()
            .filter_map(|&i| {
                let (r, mine) = (&recs[i], &cells[&i].1);
                let mut rows: Vec<usize> = cells
                    .iter()
                    .filter(|(&j, c)| recs[j].up == r.up && c.1.len() == mine.len() && (recs[j].w - r.w).abs() < 0.5 && recs[j].tag == r.tag)
                    .map(|(&j, _)| j)
                    .collect();
                rows.sort_unstable();
                Some(TableHit {
                    input: self.inputs.get(&r.tag)?.clone(),
                    row: rows.iter().position(|&j| j == i)?,
                    col: mine.iter().rposition(|c| c.0 <= x)?,
                    rows: rows
                        .iter()
                        .map(|&j| {
                            let (line, cells) = cells[&j].clone();
                            let ((_, top), (_, bottom)) = rect(j);
                            TableRow { line, top, bottom, cells }
                        })
                        .collect(),
                })
            })
            .collect()
    }

    fn tags_for(&self, tex: &str) -> Vec<u32> {
        let want = norm(tex);
        let exact: Vec<u32> = self.inputs.iter().filter(|(_, p)| norm(p) == want).map(|(t, _)| *t).collect();
        if !exact.is_empty() {
            return exact;
        }
        let b = base(tex);
        self.inputs.iter().filter(|(_, p)| base(p) == b).map(|(t, _)| *t).collect()
    }

    /// Source line → (page, x, y) in PDF points from the page's top-left,
    /// chosen the way the official tool chooses — the first record of the
    /// line in document order, skipping what is not really "on" that line:
    ///   - boxes of zero height and depth (the empty row TeX opens before a
    ///     display formula), and everything inside them;
    ///   - the fillers at the RIGHT EDGE of a row: the glue and kern closing a
    ///     paragraph's last line carry the line that ENDED the paragraph (a
    ///     formula, a blank line) and would send it to the paragraph before;
    ///   - a kern's visible position is its LEFT edge (h − width);
    ///   - a blank or comment-only source line means the next line with
    ///     content (`source` is the file's text, when it can be read).
    ///
    /// Checked against the `synctex` tool on every line of a test document.
    pub fn view_in(&self, tex: &str, line: u32, source: Option<&str>) -> Option<(u32, f64, f64)> {
        let tags = self.tags_for(tex);
        if tags.is_empty() {
            return None;
        }
        let mut line = line;
        if let Some(src) = source {
            let lines: Vec<&str> = src.lines().collect();
            let blank = |l: u32| {
                lines.get(l.saturating_sub(1) as usize).map(|t| {
                    let t = t.trim_start();
                    t.is_empty() || t.starts_with('%')
                })
            };
            let mut n = 0;
            while blank(line) == Some(true) && n < 200 {
                line += 1;
                n += 1;
            }
        }
        let is_box = |r: &Rec| matches!(r.kind, b'(' | b'[' | b'h' | b'v');
        let empty = |r: &Rec| r.ht + r.dp <= 0.0;
        let useful = |r: &&Rec| {
            if r.kind == b'[' || (is_box(r) && empty(r)) {
                return false;
            }
            match self.hbox(r).map(|p| &self.recs[p]) {
                Some(b) if empty(b) => false,
                Some(b) if !is_box(r) && r.h >= b.h + b.w - 0.5 => false,
                _ => true,
            }
        };
        let mine = || self.recs.iter().filter(|r| tags.contains(&r.tag) && r.page > 0).filter(useful);
        let at = |r: &Rec| (r.page, if r.kind == b'k' { r.h - r.w } else { r.h }, r.v);
        if let Some(r) = mine().find(|r| r.line == line) {
            return Some(at(r));
        }
        let target = mine()
            .map(|r| r.line)
            .filter(|&l| l > line)
            .min()
            .or_else(|| mine().map(|r| r.line).filter(|&l| l < line).max())?;
        mine().find(|r| r.line == target).map(at)
    }

    /// `view_in`, reading the source file from disk for the blank-line rule.
    pub fn view(&self, tex: &str, line: u32) -> Option<(u32, f64, f64)> {
        let src = std::fs::read_to_string(tex).ok();
        self.view_in(tex, line, src.as_deref())
    }

    /// (page, x, y) → (input file, line), the way the official tool answers:
    ///   - the innermost non-empty hbox containing the point — or, in the gap
    ///     between rows, the row BELOW (the one the eye is moving to), and the
    ///     nearest row above only when there is none below;
    ///   - inside it, the text run that starts at or before x (a kern by its
    ///     left edge), or the row's FIRST run when x is in the left margin: the
    ///     box itself carries the line where its paragraph ended, not where
    ///     this row's words come from.
    pub fn edit(&self, page: u32, x: f64, y: f64) -> Option<(String, u32)> {
        let boxes: Vec<(usize, &Rec)> = self
            .recs
            .iter()
            .enumerate()
            .filter(|(_, r)| r.page == page && r.kind == b'(' && r.ht + r.dp > 0.0)
            .collect();
        let inside = |r: &Rec| r.h <= x && x <= r.h + r.w && r.v - r.ht <= y && y <= r.v + r.dp;
        let area = |r: &Rec| r.w * (r.ht + r.dp);
        let hit = boxes
            .iter()
            .filter(|(_, r)| inside(r))
            .min_by(|a, b| area(a.1).total_cmp(&area(b.1)))
            .or_else(|| {
                let hdist = |r: &Rec| if x < r.h { r.h - x } else if x > r.h + r.w { x - r.h - r.w } else { 0.0 };
                let below = boxes
                    .iter()
                    .filter(|(_, r)| r.v - r.ht >= y)
                    .min_by(|a, b| ((a.1.v - a.1.ht - y) * 1000.0 + hdist(a.1)).total_cmp(&((b.1.v - b.1.ht - y) * 1000.0 + hdist(b.1))));
                below.or_else(|| {
                    boxes
                        .iter()
                        .filter(|(_, r)| r.v + r.dp <= y)
                        .min_by(|a, b| ((y - a.1.v - a.1.dp) * 1000.0 + hdist(a.1)).total_cmp(&((y - b.1.v - b.1.dp) * 1000.0 + hdist(b.1))))
                })
            });
        // A page with no row of text at all — a full-page figure, a plan
        // brought in with \includepdf, a page that is one big table box: there
        // is no row to pick, and the click used to do nothing. Answer with
        // whatever TeX recorded nearest the point, which carries the line of
        // the command that put the page there.
        let Some(hit) = hit else {
            let dist = |r: &Rec| {
                let dx = if x < r.h { r.h - x } else if x > r.h + r.w { x - r.h - r.w } else { 0.0 };
                let dy = if y < r.v - r.ht { r.v - r.ht - y } else if y > r.v + r.dp { y - r.v - r.dp } else { 0.0 };
                dx.hypot(dy)
            };
            let rec = self
                .recs
                .iter()
                .filter(|r| r.page == page && r.line > 0 && self.inputs.contains_key(&r.tag))
                .min_by(|a, c| dist(a).total_cmp(&dist(c)))?;
            return Some((self.inputs.get(&rec.tag)?.clone(), rec.line));
        };
        let (bi, b) = *hit;
        let vis = |r: &Rec| if r.kind == b'k' { r.h - r.w } else { r.h };
        let runs: Vec<&Rec> = self
            .recs
            .iter()
            // Not the fillers at the row's right edge (see `view_in`).
            .filter(|r| !matches!(r.kind, b'(' | b'[') && r.h < b.h + b.w - 0.5 && self.hbox(r) == Some(bi))
            .collect();
        let rec = runs
            .iter()
            .filter(|r| vis(r) <= x)
            .max_by(|a, c| vis(a).total_cmp(&vis(c)))
            .or_else(|| runs.iter().min_by(|a, c| vis(a).total_cmp(&vis(c))))
            .copied()
            .unwrap_or(b);
        let input = self.inputs.get(&rec.tag)?.clone();
        Some((input, rec.line))
    }
}

/// The index next to a PDF, parsed once per version of the file.
static CACHE: Mutex<Option<(PathBuf, std::time::SystemTime, Arc<Index>)>> = Mutex::new(None);

pub fn index_for(pdf: &str) -> Option<Arc<Index>> {
    let pdf = Path::new(pdf);
    let stem = pdf.with_extension("");
    let gz = PathBuf::from(format!("{}.synctex.gz", stem.display()));
    let plain = PathBuf::from(format!("{}.synctex", stem.display()));
    let (path, zipped) = if gz.exists() { (gz, true) } else if plain.exists() { (plain, false) } else { return None };
    let mtime = std::fs::metadata(&path).and_then(|m| m.modified()).ok()?;
    if let Ok(g) = CACHE.lock() {
        if let Some((p, t, idx)) = g.as_ref() {
            if *p == path && *t == mtime {
                return Some(idx.clone());
            }
        }
    }
    let bytes = std::fs::read(&path).ok()?;
    let text = if zipped {
        let mut s = String::new();
        flate2::read::GzDecoder::new(&bytes[..]).read_to_string(&mut s).ok()?;
        s
    } else {
        String::from_utf8_lossy(&bytes).into_owned()
    };
    let idx = Arc::new(parse(&text));
    if let Ok(mut g) = CACHE.lock() {
        *g = Some((path, mtime, idx.clone()));
    }
    Some(idx)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn cli(args: &[String]) -> String {
        let out = Command::new("synctex").args(args).output().expect("synctex");
        String::from_utf8_lossy(&out.stdout).to_string()
    }
    fn field(out: &str, k: &str) -> Option<String> {
        out.lines().find_map(|l| l.strip_prefix(k).map(|v| v.trim().to_string()))
    }

    /// Rows and columns of real tables, empty and merged cells included.
    #[test]
    fn finds_the_cell_of_a_table() {
        if !Command::new("xelatex").arg("--version").output().is_ok_and(|o| o.status.success()) {
            return;
        }
        let dir = std::env::temp_dir().join(format!("pyx-stx-tab-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let body = "\\documentclass{article}\n\\begin{document}\nTexto.\n\n\\begin{tabular}{|l|c|r|}\n\\hline\nA & B & C \\\\ \\cline{1-2}\n\\multicolumn{2}{|c|}{ancha} & x \\\\\n & & \\\\\n\\hline\n\\end{tabular}\n\\end{document}\n";
        std::fs::write(dir.join("t.tex"), body).unwrap();
        Command::new("xelatex").current_dir(&dir).args(["-interaction=nonstopmode", "-synctex=1", "t.tex"]).output().unwrap();
        let idx = index_for(&dir.join("t.pdf").to_string_lossy()).expect("indice");
        // Any cell of the table: the row box with three children.
        let row = idx.recs.iter().find(|r| r.kind == b'(' && r.line == 7).unwrap();
        let t = idx.tables_at(1, row.h + 1.0, row.v)[0].clone();
        assert_eq!(t.rows.iter().map(|r| r.line).collect::<Vec<_>>(), [7, 8, 9], "la línea de \\cline no es una fila");
        for (i, r) in t.rows.iter().enumerate() {
            assert_eq!(r.cells.len(), 3);
            for (k, c) in r.cells.iter().enumerate() {
                let hit = idx.tables_at(1, c.0 + c.1 / 2.0, (r.top + r.bottom) / 2.0)[0].clone();
                assert_eq!((hit.row, hit.col), (i, k));
            }
        }
        // Enlarged by \resizebox: the cells are where they are printed.
        let body = "\\documentclass{article}\n\\usepackage{graphicx}\n\\begin{document}\n\\noindent\\resizebox{300pt}{!}{\\begin{tabular}{@{}p{50pt}@{}p{50pt}@{}}\nA & B \\\\\nC & D \\\\\n\\end{tabular}}\n\\end{document}\n";
        std::fs::write(dir.join("r.tex"), body).unwrap();
        Command::new("xelatex").current_dir(&dir).args(["-interaction=nonstopmode", "-synctex=1", "r.tex"]).output().unwrap();
        let idx = index_for(&dir.join("r.pdf").to_string_lossy()).expect("indice");
        let left = idx.recs.iter().find(|r| r.kind == b'(' && (r.w - 298.9).abs() < 0.2).expect("caja").clone();
        let t = idx.tables_at(1, left.h + 200.0, left.v + left.dp - 5.0).into_iter().find(|t| t.rows[0].cells.len() == 2).unwrap();
        assert_eq!((t.row, t.col, t.rows.len()), (1, 1, 2));
        assert!((t.rows[1].cells[1].0 - left.h - 149.4).abs() < 0.5 && (t.rows[1].cells[1].1 - 149.4).abs() < 0.5);
        assert!(idx.tables_at(1, 5.0, 5.0).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The reader against the official `synctex` tool on a real document:
    /// several pages, an \input chapter, display math, a list. Forward search
    /// must land on the same page and point for every line; inverse search on
    /// the same line for (nearly) every point of a grid over every page.
    #[test]
    fn answers_like_the_official_tool() {
        let has = |c: &str| Command::new(c).arg("--version").output().map(|o| o.status.success()).unwrap_or(false);
        if !has("xelatex") || !has("synctex") {
            return;
        }
        let dir = std::env::temp_dir().join(format!("pyx-stx-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mut body = String::from("\\documentclass{article}\n\\begin{document}\n\\section{Uno}\n");
        for i in 0..40 {
            body.push_str(&format!("Parrafo {i} con bastante texto para ocupar varias lineas y obligar a cortar el renglon en algun punto razonable.\n\n"));
            if i % 7 == 3 {
                body.push_str("\\[ E = mc^2 + \\int_0^1 x\\,dx \\]\n");
            }
            if i == 20 {
                body.push_str("\\input{cap}\n");
            }
        }
        body.push_str("\\begin{itemize}\n\\item Uno\n\\item Dos\n\\end{itemize}\n\\end{document}\n");
        std::fs::write(dir.join("d.tex"), &body).unwrap();
        std::fs::write(dir.join("cap.tex"), "\\section{Capitulo}\nTexto del capitulo incluido.\n\nOtra linea mas.\n").unwrap();
        let st = Command::new("xelatex")
            .current_dir(&dir)
            .args(["-interaction=nonstopmode", "-synctex=1", "d.tex"])
            .output()
            .unwrap();
        assert!(dir.join("d.pdf").exists(), "{}", String::from_utf8_lossy(&st.stdout));
        let pdf = dir.join("d.pdf").to_string_lossy().to_string();
        let idx = index_for(&pdf).expect("indice");

        // Forward, every line of both files.
        let (mut same, mut total) = (0, 0);
        for (file, n) in [("d.tex", body.lines().count()), ("cap.tex", 4)] {
            let tex = dir.join(file).to_string_lossy().to_string();
            for line in 1..=n as u32 {
                let out = cli(&["view".into(), "-i".into(), format!("{line}:1:{tex}"), "-o".into(), pdf.clone()]);
                let Some(page) = field(&out, "Page:").and_then(|p| p.parse::<u32>().ok()) else { continue };
                let x: f64 = field(&out, "x:").unwrap().parse().unwrap();
                let y: f64 = field(&out, "y:").unwrap().parse().unwrap();
                total += 1;
                if let Some((p, nx, ny)) = idx.view(&tex, line) {
                    if p == page && (nx - x).abs() < 0.5 && (ny - y).abs() < 0.5 {
                        same += 1;
                    } else {
                        // The only accepted differences: the same spot within a few rows (an
                        // \item's bullet vs its text), or the official tool
                        // pointing at the page number in the footer, where
                        // the page happened to be shipped out while TeX read
                        // that line (\input, \end{…}).
                        let same_row = p == page && (ny - y).abs() <= 40.0;
                        let footer = y > 690.0;
                        assert!(same_row || footer, "view {file}:{line}: cli {page} {x:.1},{y:.1} / pyx {p} {nx:.1},{ny:.1}");
                        eprintln!("view {file}:{line}: cli {page} {x:.1},{y:.1} / pyx {p} {nx:.1},{ny:.1} (aceptada)");
                    }
                }
            }
        }
        assert!(total > 30, "pocas líneas comparadas: {total}");
        assert!(same * 100 >= total * 90, "búsqueda directa: {same}/{total} iguales");

        // Inverse: Ctrl+click ON THE WORDS, the way it is used — a point just
        // right of the left edge of every few text runs on every page.
        let (mut same_e, mut total_e) = (0, 0);
        let words: Vec<(u32, f64, f64)> = idx
            .recs
            .iter()
            .filter(|r| r.kind == b'k' && r.w > 0.0 && r.page > 0)
            .step_by(7)
            .map(|r| (r.page, r.h - r.w + 1.0, r.v - 2.0))
            .collect();
        for (page, gx, gy) in words {
            let out = cli(&["edit".into(), "-o".into(), format!("{page}:{gx:.2}:{gy:.2}:{pdf}")]);
            let (Some(input), Some(line)) = (field(&out, "Input:"), field(&out, "Line:")) else { continue };
            total_e += 1;
            if let Some((ni, nl)) = idx.edit(page, gx, gy) {
                if base(&ni) == base(&input) && nl.to_string() == line {
                    same_e += 1;
                } else {
                    eprintln!("edit p{page} {gx:.0},{gy:.0}: cli {}:{line} / pyx {}:{nl}", base(&input), base(&ni));
                }
            }
        }
        assert!(total_e > 50, "pocos puntos comparados: {total_e}");
        assert!(same_e * 100 >= total_e * 95, "búsqueda inversa: {same_e}/{total_e} iguales");
        eprintln!("synctex: directa {same}/{total}, inversa {same_e}/{total_e}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
