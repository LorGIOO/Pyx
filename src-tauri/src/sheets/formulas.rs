//! Formulas without a saved result: a small Excel evaluator.

use super::*;

/* ---------------- formulas without a saved result ----------------
 * Excel saves each formula's last result next to it, and that is what Pyx
 * reads. A workbook written by another program may carry the formula alone;
 * then the usual ones are worked out here: + - * / ^ & and %, parentheses,
 * references and ranges (of any sheet) and SUM, AVERAGE, MIN, MAX, COUNT,
 * PRODUCT, ROUND, ROUNDUP, ROUNDDOWN, ABS, SQRT, POWER, PI, EXP, LN, LOG10,
 * INT, IF. Anything else says so instead of leaving the cell blank. */
#[derive(Clone, Debug)]
pub(crate) enum Fv {
    N(f64),
    S(String),
    B(bool),
    L(Vec<Fv>),
}

pub(crate) fn fv_num(v: &Fv) -> Result<f64, String> {
    match v {
        Fv::N(n) => Ok(*n),
        Fv::B(b) => Ok(if *b { 1.0 } else { 0.0 }),
        Fv::S(s) if s.trim().is_empty() => Ok(0.0),
        Fv::S(s) => s.trim().replace(',', ".").parse().map_err(|_| format!("«{s}» no es un número")),
        Fv::L(l) => l.first().map(fv_num).unwrap_or(Ok(0.0)),
    }
}

pub(crate) fn flat(v: &Fv, out: &mut Vec<f64>) {
    match v {
        Fv::L(l) => l.iter().for_each(|x| flat(x, out)),
        Fv::N(n) => out.push(*n),
        Fv::B(b) => out.push(if *b { 1.0 } else { 0.0 }),
        Fv::S(_) => {}
    }
}

pub(crate) struct Eval<'a> {
    pub(crate) book: &'a Book,
    pub(crate) sheet: String,
    pub(crate) t: Vec<char>,
    pub(crate) i: usize,
    pub(crate) depth: u32,
}

