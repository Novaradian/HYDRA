//! Structured Text syntax tree and parser (IEC 61131-3 subset).
use crate::lex::{Tok, Token};

#[derive(Clone, Debug, PartialEq)]
pub enum TypeRef {
    Named(String),
    Array(i64, i64, Box<TypeRef>),
}

#[derive(Clone, Debug, PartialEq, Copy)]
pub enum Sect {
    Var,
    Input,
    Output,
    InOut,
    Global,
    Temp,
}

#[derive(Clone, Debug)]
pub struct VarDecl {
    pub name: String,
    pub ty: TypeRef,
    pub init: Option<Expr>,
    pub sect: Sect,
    pub at: Option<String>,
    pub line: usize,
}

#[derive(Clone, Debug, PartialEq, Copy)]
pub enum PouKind {
    Program,
    FunctionBlock,
    Function,
}

#[derive(Clone, Debug)]
pub struct Pou {
    pub kind: PouKind,
    pub name: String,
    pub ret: Option<TypeRef>,
    pub vars: Vec<VarDecl>,
    pub body: Vec<Stmt>,
    pub line: usize,
}

#[derive(Clone, Debug)]
pub enum Expr {
    Lit(Tok, usize),
    Path(Vec<Seg>, usize),
    Un(&'static str, Box<Expr>, usize),
    Bin(String, Box<Expr>, Box<Expr>, usize),
    Call(String, Vec<Arg>, usize),
    List(Vec<Expr>, usize),
}

#[derive(Clone, Debug)]
pub enum Seg {
    Name(String),
    Index(Box<Expr>),
}

#[derive(Clone, Debug)]
pub struct Arg {
    pub name: Option<String>,
    pub out: bool, // name => var
    pub e: Expr,
}

#[derive(Clone, Debug)]
pub enum Stmt {
    Assign(Expr, Expr, usize),
    Call(Expr, Vec<Arg>, usize), // FB instance call (path) or function call statement
    If(Vec<(Expr, Vec<Stmt>)>, Vec<Stmt>, usize),
    Case(Expr, Vec<(Vec<(i64, i64)>, Vec<Stmt>)>, Vec<Stmt>, usize),
    For(String, Expr, Expr, Option<Expr>, Vec<Stmt>, usize),
    While(Expr, Vec<Stmt>, usize),
    Repeat(Vec<Stmt>, Expr, usize),
    Exit(usize),
    Return(usize),
}

pub struct P {
    t: Vec<Token>,
    i: usize,
}

type R<T> = Result<T, String>;

impl P {
    pub fn new(t: Vec<Token>) -> P {
        P { t, i: 0 }
    }
    fn peek(&self) -> &Tok {
        &self.t[self.i].t
    }
    fn line(&self) -> usize {
        self.t[self.i].line
    }
    fn next(&mut self) -> Tok {
        let t = self.t[self.i].t.clone();
        if self.i < self.t.len() - 1 {
            self.i += 1;
        }
        t
    }
    fn is_kw(&self, k: &str) -> bool {
        matches!(self.peek(), Tok::Id(s) if s == k)
    }
    fn is_sym(&self, k: &str) -> bool {
        matches!(self.peek(), Tok::Sym(s) if *s == k)
    }
    fn err<T>(&self, m: &str) -> R<T> {
        let got = match self.peek() {
            Tok::Id(s) => s.clone(),
            Tok::Sym(s) => s.to_string(),
            Tok::Eof => "end of text".into(),
            x => format!("{x:?}"),
        };
        Err(format!("line {}: {m} (found {got})", self.line()))
    }
    fn kw(&mut self, k: &str) -> R<()> {
        if self.is_kw(k) {
            self.next();
            Ok(())
        } else {
            self.err(&format!("expected {k}"))
        }
    }
    fn sym(&mut self, k: &str) -> R<()> {
        if self.is_sym(k) {
            self.next();
            Ok(())
        } else {
            self.err(&format!("expected '{k}'"))
        }
    }
    fn opt_semi(&mut self) {
        if self.is_sym(";") {
            self.next();
        }
    }
    fn ident(&mut self) -> R<String> {
        match self.peek().clone() {
            Tok::Id(s) if !KEYWORDS.contains(&s.as_str()) => {
                self.next();
                Ok(s)
            }
            _ => self.err("expected a name"),
        }
    }

