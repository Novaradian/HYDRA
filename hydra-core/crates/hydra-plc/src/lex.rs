//! Structured Text lexer. Identifiers and keywords are case-insensitive (stored upper-case).

#[derive(Clone, Debug, PartialEq)]
pub enum Tok {
    Id(String),
    Int(i64),
    Real(f64),
    Time(f64), // seconds
    Str(String),
    Bool(bool),
    Addr(String), // %IX0.0 …
    Sym(&'static str),
    Eof,
}

#[derive(Clone, Debug)]
pub struct Token {
    pub t: Tok,
    pub line: usize,
}

const SYMS: [&str; 22] = [":=", "=>", "<>", "<=", ">=", "**", "..", "(", ")", "[", "]", ",", ";", ":", ".", "=", "<", ">", "+", "-", "*", "/"];

pub fn lex(src: &str) -> Result<Vec<Token>, String> {
    let c: Vec<char> = src.chars().collect();
    let mut i = 0;
    let mut line = 1;
    let mut out = Vec::new();
    while i < c.len() {
        let ch = c[i];
        if ch == '\n' {
            line += 1;
            i += 1;
            continue;
        }
        if ch.is_whitespace() {
            i += 1;
            continue;
        }
        // comments: (* … *), /* … */, // …
        if ch == '(' && i + 1 < c.len() && c[i + 1] == '*' {
            i += 2;
            while i + 1 < c.len() && !(c[i] == '*' && c[i + 1] == ')') {
                if c[i] == '\n' {
                    line += 1;
                }
                i += 1;
            }
            i += 2;
            continue;
        }
        if ch == '/' && i + 1 < c.len() && c[i + 1] == '*' {
            i += 2;
            while i + 1 < c.len() && !(c[i] == '*' && c[i + 1] == '/') {
                if c[i] == '\n' {
                    line += 1;
                }
                i += 1;
            }
            i += 2;
            continue;
        }
        if ch == '/' && i + 1 < c.len() && c[i + 1] == '/' {
            while i < c.len() && c[i] != '\n' {
                i += 1;
            }
            continue;
        }
        if ch == '%' {
            let s = i;
            i += 1;
            while i < c.len() && (c[i].is_ascii_alphanumeric() || c[i] == '.') {
                i += 1;
            }
            out.push(Token { t: Tok::Addr(c[s..i].iter().collect::<String>().to_uppercase()), line });
            continue;
        }
        if ch == '\'' || ch == '"' {
            let q = ch;
            i += 1;
            let mut s = String::new();
            while i < c.len() && c[i] != q {
                if c[i] == '$' && i + 1 < c.len() {
                    i += 1;
                    s.push(match c[i] {
                        'N' | 'n' | 'L' | 'l' => '\n',
                        'T' | 't' => '\t',
                        x => x,
                    });
                } else {
                    s.push(c[i]);
                }
                i += 1;
            }
            if i >= c.len() {
                return Err(format!("line {line}: string not closed"));
            }
            i += 1;
            out.push(Token { t: Tok::Str(s), line });
            continue;
        }
        if ch.is_ascii_digit() {
            let s = i;
            while i < c.len() && (c[i].is_ascii_alphanumeric() || c[i] == '_' || c[i] == '#') {
                i += 1;
            }
            // a real: digits . digits (not "..")
            let mut real = false;
            if i + 1 < c.len() && c[i] == '.' && c[i + 1].is_ascii_digit() {
                real = true;
                i += 1;
                while i < c.len() && (c[i].is_ascii_digit() || c[i] == '_') {
                    i += 1;
                }
                if i < c.len() && (c[i] == 'e' || c[i] == 'E') {
                    i += 1;
                    if i < c.len() && (c[i] == '+' || c[i] == '-') {
                        i += 1;
                    }
                    while i < c.len() && c[i].is_ascii_digit() {
                        i += 1;
                    }
                }
            }
            let w: String = c[s..i].iter().filter(|&&x| x != '_').collect();
            let t = if real {
                Tok::Real(w.parse().map_err(|_| format!("line {line}: bad number {w}"))?)
            } else if let Some(p) = w.find('#') {
                let base: u32 = w[..p].parse().map_err(|_| format!("line {line}: bad number {w}"))?;
                Tok::Int(i64::from_str_radix(&w[p + 1..], base).map_err(|_| format!("line {line}: bad number {w}"))?)
            } else if w.chars().all(|x| x.is_ascii_digit()) {
                Tok::Int(w.parse().map_err(|_| format!("line {line}: bad number {w}"))?)
            } else {
                return Err(format!("line {line}: bad number {w}"));
            };
            out.push(Token { t, line });
            continue;
        }
        if ch.is_alphabetic() || ch == '_' {
            let s = i;
            while i < c.len() && (c[i].is_alphanumeric() || c[i] == '_') {
                i += 1;
            }
            let w: String = c[s..i].iter().collect::<String>().to_uppercase();
            // typed literals: T#…, TIME#…, BOOL#…, INT#… (the part after # is read as one word)
            if i < c.len() && c[i] == '#' {
                let s2 = i + 1;
                let mut j = s2;
                while j < c.len() && (c[j].is_alphanumeric() || c[j] == '_' || c[j] == '.' || c[j] == '-') {
                    j += 1;
                }
                let v: String = c[s2..j].iter().collect();
                i = j;
                let t = match w.as_str() {
                    "T" | "TIME" | "LT" | "LTIME" => Tok::Time(parse_time(&v).ok_or_else(|| format!("line {line}: bad time T#{v}"))?),
                    "BOOL" => Tok::Bool(v == "1" || v.eq_ignore_ascii_case("TRUE")),
                    "REAL" | "LREAL" => Tok::Real(v.replace('_', "").parse().map_err(|_| format!("line {line}: bad number {v}"))?),
                    _ => Tok::Int(v.replace('_', "").parse().map_err(|_| format!("line {line}: bad number {v}"))?),
                };
                out.push(Token { t, line });
                continue;
            }
            let t = match w.as_str() {
                "TRUE" => Tok::Bool(true),
                "FALSE" => Tok::Bool(false),
                _ => Tok::Id(w),
            };
            out.push(Token { t, line });
            continue;
        }
        if ch == '&' {
            out.push(Token { t: Tok::Id("AND".into()), line });
            i += 1;
            continue;
        }
        let mut hit = None;
        for s in SYMS {
            let n = s.len();
            if i + n <= c.len() && c[i..i + n].iter().collect::<String>() == s {
                hit = Some(s);
                break;
            }
        }
        match hit {
            Some(s) => {
                out.push(Token { t: Tok::Sym(s), line });
                i += s.len();
            }
            None => return Err(format!("line {line}: unexpected character '{ch}'")),
        }
    }
    out.push(Token { t: Tok::Eof, line });
    Ok(out)
}

/// "1h2m3s450ms", "1.5s", "500ms" → seconds
pub fn parse_time(v: &str) -> Option<f64> {
    let s = v.to_lowercase().replace('_', "");
    let neg = s.starts_with('-');
    let s = s.trim_start_matches('-');
    let mut tot = 0.0;
    let b = s.as_bytes();
    let mut i = 0;
    let mut any = false;
    while i < b.len() {
        let st = i;
        while i < b.len() && (b[i].is_ascii_digit() || b[i] == b'.') {
            i += 1;
        }
        let num: f64 = s[st..i].parse().ok()?;
        let us = i;
        while i < b.len() && b[i].is_ascii_alphabetic() {
            i += 1;
        }
        let k = match &s[us..i] {
            "d" => 86400.0,
            "h" => 3600.0,
            "m" => 60.0,
            "s" => 1.0,
            "ms" => 1e-3,
            "us" => 1e-6,
            "ns" => 1e-9,
            _ => return None,
        };
        tot += num * k;
        any = true;
    }
    if !any {
        return None;
    }
    Some(if neg { -tot } else { tot })
}