impl<'a> Eval<'a> {
    pub(crate) fn ws(&mut self) {
        while self.i < self.t.len() && self.t[self.i].is_whitespace() {
            self.i += 1;
        }
    }
    pub(crate) fn peek(&mut self) -> Option<char> {
        self.ws();
        self.t.get(self.i).copied()
    }
    pub(crate) fn eat(&mut self, c: char) -> bool {
        if self.peek() == Some(c) {
            self.i += 1;
            true
        } else {
            false
        }
    }
    pub(crate) fn cell(&self, sheet: &str, p: (u32, u32)) -> Result<Fv, String> {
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
    pub(crate) fn expr(&mut self) -> Result<Fv, String> {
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
    pub(crate) fn concat(&mut self) -> Result<Fv, String> {
        let mut a = self.add()?;
        while self.eat('&') {
            let b = self.add()?;
            a = Fv::S(fv_text(&a) + &fv_text(&b));
        }
        Ok(a)
    }
    pub(crate) fn add(&mut self) -> Result<Fv, String> {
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
    pub(crate) fn mul(&mut self) -> Result<Fv, String> {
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
    pub(crate) fn pow(&mut self) -> Result<Fv, String> {
        let a = self.unary()?;
        if self.eat('^') {
            let b = self.unary()?;
            return Ok(Fv::N(fv_num(&a)?.powf(fv_num(&b)?)));
        }
        Ok(a)
    }
    pub(crate) fn unary(&mut self) -> Result<Fv, String> {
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
    pub(crate) fn primary(&mut self) -> Result<Fv, String> {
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
    pub(crate) fn name_or_ref(&mut self) -> Result<Fv, String> {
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
pub(crate) fn shift_refs(f: &str, dr: i64, dc: i64) -> String {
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

pub(crate) fn fv_text(v: &Fv) -> String {
    match v {
        Fv::S(s) => s.clone(),
        Fv::N(n) => if n.fract() == 0.0 && n.abs() < 1e15 { format!("{}", *n as i64) } else { format!("{n}") },
        Fv::B(b) => if *b { "TRUE".into() } else { "FALSE".into() },
        Fv::L(l) => l.first().map(fv_text).unwrap_or_default(),
    }
}
pub(crate) fn fv_bool(v: &Fv) -> Result<bool, String> {
    match v {
        Fv::B(b) => Ok(*b),
        Fv::S(s) if s.eq_ignore_ascii_case("true") || s.eq_ignore_ascii_case("verdadero") => Ok(true),
        Fv::S(s) if s.eq_ignore_ascii_case("false") || s.eq_ignore_ascii_case("falso") => Ok(false),
        other => Ok(fv_num(other)? != 0.0),
    }
}
/// Every value of the arguments, ranges flattened (texts kept).
pub(crate) fn all_vals(args: &[Fv]) -> Vec<Fv> {
    let mut out = Vec::new();
    fn go(v: &Fv, out: &mut Vec<Fv>) {
        match v { Fv::L(l) => l.iter().for_each(|x| go(x, out)), x => out.push(x.clone()) }
    }
    args.iter().for_each(|a| go(a, &mut out));
    out
}
/// A COUNTIF/SUMIF criterion: «>5», «<=2», «<>0», «bien», 3…
pub(crate) fn criterion(c: &Fv) -> impl Fn(&Fv) -> bool {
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

pub(crate) fn call(f: &str, args: Vec<Fv>) -> Result<Fv, String> {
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

pub(crate) fn eval_formula(book: &Book, sheet: &str, f: &str, depth: u32) -> Result<Fv, String> {
    let mut e = Eval { book, sheet: sheet.to_string(), t: f.trim_start_matches('=').chars().collect(), i: 0, depth };
    let v = e.expr()?;
    if e.peek().is_some() {
        return Err("no se entiende la fórmula".into());
    }
    Ok(v)
}

/// (row, column), 1-based.
pub(crate) type Pos = (u32, u32);
/// A cell of the book: its sheet and position.
pub(crate) type CellKey = (String, Pos);

/// Work out every formula that came without its result.
pub(crate) fn resolve_formulas(book: &mut Book) {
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
pub(crate) fn builtin_format(id: u32) -> Option<&'static str> {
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
pub(crate) fn style_formats(xml: &str) -> Vec<Option<String>> {
    let mut custom: HashMap<u32, String> = HashMap::new();
    let mut ids: Vec<u32> = Vec::new();
    let mut r = Reader::from_str(xml);
    let mut in_xfs = false;
    // only <numFmts>' own: a conditional format (<dxfs>) has numFmt too
    let mut in_fmts = false;
    loop {
        match r.read_event() {
            Ok(Event::Start(e)) if e.local_name().as_ref() == "numFmts" => in_fmts = true,
            Ok(Event::End(e)) if e.local_name().as_ref() == "numFmts" => in_fmts = false,
            Ok(Event::Start(e)) | Ok(Event::Empty(e)) => match e.local_name().as_ref() {
                "numFmt" if in_fmts => {
                    if let (Some(id), Some(code)) = (attr(&e, "numFmtId").and_then(|v| v.parse().ok()), attr(&e, "formatCode")) {
                        custom.insert(id, code);
                    }
                }
                "cellXfs" => in_xfs = true,
                "xf" if in_xfs => ids.push(attr(&e, "numFmtId").and_then(|v| v.parse().ok()).unwrap_or(0)),
                _ => {}
            },
            Ok(Event::End(e)) if e.local_name().as_ref() == "cellXfs" => in_xfs = false,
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

pub(crate) fn read_xlsx(p: &Path) -> Result<Book, String> {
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
            Ok(Event::Empty(e)) | Ok(Event::Start(e)) if e.local_name().as_ref() == "Relationship" => {
                if let (Some(id), Some(t)) = (attr(&e, "Id"), attr(&e, "Target")) {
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
            Ok(Event::Empty(e)) | Ok(Event::Start(e)) if e.local_name().as_ref() == "sheet" => {
                if let (Some(n), Some(id)) = (attr(&e, "name"), attr(&e, "id")) {
                    order.push((n, id));
                }
            }
            // <definedName name="Caudal">Datos!$B$4</definedName> (built-in
            // ones like _xlnm.Print_Area are skipped)
            Ok(Event::Start(e)) if e.local_name().as_ref() == "definedName" => {
                in_name = attr(&e, "name").filter(|n| !n.starts_with("_xlnm.")).map(|n| (n, String::new()));
            }
            Ok(Event::Text(t)) if in_name.is_some() => {
                if let Some((_, buf)) = in_name.as_mut() {
                    buf.push_str(&t);
                }
            }
            Ok(Event::GeneralRef(r)) if in_name.is_some() => {
                if let Some((_, buf)) = in_name.as_mut() {
                    buf.push_str(&entity(r.as_ref()));
                }
            }
            Ok(Event::End(e)) if e.local_name().as_ref() == "definedName" => {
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