    pub fn pous(&mut self) -> R<Vec<Pou>> {
        let mut out = Vec::new();
        let mut globals: Vec<VarDecl> = Vec::new();
        loop {
            match self.peek().clone() {
                Tok::Eof => break,
                Tok::Id(k) if k == "PROGRAM" || k == "FUNCTION_BLOCK" || k == "FUNCTION" => {
                    let line = self.line();
                    self.next();
                    let kind = match k.as_str() {
                        "PROGRAM" => PouKind::Program,
                        "FUNCTION_BLOCK" => PouKind::FunctionBlock,
                        _ => PouKind::Function,
                    };
                    let name = self.ident()?;
                    let ret = if kind == PouKind::Function && self.is_sym(":") {
                        self.next();
                        Some(self.ty()?)
                    } else {
                        None
                    };
                    let mut vars = Vec::new();
                    while self.is_var_kw() {
                        vars.extend(self.var_block()?);
                    }
                    let end = match kind {
                        PouKind::Program => "END_PROGRAM",
                        PouKind::FunctionBlock => "END_FUNCTION_BLOCK",
                        PouKind::Function => "END_FUNCTION",
                    };
                    let body = self.stmts(&[end])?;
                    self.kw(end)?;
                    self.opt_semi();
                    out.push(Pou { kind, name, ret, vars, body, line });
                }
                Tok::Id(k) if k == "VAR_GLOBAL" || k == "CONFIGURATION" => {
                    if k == "CONFIGURATION" {
                        return self.err("CONFIGURATION is not supported; declare VAR_GLOBAL at the top level");
                    }
                    globals.extend(self.var_block()?);
                }
                _ => return self.err("expected PROGRAM, FUNCTION_BLOCK, FUNCTION or VAR_GLOBAL"),
            }
        }
        if !globals.is_empty() {
            out.insert(0, Pou { kind: PouKind::Program, name: "$GLOBALS".into(), ret: None, vars: globals, body: vec![], line: 1 });
        }
        Ok(out)
    }
    fn is_var_kw(&self) -> bool {
        matches!(self.peek(), Tok::Id(s) if s.starts_with("VAR"))
    }
    fn var_block(&mut self) -> R<Vec<VarDecl>> {
        let sect = match self.next() {
            Tok::Id(s) => match s.as_str() {
                "VAR" => Sect::Var,
                "VAR_INPUT" => Sect::Input,
                "VAR_OUTPUT" => Sect::Output,
                "VAR_IN_OUT" => Sect::InOut,
                "VAR_GLOBAL" | "VAR_EXTERNAL" => Sect::Global,
                "VAR_TEMP" => Sect::Temp,
                _ => return self.err("unknown variable section"),
            },
            _ => return self.err("expected VAR"),
        };
        while self.is_kw("CONSTANT") || self.is_kw("RETAIN") || self.is_kw("PERSISTENT") || self.is_kw("NON_RETAIN") {
            self.next();
        }
        let mut out = Vec::new();
        while !self.is_kw("END_VAR") {
            let line = self.line();
            let mut names = vec![self.ident()?];
            while self.is_sym(",") {
                self.next();
                names.push(self.ident()?);
            }
            let at = if self.is_kw("AT") {
                self.next();
                match self.next() {
                    Tok::Addr(a) => Some(a),
                    _ => return self.err("expected an address like %IX0.0 after AT"),
                }
            } else {
                None
            };
            self.sym(":")?;
            let ty = self.ty()?;
            let init = if self.is_sym(":=") {
                self.next();
                Some(self.expr_or_list()?)
            } else {
                None
            };
            self.sym(";")?;
            for n in names {
                out.push(VarDecl { name: n, ty: ty.clone(), init: init.clone(), sect, at: at.clone(), line });
            }
        }
        self.kw("END_VAR")?;
        self.opt_semi();
        Ok(out)
    }
    fn expr_or_list(&mut self) -> R<Expr> {
        if self.is_sym("[") {
            let line = self.line();
            self.next();
            let mut v = vec![self.expr()?];
            while self.is_sym(",") {
                self.next();
                v.push(self.expr()?);
            }
            self.sym("]")?;
            Ok(Expr::List(v, line))
        } else {
            self.expr()
        }
    }
    fn ty(&mut self) -> R<TypeRef> {
        if self.is_kw("ARRAY") {
            self.next();
            self.sym("[")?;
            let lo = self.const_int()?;
            self.sym("..")?;
            let hi = self.const_int()?;
            self.sym("]")?;
            self.kw("OF")?;
            let el = self.ty()?;
            return Ok(TypeRef::Array(lo, hi, Box::new(el)));
        }
        let n = match self.next() {
            Tok::Id(s) => s,
            _ => return self.err("expected a type"),
        };
        if (n == "STRING" || n == "WSTRING") && (self.is_sym("(") || self.is_sym("[")) {
            let close = if self.is_sym("(") { ")" } else { "]" };
            self.next();
            self.const_int()?;
            self.sym(close)?;
        }
        Ok(TypeRef::Named(n))
    }
    fn const_int(&mut self) -> R<i64> {
        let neg = if self.is_sym("-") {
            self.next();
            true
        } else {
            false
        };
        match self.next() {
            Tok::Int(v) => Ok(if neg { -v } else { v }),
            _ => self.err("expected a whole number"),
        }
    }

