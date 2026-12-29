//! Formulas without a saved result: a small Excel evaluator.

use super::*;

/* ---------------- formulas without a saved result ----------------
 * Excel saves each formula's last result next to it, and that is what Pyx
 * reads. A workbook written by another program may carry the formula alone;
 * then the usual ones are worked out here: + - * / ^ & and %, parentheses,
 * references and ranges (of any sheet) and SUM, AVERAGE, MIN, MAX, COUNT,
 * PRODUCT, ROUND, ROUNDUP, ROUNDDOWN, ABS, SQRT, POWER, PI, EXP, LN, LOG10,
 * INT, IF, VLOOKUP… Anything else says so instead of leaving the cell blank. */
#[derive(Clone, Debug)]
pub(crate) enum Fv {
    N(f64),
    S(String),
    B(bool),
    /// An empty cell.
    E,
    /// A range, by rows, and how many columns it has.
    L(Vec<Fv>, usize),
}

/// Excel's own error values, in English and as Pyx (and Excel in Spanish) writes them.
fn is_error(s: &str) -> bool {
    s.starts_with('#')
        && ["#DIV/0!", "#¡DIV/0!", "#N/A", "#N/D", "#NAME?", "#¿NOMBRE?", "#NULL!", "#¡NULO!", "#NUM!", "#¡NUM!", "#REF!", "#¡REF!", "#VALUE!", "#¡VALOR!"].contains(&s)
}

/// 15 significant digits, what Excel keeps: 0.07*100 is 7, not 7.000000000000001.
fn tidy(x: f64) -> f64 {
    format!("{x:.14e}").parse().unwrap_or(x)
}

fn finite(x: f64) -> Result<Fv, String> {
    if x.is_finite() { Ok(Fv::N(x)) } else { Err("#¡NUM!".into()) }
}

/// An operation cell by cell when a range takes part: `A1:A3*B1:B3`.
fn each(a: &Fv, b: &Fv, op: &dyn Fn(&Fv, &Fv) -> Result<Fv, String>) -> Result<Fv, String> {
    let (n, w) = match (a, b) {
        (Fv::L(x, w), Fv::L(y, v)) if x.len() == y.len() && w == v => (x.len(), *w),
        (Fv::L(..), Fv::L(..)) => return Err("rangos de distinto tamaño".into()),
        (Fv::L(x, w), _) | (_, Fv::L(x, w)) => (x.len(), *w),
        _ => return op(a, b),
    };
    let at = |v: &Fv, i: usize| match v { Fv::L(l, _) => l[i].clone(), x => x.clone() };
    (0..n).map(|i| op(&at(a, i), &at(b, i))).collect::<Result<_, _>>().map(|l| Fv::L(l, w))
}

fn compare(op: &str, a: &Fv, b: &Fv) -> Fv {
    use std::cmp::Ordering::*;
    let empty = |v: &Fv| matches!(v, Fv::E);
    // Excel's order: numbers, then texts, then FALSE and TRUE; an empty cell
    // is 0 next to a number and "" next to a text.
    let rank = |v: &Fv, o: &Fv| match if empty(v) { o } else { v } { Fv::S(_) => 1, Fv::B(_) => 2, _ => 0 };
    let ord = match rank(a, b).cmp(&rank(b, a)) {
        Equal if rank(a, b) == 1 => fv_text(a).to_lowercase().cmp(&fv_text(b).to_lowercase()),
        Equal => tidy(fv_num(a).unwrap_or(0.0)).partial_cmp(&tidy(fv_num(b).unwrap_or(0.0))).unwrap_or(Equal),
        other => other,
    };
    Fv::B(match op { "<>" => ord != Equal, ">=" => ord != Less, "<=" => ord != Greater, "=" => ord == Equal, "<" => ord == Less, _ => ord == Greater })
}

pub(crate) fn fv_num(v: &Fv) -> Result<f64, String> {
    match v {
        Fv::N(n) => Ok(*n),
        Fv::B(b) => Ok(if *b { 1.0 } else { 0.0 }),
        Fv::E => Ok(0.0),
        Fv::S(s) if s.trim().is_empty() => Ok(0.0),
        Fv::S(s) => s.trim().replace(',', ".").parse().map_err(|_| format!("«{s}» no es un número")),
        Fv::L(l, _) => l.first().map(fv_num).unwrap_or(Ok(0.0)),
    }
}

pub(crate) fn flat(v: &Fv, out: &mut Vec<f64>) {
    match v {
        // in a range only numbers count: not a TRUE, nor a number typed as text
        Fv::L(l, _) => out.extend(l.iter().filter_map(|x| if let Fv::N(n) = x { Some(*n) } else { None })),
        Fv::N(n) => out.push(*n),
        Fv::B(b) => out.push(if *b { 1.0 } else { 0.0 }),
        Fv::S(_) | Fv::E => {}
    }
}

pub(crate) struct Eval<'a> {
    pub(crate) book: &'a Book,
    pub(crate) sheet: String,
    pub(crate) t: Vec<char>,
    pub(crate) i: usize,
    pub(crate) depth: u32,
    pub(crate) memo: &'a Memo,
}

/// Results already worked out; None while a formula is being worked out, so
/// one that ends up reading itself is noticed.
pub(crate) type Memo = std::cell::RefCell<HashMap<CellKey, Option<Result<Fv, String>>>>;
/// How deep formulas may lead to formulas in one go (the stack is finite).
const DEEP: u32 = 120;
const TOO_DEEP: &str = "fórmulas demasiado encadenadas";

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
                // an error in a cell is the error of whatever uses it
                Value::String(s) if is_error(s) => return Err(s.clone()),
                Value::String(s) => Fv::S(s.clone()),
                _ => Fv::E,
            });
        }
        // Another formula without a result: work it out too.
        let key = (sheet.to_string(), p);
        let Some(f) = self.book.pending.get(&key) else {
            return if self.book.sheets.contains_key(sheet) { Ok(Fv::E) } else { Err("#¡REF!".into()) };
        };
        match self.memo.borrow().get(&key) {
            Some(Some(r)) => return r.clone(),
            Some(None) => return Err("referencia circular".into()),
            None => {}
        }
        if self.depth >= DEEP {
            return Err(TOO_DEEP.into());
        }
        solve(self.book, key.clone(), f, self.depth + 1, self.memo)
    }
    pub(crate) fn expr(&mut self) -> Result<Fv, String> {
        let mut a = self.concat()?;
        'more: loop {
            self.ws();
            for op in ["<>", ">=", "<=", "=", "<", ">"] {
                if self.t[self.i..].starts_with(&op.chars().collect::<Vec<_>>()) {
                    self.i += op.len();
                    let b = self.concat()?;
                    a = each(&a, &b, &|x, y| Ok(compare(op, x, y)))?;
                    continue 'more;
                }
            }
            return Ok(a);
        }
    }
    pub(crate) fn concat(&mut self) -> Result<Fv, String> {
        let mut a = self.add()?;
        while self.eat('&') {
            let b = self.add()?;
            a = each(&a, &b, &|x, y| Ok(Fv::S(fv_text(x) + &fv_text(y))))?;
        }
        Ok(a)
    }
    pub(crate) fn add(&mut self) -> Result<Fv, String> {
        let mut a = self.mul()?;
        loop {
            if self.eat('+') {
                a = each(&a, &self.mul()?, &|x, y| finite(fv_num(x)? + fv_num(y)?))?;
            } else if self.eat('-') {
                a = each(&a, &self.mul()?, &|x, y| finite(fv_num(x)? - fv_num(y)?))?;
            } else {
                return Ok(a);
            }
        }
    }
    pub(crate) fn mul(&mut self) -> Result<Fv, String> {
        let mut a = self.pow()?;
        loop {
            if self.eat('*') {
                a = each(&a, &self.pow()?, &|x, y| finite(fv_num(x)? * fv_num(y)?))?;
            } else if self.eat('/') {
                a = each(&a, &self.pow()?, &|x, y| {
                    let d = fv_num(y)?;
                    if d == 0.0 { Err("#¡DIV/0!".into()) } else { finite(fv_num(x)? / d) }
                })?;
            } else {
                return Ok(a);
            }
        }
    }
    pub(crate) fn pow(&mut self) -> Result<Fv, String> {
        // Excel's: -2^2 is 4 and 2^3^2 is 64
        let mut a = self.unary()?;
        while self.eat('^') {
            a = each(&a, &self.unary()?, &|x, y| finite(fv_num(x)?.powf(fv_num(y)?)))?;
        }
        Ok(a)
    }
    pub(crate) fn unary(&mut self) -> Result<Fv, String> {
        if self.eat('-') {
            return each(&self.unary()?, &Fv::E, &|x, _| Ok(Fv::N(-fv_num(x)?)));
        }
        if self.eat('+') {
            return self.unary();
        }
        let mut v = self.primary()?;
        while self.eat('%') {
            v = each(&v, &Fv::E, &|x, _| Ok(Fv::N(fv_num(x)? / 100.0)))?;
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
            // An argument that fails only matters if it is used: the B1/A1 of
            // IF(A1=0,0,B1/A1).
            let mut args: Vec<Result<Fv, String>> = Vec::new();
            if !self.eat(')') {
                loop {
                    let st = self.i;
                    args.push(if matches!(self.peek(), Some(',' | ';' | ')')) { Ok(Fv::E) } else { self.expr() });
                    if args.last().is_some_and(|a| a.is_err()) {
                        self.i = st;
                        self.skip_arg();
                    }
                    if self.eat(')') {
                        break;
                    }
                    if !self.eat(',') && !self.eat(';') {
                        return Err("falta «,» o «)»".into());
                    }
                }
            }
            return choose(&fname, &args).unwrap_or_else(|| call(&fname, args.into_iter().collect::<Result<_, _>>()?));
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
            return Ok(Fv::L(l, (b.1.abs_diff(a.1) + 1) as usize));
        }
        self.cell(&sh, a)
    }
    /// To the end of a function's argument.
    fn skip_arg(&mut self) {
        let (mut open, mut quote) = (0, None);
        while let Some(&c) = self.t.get(self.i) {
            match (quote, c) {
                (Some(q), _) => if q == c { quote = None },
                (None, '"' | '\'') => quote = Some(c),
                (None, '(') => open += 1,
                (None, ')' | ',' | ';') if open == 0 => return,
                (None, ')') => open -= 1,
                _ => {}
            }
            self.i += 1;
        }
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
        Fv::N(n) => if n.fract() == 0.0 && n.abs() < 1e15 { format!("{}", *n as i64) } else { format!("{}", tidy(*n)) },
        Fv::B(b) => if *b { "TRUE".into() } else { "FALSE".into() },
        Fv::E => String::new(),
        Fv::L(l, _) => l.first().map(fv_text).unwrap_or_default(),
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
        match v { Fv::L(l, _) => l.iter().for_each(|x| go(x, out)), x => out.push(x.clone()) }
    }
    args.iter().for_each(|a| go(a, &mut out));
    out
}
/// A COUNTIF/SUMIF criterion: «>5», «<=2», «<>0», «bien», 3…
pub(crate) fn criterion(c: &Fv) -> impl Fn(&Fv) -> bool {
    let txt = fv_text(c);
    let (op, rest) = ["<>", ">=", "<=", "=", "<", ">"].iter().find(|o| txt.starts_with(**o)).map(|o| (o.to_string(), txt[o.len()..].to_string())).unwrap_or(("=".into(), txt.clone()));
    let num = rest.trim().replace(',', ".").parse::<f64>().ok();
    let want: Vec<char> = rest.trim().to_lowercase().chars().collect();
    let blank = matches!(c, Fv::E);
    move |v: &Fv| {
        if blank {
            return matches!(v, Fv::N(n) if *n == 0.0); // an empty criterion is a 0
        }
        if let (Some(n), Ok(x)) = (num, fv_num(v)) {
            if !matches!(v, Fv::E | Fv::B(_)) && !matches!(v, Fv::S(s) if s.trim().is_empty()) {
                return match op.as_str() { "<>" => x != n, ">=" => x >= n, "<=" => x <= n, "<" => x < n, ">" => x > n, _ => x == n };
            }
        }
        let s: Vec<char> = fv_text(v).to_lowercase().chars().collect();
        match op.as_str() { "<>" => !like(&want, &s), "=" => like(&want, &s), _ => false }
    }
}
/// Excel's wildcards: `*` any text, `?` one character.
fn like(p: &[char], s: &[char]) -> bool {
    match p.first() {
        None => s.is_empty(),
        Some('*') => (0..=s.len()).any(|i| like(&p[1..], &s[i..])),
        Some(c) => !s.is_empty() && (*c == '?' || *c == s[0]) && like(&p[1..], &s[1..]),
    }
}