    fn stmts(&mut self, ends: &[&str]) -> R<Vec<Stmt>> {
        let mut out = Vec::new();
        loop {
            if let Tok::Id(s) = self.peek() {
                if ends.contains(&s.as_str()) {
                    break;
                }
            }
            if matches!(self.peek(), Tok::Eof) {
                return self.err(&format!("expected {}", ends.join(" or ")));
            }
            if self.is_sym(";") {
                self.next();
                continue;
            }
            out.push(self.stmt()?);
        }
        Ok(out)
    }
    fn stmt(&mut self) -> R<Stmt> {
        let line = self.line();
        if let Tok::Id(k) = self.peek().clone() {
            match k.as_str() {
                "IF" => {
                    self.next();
                    let mut arms = Vec::new();
                    let c = self.expr()?;
                    self.kw("THEN")?;
                    let b = self.stmts(&["ELSIF", "ELSE", "END_IF"])?;
                    arms.push((c, b));
                    let mut els = Vec::new();
                    loop {
                        if self.is_kw("ELSIF") {
                            self.next();
                            let c = self.expr()?;
                            self.kw("THEN")?;
                            let b = self.stmts(&["ELSIF", "ELSE", "END_IF"])?;
                            arms.push((c, b));
                        } else if self.is_kw("ELSE") {
                            self.next();
                            els = self.stmts(&["END_IF"])?;
                        } else {
                            break;
                        }
                    }
                    self.kw("END_IF")?;
                    self.opt_semi();
                    return Ok(Stmt::If(arms, els, line));
                }
                "CASE" => {
                    self.next();
                    let sel = self.expr()?;
                    self.kw("OF")?;
                    let mut arms = Vec::new();
                    let mut els = Vec::new();
                    loop {
                        if self.is_kw("END_CASE") {
                            break;
                        }
                        if self.is_kw("ELSE") {
                            self.next();
                            els = self.stmts(&["END_CASE"])?;
                            break;
                        }
                        let mut labels = Vec::new();
                        loop {
                            let a = self.const_int()?;
                            let b = if self.is_sym("..") {
                                self.next();
                                self.const_int()?
                            } else {
                                a
                            };
                            labels.push((a, b));
                            if self.is_sym(",") {
                                self.next();
                            } else {
                                break;
                            }
                        }
                        self.sym(":")?;
                        let body = self.case_body()?;
                        arms.push((labels, body));
                    }
                    self.kw("END_CASE")?;
                    self.opt_semi();
                    return Ok(Stmt::Case(sel, arms, els, line));
                }
                "FOR" => {
                    self.next();
                    let v = self.ident()?;
                    self.sym(":=")?;
                    let a = self.expr()?;
                    self.kw("TO")?;
                    let b = self.expr()?;
                    let by = if self.is_kw("BY") {
                        self.next();
                        Some(self.expr()?)
                    } else {
                        None
                    };
                    self.kw("DO")?;
                    let body = self.stmts(&["END_FOR"])?;
                    self.kw("END_FOR")?;
                    self.opt_semi();
                    return Ok(Stmt::For(v, a, b, by, body, line));
                }
                "WHILE" => {
                    self.next();
                    let c = self.expr()?;
                    self.kw("DO")?;
                    let body = self.stmts(&["END_WHILE"])?;
                    self.kw("END_WHILE")?;
                    self.opt_semi();
                    return Ok(Stmt::While(c, body, line));
                }
                "REPEAT" => {
                    self.next();
                    let body = self.stmts(&["UNTIL"])?;
                    self.kw("UNTIL")?;
                    let c = self.expr()?;
                    self.kw("END_REPEAT")?;
                    self.opt_semi();
                    return Ok(Stmt::Repeat(body, c, line));
                }
                "EXIT" => {
                    self.next();
                    self.sym(";")?;
                    return Ok(Stmt::Exit(line));
                }
                "RETURN" => {
                    self.next();
                    self.sym(";")?;
                    return Ok(Stmt::Return(line));
                }
                _ => {}
            }
        }
        let lhs = self.postfix()?;
        if self.is_sym(":=") {
            self.next();
            let e = self.expr()?;
            self.sym(";")?;
            return Ok(Stmt::Assign(lhs, e, line));
        }
        if matches!(lhs, Expr::Path(..)) && self.is_sym("(") {
            // an indexed instance call: a[i](...)
            self.next();
            let args = self.args()?;
            self.sym(";")?;
            return Ok(Stmt::Call(lhs, args, line));
        }
        match lhs {
            Expr::Call(n, args, l) => {
                self.sym(";")?;
                Ok(Stmt::Call(Expr::Path(vec![Seg::Name(n)], l), args, line))
            }
            _ => self.err("expected ':=' or a call"),
        }
    }
    /// statements of one CASE branch: stop at the next label (an integer followed by ':' / ',' / '..'), ELSE or END_CASE
    fn case_body(&mut self) -> R<Vec<Stmt>> {
        let mut out = Vec::new();
        loop {
            if self.is_kw("END_CASE") || self.is_kw("ELSE") || matches!(self.peek(), Tok::Eof) {
                break;
            }
            let at_label = {
                let mut j = self.i;
                if matches!(self.t[j].t, Tok::Sym("-")) {
                    j += 1;
                }
                matches!(self.t[j].t, Tok::Int(_)) && matches!(self.t.get(j + 1).map(|x| &x.t), Some(Tok::Sym(":")) | Some(Tok::Sym(",")) | Some(Tok::Sym("..")))
            };
            if at_label {
                break;
            }
            if self.is_sym(";") {
                self.next();
                continue;
            }
            out.push(self.stmt()?);
        }
        Ok(out)
    }

    pub fn expr(&mut self) -> R<Expr> {
        self.bin(0)
    }
    fn bin(&mut self, lvl: usize) -> R<Expr> {
        const LV: [&[&str]; 7] = [&["OR"], &["XOR"], &["AND"], &["=", "<>"], &["<", ">", "<=", ">="], &["+", "-"], &["*", "/", "MOD"]];
        if lvl == LV.len() {
            return self.power();
        }
        let mut l = self.bin(lvl + 1)?;
        loop {
            let line = self.line();
            let op = match self.peek() {
                Tok::Id(s) if LV[lvl].contains(&s.as_str()) => s.clone(),
                Tok::Sym(s) if LV[lvl].contains(s) => s.to_string(),
                _ => break,
            };
            self.next();
            let r = self.bin(lvl + 1)?;
            l = Expr::Bin(op, Box::new(l), Box::new(r), line);
        }
        Ok(l)
    }
    fn power(&mut self) -> R<Expr> {
        let l = self.unary()?;
        if self.is_sym("**") {
            let line = self.line();
            self.next();
            let r = self.unary()?;
            return Ok(Expr::Bin("**".into(), Box::new(l), Box::new(r), line));
        }
        Ok(l)
    }
    fn unary(&mut self) -> R<Expr> {
        let line = self.line();
        if self.is_sym("-") {
            self.next();
            return Ok(Expr::Un("-", Box::new(self.unary()?), line));
        }
        if self.is_sym("+") {
            self.next();
            return self.unary();
        }
        if self.is_kw("NOT") {
            self.next();
            return Ok(Expr::Un("NOT", Box::new(self.unary()?), line));
        }
        self.postfix()
    }
    fn postfix(&mut self) -> R<Expr> {
        let line = self.line();
        match self.peek().clone() {
            Tok::Int(_) | Tok::Real(_) | Tok::Time(_) | Tok::Str(_) | Tok::Bool(_) => {
                let t = self.next();
                Ok(Expr::Lit(t, line))
            }
            Tok::Sym("(") => {
                self.next();
                let e = self.expr()?;
                self.sym(")")?;
                Ok(e)
            }
            // 0.8: MOD(a, b), the function form of the MOD operator (MOD is a keyword)
            Tok::Id(ref k) if k == "MOD" && matches!(self.t.get(self.i + 1).map(|x| &x.t), Some(Tok::Sym("("))) => {
                self.next();
                self.next();
                let args = self.args()?;
                Ok(Expr::Call("MOD".into(), args, line))
            }
            Tok::Id(_) => {
                let n = self.ident()?;
                if self.is_sym("(") {
                    self.next();
                    let args = self.args()?;
                    return Ok(Expr::Call(n, args, line));
                }
                let mut segs = vec![Seg::Name(n)];
                loop {
                    if self.is_sym(".") {
                        self.next();
                        // bit access x.3 is not supported; a member name is
                        segs.push(Seg::Name(self.ident()?));
                    } else if self.is_sym("[") {
                        self.next();
                        let e = self.expr()?;
                        self.sym("]")?;
                        segs.push(Seg::Index(Box::new(e)));
                    } else {
                        break;
                    }
                }
                if self.is_sym("(") && segs.iter().all(|s| matches!(s, Seg::Name(_))) {
                    self.next();
                    let args = self.args()?;
                    let name = segs.iter().map(|s| if let Seg::Name(n) = s { n.clone() } else { String::new() }).collect::<Vec<_>>().join(".");
                    return Ok(Expr::Call(name, args, line));
                }
                Ok(Expr::Path(segs, line))
            }
            _ => self.err("expected a value"),
        }
    }
    fn args(&mut self) -> R<Vec<Arg>> {
        let mut out = Vec::new();
        if self.is_sym(")") {
            self.next();
            return Ok(out);
        }
        loop {
            // named:  NAME := expr   or   NAME => var
            let named = matches!(self.peek(), Tok::Id(_)) && matches!(self.t.get(self.i + 1).map(|x| &x.t), Some(Tok::Sym(":=")) | Some(Tok::Sym("=>")));
            if named {
                let n = self.ident()?;
                let out_ = self.is_sym("=>");
                self.next();
                let e = self.expr()?;
                out.push(Arg { name: Some(n), out: out_, e });
            } else {
                out.push(Arg { name: None, out: false, e: self.expr()? });
            }
            if self.is_sym(",") {
                self.next();
                continue;
            }
            self.sym(")")?;
            break;
        }
        Ok(out)
    }
}

pub const KEYWORDS: [&str; 44] = [
    "PROGRAM", "END_PROGRAM", "FUNCTION_BLOCK", "END_FUNCTION_BLOCK", "FUNCTION", "END_FUNCTION", "VAR", "VAR_INPUT", "VAR_OUTPUT", "VAR_IN_OUT", "VAR_GLOBAL", "VAR_TEMP", "END_VAR", "IF",
    "THEN", "ELSIF", "ELSE", "END_IF", "CASE", "OF", "END_CASE", "FOR", "TO", "BY", "DO", "END_FOR", "WHILE", "END_WHILE", "REPEAT", "UNTIL", "END_REPEAT", "EXIT", "RETURN", "AND", "OR",
    "XOR", "NOT", "MOD", "ARRAY", "AT", "CONSTANT", "RETAIN", "TRUE", "FALSE",
];