/// The functions that do not use all their arguments; None for the others.
fn choose(f: &str, args: &[Result<Fv, String>]) -> Option<Result<Fv, String>> {
    let get = |i: usize| args.get(i).cloned().unwrap_or(Ok(Fv::E));
    let is = |i: usize| get(i).and_then(|v| fv_bool(&v));
    // IFERROR is for Excel's errors, not for what Pyx cannot work out.
    if let Some(Err(e)) = args.first() {
        if (f.starts_with("IFE") || f.starts_with("IFN") || f.starts_with("ISE") || f == "ISNA") && !is_error(e) {
            return Some(Err(e.clone()));
        }
    }
    if args.iter().any(|a| matches!(a, Err(e) if e == TOO_DEEP)) {
        return Some(Err(TOO_DEEP.into()));
    }
    Some(match f {
        "IF" => is(0).and_then(|c| if c || args.len() > 2 { get(if c { 1 } else { 2 }) } else { Ok(Fv::B(false)) }),
        "IFS" => (0..args.len() / 2)
            .find_map(|k| match is(2 * k) { Ok(true) => Some(get(2 * k + 1)), Ok(false) => None, Err(e) => Some(Err(e)) })
            .unwrap_or_else(|| Err("#N/A".into())),
        "CHOOSE" => get(0).and_then(|v| fv_num(&v)).and_then(|k| if k >= 1.0 && (k as usize) < args.len() { get(k as usize) } else { Err("#¡VALOR!".into()) }),
        "IFERROR" => get(0).or_else(|_| get(1)),
        "IFNA" => get(0).or_else(|e| if e.starts_with("#N/") { get(1) } else { Err(e) }),
        // counting skips an error instead of becoming one
        "COUNT" | "COUNTA" => call(f, args.iter().map(|a| a.clone().unwrap_or_else(|e| if f == "COUNTA" { Fv::S(e) } else { Fv::E })).collect()),
        "ISERROR" => Ok(Fv::B(get(0).is_err())),
        "ISNA" => Ok(Fv::B(matches!(get(0), Err(e) if e.starts_with("#N/")))),
        "ISERR" => Ok(Fv::B(matches!(get(0), Err(e) if !e.starts_with("#N/")))),
        _ => return None,
    })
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
        let y = tidy(x * k);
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
        "COUNTA" => all_vals(&args).iter().filter(|v| !matches!(v, Fv::E)).count() as f64,
        "COUNTBLANK" => all_vals(&args).iter().filter(|v| matches!(v, Fv::E) || matches!(v, Fv::S(s) if s.is_empty())).count() as f64,
        "PRODUCT" => { let v = nums(&args); if v.is_empty() { 0.0 } else { v.iter().product() } }
        "SUMSQ" => nums(&args).iter().map(|x| x * x).sum(),
        "MEDIAN" => percentile(nums(&args), 0.5)?,
        "PERCENTILE" | "PERCENTILE.INC" => percentile(nums(&args[..1.min(args.len())]), arg(1)?)?,
        "QUARTILE" | "QUARTILE.INC" => percentile(nums(&args[..1.min(args.len())]), arg(1)? / 4.0)?,
        "STDEV" | "STDEV.S" => stat(&nums(&args), true)?.sqrt(),
        "STDEVP" | "STDEV.P" => stat(&nums(&args), false)?.sqrt(),
        "VAR" | "VAR.S" => stat(&nums(&args), true)?,
        "VARP" | "VAR.P" => stat(&nums(&args), false)?,
        "SUMPRODUCT" => {
            // what is not a number counts as 0
            let num = |v: &Fv| if let Fv::N(n) = v { *n } else { 0.0 };
            let cols: Vec<Vec<f64>> = args.iter().map(|a| match a { Fv::L(l, _) => l.iter().map(num).collect(), x => vec![num(x)] }).collect();
            let n = cols.first().map_or(0, |c| c.len());
            if cols.iter().any(|c| c.len() != n) { return Err("#¡VALOR!".into()); }
            (0..n).map(|i| cols.iter().map(|c| c[i]).product::<f64>()).sum()
        }
        "COUNTIF" => { let ok = criterion(args.get(1).unwrap_or(&Fv::S(String::new()))); all_vals(&args[..1.min(args.len())]).iter().filter(|v| ok(v)).count() as f64 }
        "SUMIF" | "AVERAGEIF" => {
            let ok = criterion(args.get(1).unwrap_or(&Fv::S(String::new())));
            let test = all_vals(&args[..1.min(args.len())]);
            let sum_range = if args.len() > 2 { all_vals(&args[2..3]) } else { test.clone() };
            let picked: Vec<f64> = test.iter().zip(sum_range.iter()).filter(|(t, _)| ok(t)).filter_map(|(_, s)| if let Fv::N(n) = s { Some(*n) } else { None }).collect();
            if f == "SUMIF" { picked.iter().sum() } else if picked.is_empty() { return Err("#¡DIV/0!".into()) } else { picked.iter().sum::<f64>() / picked.len() as f64 }
        }
        "ROUND" => round(arg(0)?, arg(1)?, 0),
        "ROUNDUP" => round(arg(0)?, arg(1)?, 1),
        "ROUNDDOWN" | "TRUNC" => round(arg(0)?, if args.len() > 1 { arg(1)? } else { 0.0 }, 2),
        "MROUND" => { let m = arg(1)?; if m == 0.0 { 0.0 } else { tidy(arg(0)? / m).round() * m } }
        "CEILING" | "CEILING.MATH" => { let m = if args.len() > 1 { arg(1)? } else { 1.0 }; if m == 0.0 { 0.0 } else { tidy(arg(0)? / m).ceil() * m } }
        "FLOOR" | "FLOOR.MATH" => { let m = if args.len() > 1 { arg(1)? } else { 1.0 }; if m == 0.0 { 0.0 } else { tidy(arg(0)? / m).floor() * m } }
        "ABS" => arg(0)?.abs(),
        "SIGN" => { let x = arg(0)?; if x > 0.0 { 1.0 } else if x < 0.0 { -1.0 } else { 0.0 } }
        "SQRT" => { let x = arg(0)?; if x < 0.0 { return Err("#¡NUM!".into()) } x.sqrt() }
        "POWER" => return finite(arg(0)?.powf(arg(1)?)),
        "MOD" => { let d = arg(1)?; if d == 0.0 { return Err("#¡DIV/0!".into()) } let x = arg(0)?; x - d * (x / d).floor() }
        "QUOTIENT" => { let d = arg(1)?; if d == 0.0 { return Err("#¡DIV/0!".into()) } (arg(0)? / d).trunc() }
        "PI" => std::f64::consts::PI,
        "EXP" => return finite(arg(0)?.exp()),
        "LN" => { let x = arg(0)?; if x <= 0.0 { return Err("#¡NUM!".into()) } x.ln() }
        "LOG10" => { let x = arg(0)?; if x <= 0.0 { return Err("#¡NUM!".into()) } x.log10() }
        "LOG" => { let x = arg(0)?; let b = if args.len() > 1 { arg(1)? } else { 10.0 }; if x <= 0.0 || b <= 0.0 || b == 1.0 { return Err("#¡NUM!".into()) } x.ln() / b.ln() }
        "INT" => arg(0)?.floor(),
        "SIN" => arg(0)?.sin(), "COS" => arg(0)?.cos(), "TAN" => arg(0)?.tan(),
        "ASIN" => return finite(arg(0)?.asin()), "ACOS" => return finite(arg(0)?.acos()), "ATAN" => arg(0)?.atan(),
        "ATAN2" => arg(1)?.atan2(arg(0)?),
        "SINH" => arg(0)?.sinh(), "COSH" => arg(0)?.cosh(), "TANH" => arg(0)?.tanh(),
        "DEGREES" => arg(0)?.to_degrees(), "RADIANS" => arg(0)?.to_radians(),
        "LEN" => txt(0).chars().count() as f64,
        "VALUE" => fv_num(&Fv::S(txt(0)))?,
        "TRUE" => return Ok(Fv::B(true)),
        "FALSE" => return Ok(Fv::B(false)),
        "AND" | "OR" => {
            let v = all_vals(&args).iter().filter(|v| !matches!(v, Fv::E)).map(fv_bool).collect::<Result<Vec<_>, _>>()?;
            return Ok(Fv::B(if f == "AND" { v.iter().all(|b| *b) } else { v.iter().any(|b| *b) }));
        }
        "NOT" => return Ok(Fv::B(!fv_bool(args.first().unwrap_or(&Fv::B(false)))?)),
        "CONCATENATE" | "CONCAT" | "TEXTJOIN" if f != "TEXTJOIN" => return Ok(Fv::S(all_vals(&args).iter().map(fv_text).collect())),
        "TEXTJOIN" => { let sep = txt(0); let skip = args.get(1).map(fv_bool).transpose()?.unwrap_or(true); let parts: Vec<String> = all_vals(&args[2.min(args.len())..]).iter().map(fv_text).filter(|s| !(skip && s.is_empty())).collect(); return Ok(Fv::S(parts.join(&sep))) }
        "UPPER" => return Ok(Fv::S(txt(0).to_uppercase())),
        "LOWER" => return Ok(Fv::S(txt(0).to_lowercase())),
        "TRIM" => return Ok(Fv::S(txt(0).split_whitespace().collect::<Vec<_>>().join(" "))),
        "LEFT" => { let n = if args.len() > 1 { arg(1)? as usize } else { 1 }; return Ok(Fv::S(txt(0).chars().take(n).collect())) }
        "RIGHT" => { let n = if args.len() > 1 { arg(1)? as usize } else { 1 }; let s: Vec<char> = txt(0).chars().collect(); return Ok(Fv::S(s[s.len().saturating_sub(n)..].iter().collect())) }
        "MID" => { let st = (arg(1)? as usize).max(1) - 1; let n = arg(2)? as usize; return Ok(Fv::S(txt(0).chars().skip(st).take(n).collect())) }
        "TEXT" => {
            // only the plain formats: 0, 0.00, 0.0%
            let code = txt(1).replace(',', ".");
            let (body, pct) = code.strip_suffix('%').map_or((code.as_str(), false), |b| (b, true));
            let (whole, dec) = body.split_once('.').unwrap_or((body, ""));
            if whole != "0" || dec.chars().any(|c| c != '0') || body.ends_with('.') {
                return Err(format!("el formato «{}» de TEXT no se puede calcular", txt(1)));
            }
            let x = round(arg(0)? * if pct { 100.0 } else { 1.0 }, dec.len() as f64, 0);
            return Ok(Fv::S(format!("{x:.*}{}", dec.len(), if pct { "%" } else { "" })));
        }
        "ISBLANK" => return Ok(Fv::B(matches!(args.first(), Some(Fv::E)))),
        "ISNUMBER" => return Ok(Fv::B(matches!(args.first(), Some(Fv::N(_))))),
        "ISTEXT" => return Ok(Fv::B(matches!(args.first(), Some(Fv::S(_))))),
        "NA" => return Err("#N/A".into()),
        "INDEX" => {
            let (l, w) = match args.first() { Some(Fv::L(l, w)) => (l.clone(), *w), Some(v) => (vec![v.clone()], 1), None => return Err("#¡VALOR!".into()) };
            // INDEX(row or column, n) counts along it; otherwise (row, column)
            let (r, c) = if args.len() < 3 && l.len() == w { (1.0, arg(1)?) } else { (arg(1)?, if args.len() > 2 { arg(2)? } else { 1.0 }) };
            if r < 1.0 || c < 1.0 || c as usize > w || (args.len() < 3 && w > 1 && l.len() > w) { return Err("#¡REF!".into()); }
            return l.get((r as usize - 1) * w + c as usize - 1).cloned().ok_or_else(|| "#¡REF!".to_string());
        }
        "VLOOKUP" | "HLOOKUP" => {
            let Some(Fv::L(l, w)) = args.get(1) else { return Err("#¡VALOR!".into()) };
            let (w, h) = (*w, l.len() / w);
            let near = args.len() < 4 || fv_bool(&args[3])?;
            let (n, across) = if f == "VLOOKUP" { (h, w) } else { (w, h) };
            let at = |i: usize, j: usize| &l[if f == "VLOOKUP" { i * w + j } else { j * w + i }];
            let j = arg(2)?;
            if j < 1.0 || j as usize > across { return Err("#¡REF!".into()); }
            let k = find(&args[0], &(0..n).map(|i| at(i, 0).clone()).collect::<Vec<_>>(), if near { 1 } else { 0 }).ok_or("#N/A")?;
            return Ok(at(k, j as usize - 1).clone());
        }
        "MATCH" => {
            let l = all_vals(&args[1.min(args.len())..2.min(args.len())]);
            let how = if args.len() > 2 { arg(2)? } else { 1.0 };
            let k = find(args.first().unwrap_or(&Fv::E), &l, if how == 0.0 { 0 } else if how > 0.0 { 1 } else { -1 }).ok_or("#N/A")?;
            (k + 1) as f64
        }
        _ => return Err(format!("la función {f} no se puede calcular")),
    }))
}

/// Where `want` is in a list: the same value (0), or the last one not above
/// it (1) or not below it (-1) in a sorted list.
fn find(want: &Fv, l: &[Fv], how: i8) -> Option<usize> {
    let same_kind = |v: &Fv| matches!((v, want), (Fv::S(_), Fv::S(_)) | (Fv::N(_), Fv::N(_) | Fv::E) | (Fv::B(_), Fv::B(_)));
    let yes = |op: &str, v: &Fv| same_kind(v) && matches!(compare(op, v, want), Fv::B(true));
    if how == 0 {
        if let Fv::S(s) = want {
            let p: Vec<char> = s.to_lowercase().chars().collect();
            return l.iter().position(|v| matches!(v, Fv::S(t) if like(&p, &t.to_lowercase().chars().collect::<Vec<_>>())));
        }
        return l.iter().position(|v| yes("=", v));
    }
    l.iter().take_while(|v| !same_kind(v) || yes(if how > 0 { "<=" } else { ">=" }, v)).enumerate().filter(|(_, v)| same_kind(v)).last().map(|(i, _)| i)
}

/// A pending formula, once.
fn solve(book: &Book, key: CellKey, f: &str, depth: u32, memo: &Memo) -> Result<Fv, String> {
    memo.borrow_mut().insert(key.clone(), None);
    let r = eval_formula(book, &key.0, f, depth, memo).map(|v| match v {
        Fv::L(l, _) => l.into_iter().next().unwrap_or(Fv::E),
        v => v,
    });
    if matches!(&r, Err(e) if e == TOO_DEEP) {
        memo.borrow_mut().remove(&key); // starting nearer, it may be reached
    } else {
        memo.borrow_mut().insert(key, Some(r.clone()));
    }
    r
}

pub(crate) fn eval_formula(book: &Book, sheet: &str, f: &str, depth: u32, memo: &Memo) -> Result<Fv, String> {
    let mut e = Eval { book, sheet: sheet.to_string(), t: f.trim_start_matches('=').chars().collect(), i: 0, depth, memo };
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

fn solved(memo: &Memo, k: &CellKey) -> Option<Result<Fv, String>> {
    memo.borrow().get(k).cloned().flatten()
}

/// Work out every formula that came without its result.
pub(crate) fn resolve_formulas(book: &mut Book) {
    let mut pending: Vec<(CellKey, String)> = book.pending.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
    pending.sort();
    let memo = Memo::default();
    // Down the sheet and, for long chains that read from below, up again.
    for (k, f) in pending.iter().chain(pending.iter().rev()) {
        if solved(&memo, k).is_none() { let _ = solve(book, k.clone(), f, 0, &memo); }
    }
    let mut done = Vec::new();
    for ((sheet, p), f) in pending {
        let r = solved(&memo, &(sheet.clone(), p)).unwrap_or_else(|| Err(TOO_DEEP.into()));
        done.push((sheet, p, match r {
            Ok(Fv::N(n)) => Ok(serde_json::Number::from_f64(n).map(Value::Number).unwrap_or(Value::Null)),
            Ok(Fv::S(s)) => Ok(Value::String(s)),
            Ok(Fv::B(b)) => Ok(Value::Bool(b)),
            // a formula that gives an empty cell shows 0
            Ok(_) => Ok(Value::from(0.0)),
            Err(e) => Err(format!("={f}: {e}")),
        }));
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
