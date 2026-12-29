//! HYDRA PLC: a Structured Text (IEC 61131-3 subset) compiler and a bytecode virtual machine.
//!
//! The VM has no clock of its own: the host calls [`Vm::scan_at`] with the exact scan time, so a scan happens at the
//! solver time of its event and the result does not depend on playback speed.
//!
//! Supported: PROGRAM, FUNCTION_BLOCK, FUNCTION, VAR / VAR_INPUT / VAR_OUTPUT / VAR_IN_OUT (by value) / VAR_GLOBAL /
//! VAR_TEMP, AT addresses; BOOL, integer types, REAL, LREAL, TIME, STRING, ARRAY [a..b] OF …; IF, CASE, FOR, WHILE,
//! REPEAT, EXIT, RETURN; standard blocks TON TOF TP TONR CTU CTD CTUD R_TRIG F_TRIG SR RS and HYDRA's PT1, RAMP, PID;
//! functions ABS SQRT … MIN MAX LIMIT SEL MUX MOVE ADD SUB MUL DIV MOD EXPT SHL SHR ROL ROR NORM_X SCALE_X, conversions.
pub mod ast;
pub mod lex;

use ast::*;
use lex::Tok;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

#[derive(Clone, Debug, PartialEq)]
pub enum V {
    B(bool),
    I(i64),
    R(f64),
    T(f64), // seconds
    S(Rc<str>),
}
impl V {
    pub fn f(&self) -> f64 {
        match self {
            V::B(b) => *b as i64 as f64,
            V::I(i) => *i as f64,
            V::R(r) | V::T(r) => *r,
            V::S(_) => 0.0,
        }
    }
    pub fn b(&self) -> bool {
        match self {
            V::B(b) => *b,
            V::I(i) => *i != 0,
            V::R(r) | V::T(r) => *r != 0.0,
            V::S(s) => !s.is_empty(),
        }
    }
    pub fn to_json(&self) -> String {
        match self {
            V::B(b) => b.to_string(),
            V::I(i) => i.to_string(),
            V::R(r) | V::T(r) => if r.is_finite() { format!("{r}") } else { "null".into() },
            V::S(s) => format!("{:?}", s.as_ref()),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Scal {
    Bool,
    Int,
    Real,
    Time,
    Str,
}
impl Scal {
    fn zero(self) -> V {
        match self {
            Scal::Bool => V::B(false),
            Scal::Int => V::I(0),
            Scal::Real => V::R(0.0),
            Scal::Time => V::T(0.0),
            Scal::Str => V::S(Rc::from("")),
        }
    }
    pub fn name(self) -> &'static str {
        match self {
            Scal::Bool => "BOOL",
            Scal::Int => "INT",
            Scal::Real => "REAL",
            Scal::Time => "TIME",
            Scal::Str => "STRING",
        }
    }
    fn coerce(self, v: V) -> Result<V, String> {
        Ok(match (self, v) {
            (Scal::Bool, V::B(b)) => V::B(b),
            (Scal::Bool, V::I(i)) => V::B(i != 0),
            (Scal::Int, V::I(i)) => V::I(i),
            (Scal::Int, V::R(r)) => V::I(r.trunc() as i64),
            (Scal::Int, V::B(b)) => V::I(b as i64),
            (Scal::Int, V::T(t)) => V::I((t * 1000.0).round() as i64),
            (Scal::Real, V::I(i)) => V::R(i as f64),
            (Scal::Real, V::R(r)) => V::R(r),
            (Scal::Real, V::T(t)) => V::R(t * 1000.0),
            (Scal::Time, V::T(t)) => V::T(t),
            (Scal::Time, V::I(i)) => V::T(i as f64 / 1000.0),
            (Scal::Time, V::R(r)) => V::T(r / 1000.0),
            (Scal::Str, V::S(s)) => V::S(s),
            (t, v) => return Err(format!("cannot store {v:?} in a {} variable", t.name())),
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum StdFb {
    Ton,
    Tof,
    Tp,
    /// 0.8: retentive on-delay (TONR): ET adds up while IN is TRUE and keeps its value when IN drops; R clears it
    Tonr,
    Ctu,
    Ctd,
    Ctud,
    RTrig,
    FTrig,
    Sr,
    Rs,
    Pt1,
    Ramp,
    Pid,
}
impl StdFb {
    fn by_name(n: &str) -> Option<StdFb> {
        Some(match n {
            "TON" => StdFb::Ton,
            "TOF" => StdFb::Tof,
            "TP" => StdFb::Tp,
            "TONR" => StdFb::Tonr,
            "CTU" => StdFb::Ctu,
            "CTD" => StdFb::Ctd,
            "CTUD" => StdFb::Ctud,
            "R_TRIG" => StdFb::RTrig,
            "F_TRIG" => StdFb::FTrig,
            "SR" => StdFb::Sr,
            "RS" => StdFb::Rs,
            "PT1" => StdFb::Pt1,
            "RAMP" => StdFb::Ramp,
            "PID" => StdFb::Pid,
            _ => return None,
        })
    }
    /// field name, type, is input
    fn fields(self) -> &'static [(&'static str, Scal, bool)] {
        use Scal::*;
        match self {
            StdFb::Ton | StdFb::Tof | StdFb::Tp => &[("IN", Bool, true), ("PT", Time, true), ("Q", Bool, false), ("ET", Time, false), ("_T0", Time, false), ("_RUN", Bool, false)],
            StdFb::Tonr => &[("IN", Bool, true), ("PT", Time, true), ("R", Bool, true), ("Q", Bool, false), ("ET", Time, false), ("_TL", Time, false), ("_RUN", Bool, false)],
            StdFb::Ctu => &[("CU", Bool, true), ("R", Bool, true), ("PV", Int, true), ("Q", Bool, false), ("CV", Int, false), ("_P", Bool, false)],
            StdFb::Ctd => &[("CD", Bool, true), ("LD", Bool, true), ("PV", Int, true), ("Q", Bool, false), ("CV", Int, false), ("_P", Bool, false)],
            StdFb::Ctud => &[("CU", Bool, true), ("CD", Bool, true), ("R", Bool, true), ("LD", Bool, true), ("PV", Int, true), ("QU", Bool, false), ("QD", Bool, false), ("CV", Int, false), ("_PU", Bool, false), ("_PD", Bool, false)],
            StdFb::RTrig | StdFb::FTrig => &[("CLK", Bool, true), ("Q", Bool, false), ("_M", Bool, false)],
            StdFb::Sr => &[("S1", Bool, true), ("R", Bool, true), ("Q1", Bool, false)],
            StdFb::Rs => &[("S", Bool, true), ("R1", Bool, true), ("Q1", Bool, false)],
            StdFb::Pt1 => &[("IN", Real, true), ("T", Time, true), ("OUT", Real, false), ("_INIT", Bool, false), ("_TL", Time, false)],
            StdFb::Ramp => &[("IN", Real, true), ("RATE", Real, true), ("OUT", Real, false), ("_INIT", Bool, false), ("_TL", Time, false)],
            StdFb::Pid => &[("SP", Real, true), ("PV", Real, true), ("KP", Real, true), ("TI", Time, true), ("TD", Time, true), ("LO", Real, true), ("HI", Real, true), ("OUT", Real, false), ("_I", Real, false), ("_E", Real, false), ("_TL", Time, false), ("_INIT", Bool, false)],
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
enum Ty {
    S(Scal),
    Arr(i64, i64, Box<Ty>),
    Fb(usize),
    Std(StdFb),
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Bf {
    Abs,
    Sqrt,
    Ln,
    Log,
    Exp,
    Sin,
    Cos,
    Tan,
    Asin,
    Acos,
    Atan,
    Min,
    Max,
    Limit,
    Sel,
    Trunc,
    Round,
    Len,
    Concat,
    Conv(Scal),
    // 0.8: IEC function forms of the operators, MUX, MOVE, bit shifts and the Siemens-style scaling pair
    Add,
    Sub,
    Mul,
    Div,
    Mod,
    Expt,
    Move,
    Mux,
    Shl,
    Shr,
    Rol,
    Ror,
    NormX,
    ScaleX,
}

#[derive(Clone, Debug)]
enum Op {
    Const(V),
    Load(usize, bool),
    Store(usize, bool, Scal),
    PushAddr(usize, bool),
    AddrIdx(i64, i64, usize, usize), // lo, hi, elem size, line
    AddrOff(usize),
    LoadA,
    StoreA(Scal), // stack: value, addr
    Bin(&'static str, usize),
    Neg,
    Not,
    InRange(i64, i64),
    Jmp(usize),
    Jz(usize),
    Pop,
    Dup,
    CallFb(usize, usize, bool), // fb, off, global
    CallFbA(usize),             // addr on stack
    CallStd(StdFb, usize, bool),
    CallStdA(StdFb),
    CallFn(usize),
    Builtin(Bf, usize, usize), // fn, argc, line
    Ret,
}

struct Code {
    ops: Vec<Op>,
    marks: HashMap<usize, usize>, // op index where a statement starts -> its source line
}

type Frame = (usize, usize, usize, usize); // code, pc, base, stack height

/// a scan stopped at a breakpoint, ready to go on from the same instruction
struct Pause {
    prog: usize, // index into progs
    frames: Vec<Frame>,
    budget: u64,
    line: usize,
}

#[derive(Clone, Debug)]
struct Field {
    name: String,
    off: usize,
    ty: Ty,
    sect: Sect,
    init: Option<Expr>,
    at: Option<String>,
}

#[derive(Clone, Debug)]
struct Unit {
    name: String,
    kind: PouKind,
    fields: Vec<Field>,
    size: usize,
    code: usize,
    base: usize, // programs and functions: absolute region; FBs: 0
    ret: Option<Scal>,
}

/// one variable the host can read or write: a top-level PROGRAM or global variable
#[derive(Clone, Debug)]
pub struct VarInfo {
    pub name: String,
    pub prog: String,
    pub addr: usize,
    pub ty: Scal,
    pub at: Option<String>,
    pub sect: &'static str,
}

pub struct Vm {
    mem: Vec<V>,
    codes: Vec<Code>,
    units: Vec<Unit>,
    progs: Vec<usize>,
    stack: Vec<V>,
    pub now: f64,
    pub vars: Vec<VarInfo>,
    pub limit: u64,
    pub fault: Option<String>,
    pub scans: u64,
    last_scan: Option<f64>,
    breaks: HashSet<usize>,
    pause: Option<Pause>,
}

struct Cx<'a> {
    units: &'a [Unit],
    unit: usize,
    globals: &'a HashMap<String, (usize, Ty)>,
    errs: &'a mut Vec<String>,
    ops: Vec<Op>,
    loops: Vec<Vec<usize>>,
    marks: Vec<(usize, usize)>,
}

fn sizeof(units: &[Unit], t: &Ty) -> usize {
    match t {
        Ty::S(_) => 1,
        Ty::Arr(lo, hi, e) => ((hi - lo + 1).max(0) as usize) * sizeof(units, e),
        Ty::Fb(i) => units[*i].size,
        Ty::Std(k) => k.fields().len(),
    }
}

fn scal_by_name(n: &str) -> Option<Scal> {
    Some(match n {
        "BOOL" => Scal::Bool,
        "INT" | "DINT" | "SINT" | "LINT" | "UINT" | "UDINT" | "USINT" | "ULINT" | "WORD" | "DWORD" | "BYTE" | "LWORD" => Scal::Int,
        "REAL" | "LREAL" => Scal::Real,
        "TIME" | "LTIME" => Scal::Time,
        "STRING" | "WSTRING" => Scal::Str,
        _ => return None,
    })
}

fn const_eval(e: &Expr) -> Result<V, String> {
    match e {
        Expr::Lit(t, _) => Ok(lit(t)),
        Expr::Un("-", x, _) => Ok(match const_eval(x)? {
            V::I(i) => V::I(-i),
            V::R(r) => V::R(-r),
            V::T(r) => V::T(-r),
            v => v,
        }),
        Expr::Un("NOT", x, _) => Ok(V::B(!const_eval(x)?.b())),
        Expr::Bin(op, a, b, l) => binop(op, const_eval(a)?, const_eval(b)?).map_err(|m| format!("line {l}: {m}")),
        Expr::Path(_, l) | Expr::Call(_, _, l) | Expr::List(_, l) | Expr::Un(_, _, l) => Err(format!("line {l}: an initial value must be a constant")),
    }
}
fn lit(t: &Tok) -> V {
    match t {
        Tok::Int(i) => V::I(*i),
        Tok::Real(r) => V::R(*r),
        Tok::Time(s) => V::T(*s),
        Tok::Bool(b) => V::B(*b),
        Tok::Str(s) => V::S(Rc::from(s.as_str())),
        _ => V::B(false),
    }
}

fn binop(op: &str, a: V, b: V) -> Result<V, String> {
    use V::*;
    let num = |x: &V| matches!(x, I(_) | R(_));
    Ok(match op {
        "AND" | "OR" | "XOR" => match (&a, &b) {
            (I(x), I(y)) => I(match op {
                "AND" => x & y,
                "OR" => x | y,
                _ => x ^ y,
            }),
            _ => {
                let (x, y) = (a.b(), b.b());
                B(match op {
                    "AND" => x && y,
                    "OR" => x || y,
                    _ => x ^ y,
                })
            }
        },
        "=" | "<>" | "<" | ">" | "<=" | ">=" => {
            let c = match (&a, &b) {
                (S(x), S(y)) => x.as_ref().partial_cmp(y.as_ref()),
                (B(x), B(y)) => x.partial_cmp(y),
                _ => a.f().partial_cmp(&b.f()),
            };
            let c = c.ok_or("compare with NaN")?;
            use std::cmp::Ordering::*;
            B(match op {
                "=" => c == Equal,
                "<>" => c != Equal,
                "<" => c == Less,
                ">" => c == Greater,
                "<=" => c != Greater,
                _ => c != Less,
            })
        }
        "+" | "-" => match (&a, &b) {
            (I(x), I(y)) => I(if op == "+" { x.wrapping_add(*y) } else { x.wrapping_sub(*y) }),
            (T(x), T(y)) => T(if op == "+" { x + y } else { x - y }),
            (S(x), S(y)) if op == "+" => S(Rc::from(format!("{x}{y}").as_str())),
            _ if num(&a) && num(&b) => R(if op == "+" { a.f() + b.f() } else { a.f() - b.f() }),
            _ => return Err(format!("cannot use {op} on {} and {}", tyname(&a), tyname(&b))),
        },
        "*" => match (&a, &b) {
            (I(x), I(y)) => I(x.wrapping_mul(*y)),
            (T(x), _) if num(&b) => T(x * b.f()),
            (_, T(y)) if num(&a) => T(a.f() * y),
            _ if num(&a) && num(&b) => R(a.f() * b.f()),
            _ => return Err(format!("cannot multiply {} and {}", tyname(&a), tyname(&b))),
        },
        "/" => match (&a, &b) {
            (I(_), I(0)) => return Err("division by zero".into()),
            (I(x), I(y)) => I(x / y),
            (T(x), T(y)) => R(x / y),
            (T(x), _) if num(&b) => T(x / b.f()),
            _ if num(&a) && num(&b) => R(a.f() / b.f()),
            _ => return Err(format!("cannot divide {} by {}", tyname(&a), tyname(&b))),
        },
        "MOD" => match (&a, &b) {
            (I(_), I(0)) => return Err("MOD by zero".into()),
            (I(x), I(y)) => I(x % y),
            _ if num(&a) && num(&b) => R(a.f() % b.f()),
            _ => return Err("MOD needs numbers".into()),
        },
        "**" => R(a.f().powf(b.f())),
        _ => return Err(format!("unknown operator {op}")),
    })
}
fn tyname(v: &V) -> &'static str {
    match v {
        V::B(_) => "BOOL",
        V::I(_) => "INT",
        V::R(_) => "REAL",
        V::T(_) => "TIME",
        V::S(_) => "STRING",
    }
}

/// compile with host I/O names declared as globals (the program can use them without declaring them);
/// `ext` = (name, type name such as BOOL or REAL). Line numbers stay those of `src`.
pub fn compile_with(src: &str, ext: &[(String, String)]) -> Result<Vm, Vec<String>> {
    if ext.is_empty() {
        return compile(src);
    }
    let mut pre = String::from("VAR_GLOBAL ");
    for (n, t) in ext {
        let ok = n.chars().next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_') && n.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
        if !ok || scal_by_name(&t.to_uppercase()).is_none() {
            return Err(vec![format!("I/O name {n} : {t} is not a valid Structured Text declaration")]);
        }
        pre.push_str(&format!("{n} : {t}; "));
    }
    pre.push_str("END_VAR ");
    compile(&(pre + src))
}

/// compile Structured Text into a VM; errors carry line numbers
pub fn compile(src: &str) -> Result<Vm, Vec<String>> {
    let toks = lex::lex(src).map_err(|e| vec![e])?;
    let pous = P::new(toks).pous().map_err(|e| vec![e])?;
    let mut errs = Vec::new();
    // units: user FBs first get indices so their names resolve as types
    let mut units: Vec<Unit> = pous.iter().map(|p| Unit { name: p.name.clone(), kind: p.kind, fields: vec![], size: 0, code: 0, base: 0, ret: None }).collect();
    let by_name: HashMap<String, usize> = units.iter().enumerate().map(|(i, u)| (u.name.clone(), i)).collect();
    if by_name.len() != units.len() {
        errs.push("two POUs have the same name".into());
    }
    let resolve = |t: &TypeRef, errs: &mut Vec<String>, line: usize| -> Ty {
        fn go(t: &TypeRef, by: &HashMap<String, usize>, pous: &[Pou], errs: &mut Vec<String>, line: usize) -> Ty {
            match t {
                TypeRef::Array(lo, hi, e) => Ty::Arr(*lo, *hi, Box::new(go(e, by, pous, errs, line))),
                TypeRef::Named(n) => {
                    if let Some(s) = scal_by_name(n) {
                        Ty::S(s)
                    } else if let Some(k) = StdFb::by_name(n) {
                        Ty::Std(k)
                    } else if let Some(&i) = by.get(n) {
                        if pous[i].kind == PouKind::FunctionBlock {
                            Ty::Fb(i)
                        } else {
                            errs.push(format!("line {line}: {n} is not a type"));
                            Ty::S(Scal::Int)
                        }
                    } else {
                        errs.push(format!("line {line}: unknown type {n}"));
                        Ty::S(Scal::Int)
                    }
                }
            }
        }
        go(t, &by_name, &pous, errs, line)
    };
    // field types
    let mut ftys: Vec<Vec<Ty>> = vec![];
    for p in &pous {
        ftys.push(p.vars.iter().map(|v| resolve(&v.ty, &mut errs, v.line)).collect());
    }
    // sizes: FBs in dependency order (an FB that contains itself is an error)
    let mut state = vec![0u8; units.len()];
    fn size_of_unit(i: usize, pous: &[Pou], ftys: &[Vec<Ty>], units: &mut Vec<Unit>, state: &mut Vec<u8>, errs: &mut Vec<String>) {
        if state[i] == 2 {
            return;
        }
        if state[i] == 1 {
            errs.push(format!("function block {} contains itself", pous[i].name));
            state[i] = 2;
            return;
        }
        state[i] = 1;
        let mut off = 0;
        let mut fields = vec![];
        if pous[i].kind == PouKind::Function {
            // slot 0 holds the return value
            off = 1;
        }
        for (k, v) in pous[i].vars.iter().enumerate() {
            let t = ftys[i][k].clone();
            let mut deps = vec![];
            collect_fb(&t, &mut deps);
            for d in deps {
                size_of_unit(d, pous, ftys, units, state, errs);
            }
            let sz = sizeof(units, &t);
            if v.sect == Sect::Global && pous[i].name != "$GLOBALS" {
                // VAR_GLOBAL inside a program: treated as a global (declared once)
            }
            fields.push(Field { name: v.name.clone(), off, ty: t, sect: v.sect, init: v.init.clone(), at: v.at.clone() });
            off += sz;
        }
        units[i].fields = fields;
        units[i].size = off;
        state[i] = 2;
    }
    fn collect_fb(t: &Ty, out: &mut Vec<usize>) {
        match t {
            Ty::Fb(i) => out.push(*i),
            Ty::Arr(_, _, e) => collect_fb(e, out),
            _ => {}
        }
    }
    for i in 0..units.len() {
        size_of_unit(i, &pous, &ftys, &mut units, &mut state, &mut errs);
    }
    for (i, p) in pous.iter().enumerate() {
        if let Some(r) = &p.ret {
            match resolve(r, &mut errs, p.line) {
                Ty::S(s) => units[i].ret = Some(s),
                _ => errs.push(format!("line {}: a FUNCTION must return a simple type", p.line)),
            }
        }
    }
    // absolute regions: programs (incl. $GLOBALS) and functions
    let mut top = 0usize;
    for u in units.iter_mut() {
        if u.kind != PouKind::FunctionBlock {
            u.base = top;
            top += u.size;
        }
    }
    // globals: every VAR_GLOBAL, wherever declared
    let mut globals: HashMap<String, (usize, Ty)> = HashMap::new();
    for u in &units {
        if u.kind == PouKind::Program {
            for f in &u.fields {
                if f.sect == Sect::Global || u.name == "$GLOBALS" {
                    globals.insert(f.name.clone(), (u.base + f.off, f.ty.clone()));
                }
            }
        }
    }
    // code
    let mut codes = vec![];
    for (i, p) in pous.iter().enumerate() {
        let mut cx = Cx { units: &units, unit: i, globals: &globals, errs: &mut errs, ops: vec![], loops: vec![], marks: vec![] };
        for s in &p.body {
            cx.stmt(s);
        }
        cx.ops.push(Op::Ret);
        let mut marks = HashMap::new();
        for (at, line) in cx.marks {
            marks.entry(at).or_insert(line);
        }
        codes.push(Code { ops: cx.ops, marks });
    }
    for (i, u) in units.iter_mut().enumerate() {
        u.code = i;
    }
    if !errs.is_empty() {
        return Err(errs);
    }
    let progs: Vec<usize> = units.iter().enumerate().filter(|(_, u)| u.kind == PouKind::Program && u.name != "$GLOBALS").map(|(i, _)| i).collect();
    if progs.is_empty() {
        return Err(vec!["no PROGRAM found".into()]);
    }
    let mut vm = Vm { mem: vec![V::B(false); top], codes, units, progs, stack: vec![], now: 0.0, vars: vec![], limit: 2_000_000, fault: None, scans: 0, last_scan: None, breaks: HashSet::new(), pause: None };
    // defaults and initial values
    let mut ierr = vec![];
    for i in 0..vm.units.len() {
        if vm.units[i].kind != PouKind::FunctionBlock {
            let base = vm.units[i].base;
            vm.init_unit(i, base, &mut ierr);
        }
    }
    if !ierr.is_empty() {
        return Err(ierr);
    }
    for u in &vm.units {
        if u.kind != PouKind::Program {
            continue;
        }
        for f in &u.fields {
            if let Ty::S(s) = f.ty {
                vm.vars.push(VarInfo {
                    name: f.name.clone(),
                    prog: if u.name == "$GLOBALS" { String::new() } else { u.name.clone() },
                    addr: u.base + f.off,
                    ty: s,
                    at: f.at.clone(),
                    sect: match f.sect {
                        Sect::Input => "input",
                        Sect::Output => "output",
                        Sect::Global => "global",
                        _ => "var",
                    },
                });
            }
        }
    }
    Ok(vm)
}

impl Vm {
    fn init_ty(&mut self, t: &Ty, a: usize, init: Option<&Expr>, errs: &mut Vec<String>) {
        match t {
            Ty::S(s) => {
                let v = match init {
                    Some(e) => const_eval(e).and_then(|v| s.coerce(v)).unwrap_or_else(|m| {
                        errs.push(m);
                        s.zero()
                    }),
                    None => s.zero(),
                };
                self.mem[a] = v;
            }
            Ty::Arr(lo, hi, e) => {
                let es = sizeof(&self.units, e);
                let items: Vec<Expr> = match init {
                    Some(Expr::List(v, _)) => v.clone(),
                    Some(x) => vec![x.clone()],
                    None => vec![],
                };
                for k in 0..((hi - lo + 1).max(0) as usize) {
                    let it = items.get(k).or(if items.len() == 1 { items.first() } else { None });
                    let e2 = (**e).clone();
                    self.init_ty(&e2, a + k * es, it, errs);
                }
            }
            Ty::Std(k) => {
                for (j, (_, s, _)) in k.fields().iter().enumerate() {
                    self.mem[a + j] = s.zero();
                }
            }
            Ty::Fb(i) => self.init_unit(*i, a, errs),
        }
    }
    fn init_unit(&mut self, i: usize, base: usize, errs: &mut Vec<String>) {
        if let Some(r) = self.units[i].ret {
            self.mem[base] = r.zero();
        }
        let fields = self.units[i].fields.clone();
        for f in &fields {
            self.init_ty(&f.ty, base + f.off, f.init.as_ref(), errs);
        }
    }

    pub fn find(&self, name: &str) -> Option<&VarInfo> {
        let n = name.to_uppercase();
        if n.starts_with('%') {
            return self.vars.iter().find(|v| v.at.as_deref() == Some(n.as_str()));
        }
        if let Some((p, v)) = n.split_once('.') {
            return self.vars.iter().find(|x| x.prog == p && x.name == v);
        }
        self.vars.iter().find(|x| x.name == n)
    }
    pub fn get(&self, name: &str) -> Option<V> {
        self.find(name).map(|v| self.mem[v.addr].clone())
    }
    pub fn set(&mut self, name: &str, v: V) -> Result<(), String> {
        let Some(info) = self.find(name).cloned() else { return Err(format!("no PLC variable {name}")) };
        self.mem[info.addr] = info.ty.coerce(v)?;
        Ok(())
    }
    pub fn get_addr(&self, a: usize) -> &V {
        &self.mem[a]
    }
    pub fn set_addr(&mut self, a: usize, ty: Scal, v: V) {
        if let Ok(x) = ty.coerce(v) {
            self.mem[a] = x;
        }
    }

    /// run every PROGRAM once, at exactly time `t` (seconds)
    /// When a breakpoint is hit the scan stops there: `paused()` then names the line, and `resume()` finishes the scan.
    pub fn scan_at(&mut self, t: f64) -> Result<(), String> {
        if let Some(f) = &self.fault {
            return Err(f.clone());
        }
        if self.pause.is_some() {
            return Err("the PLC is paused at a breakpoint; resume it first".into());
        }
        self.now = t;
        self.run_progs(0, None, self.limit, false)
    }

    fn run_progs(&mut self, from: usize, mut frames: Option<Vec<Frame>>, mut budget: u64, mut skip: bool) -> Result<(), String> {
        for k in from..self.progs.len() {
            let u = self.progs[k];
            let fr = frames.take().unwrap_or_else(|| vec![(self.units[u].code, 0, self.units[u].base, self.stack.len())]);
            match self.exec(fr, &mut budget, skip) {
                Err(e) => {
                    let m = format!("PLC fault in {} at t = {:.4} s: {e}", self.units[u].name, self.now);
                    self.fault = Some(m.clone());
                    return Err(m);
                }
                Ok(Some((fr, line))) => {
                    self.pause = Some(Pause { prog: k, frames: fr, budget, line });
                    return Ok(());
                }
                Ok(None) => {}
            }
            skip = false;
        }
        self.scans += 1;
        self.last_scan = Some(self.now);
        Ok(())
    }

    /// forget a runtime fault so the next scan runs again (the variables keep their values; a breakpoint pause stays)
    pub fn clear_fault(&mut self) {
        self.fault = None;
        if self.pause.is_none() {
            self.stack.clear();
        }
    }

    /// stop before any statement that starts on one of these source lines (empty: no breakpoints)
    pub fn set_breakpoints(&mut self, lines: &[usize]) {
        self.breaks = lines.iter().copied().collect();
    }
    /// the source lines where a statement starts, so where a breakpoint can stop
    pub fn break_lines(&self) -> Vec<usize> {
        let mut v: Vec<usize> = self.codes.iter().flat_map(|c| c.marks.values().copied()).collect();
        v.sort_unstable();
        v.dedup();
        v
    }
    /// where the current scan is stopped: (program or block name, line, scan time)
    pub fn paused(&self) -> Option<(String, usize, f64)> {
        let p = self.pause.as_ref()?;
        let c = p.frames.last()?.0;
        let name = self.units.iter().find(|u| u.code == c).map(|u| u.name.clone()).unwrap_or_default();
        Some((name, p.line, self.now))
    }
    /// finish the paused scan (or run on to the next breakpoint). true when the scan finished.
    pub fn resume(&mut self) -> Result<bool, String> {
        let Some(p) = self.pause.take() else { return Ok(true) };
        self.run_progs(p.prog, Some(p.frames), p.budget, true)?;
        Ok(self.pause.is_none())
    }
    /// leave the paused scan unfinished and forget it (used when the run is stopped or reset)
    pub fn abandon_pause(&mut self) {
        if self.pause.take().is_some() {
            self.stack.clear();
        }
    }

    fn std_fb(&mut self, k: StdFb, a: usize) {
        let now = self.now;
        let m = &mut self.mem;
        let b = |m: &Vec<V>, i: usize| m[a + i].b();
        let f = |m: &Vec<V>, i: usize| m[a + i].f();
        match k {
            StdFb::Ton => {
                let (inp, pt) = (b(m, 0), f(m, 1));
                if inp {
                    if !b(m, 5) {
                        m[a + 5] = V::B(true);
                        m[a + 4] = V::T(now);
                    }
                    let et = (now - f(m, 4)).min(pt).max(0.0);
                    m[a + 3] = V::T(et);
                    m[a + 2] = V::B(et >= pt - 1e-12);
                } else {
                    m[a + 5] = V::B(false);
                    m[a + 2] = V::B(false);
                    m[a + 3] = V::T(0.0);
                }
            }
            StdFb::Tof => {
                let (inp, pt) = (b(m, 0), f(m, 1));
                if inp {
                    m[a + 2] = V::B(true);
                    m[a + 3] = V::T(0.0);
                    m[a + 5] = V::B(false);
                } else if b(m, 2) {
                    if !b(m, 5) {
                        m[a + 5] = V::B(true);
                        m[a + 4] = V::T(now);
                    }
                    let et = (now - f(m, 4)).min(pt).max(0.0);
                    m[a + 3] = V::T(et);
                    if et >= pt - 1e-12 {
                        m[a + 2] = V::B(false);
                        m[a + 5] = V::B(false);
                    }
                }
            }
            StdFb::Tp => {
                let (inp, pt) = (b(m, 0), f(m, 1));
                let prev = b(m, 5);
                if !b(m, 2) && inp && !prev && f(m, 3) == 0.0 {
                    m[a + 2] = V::B(true);
                    m[a + 4] = V::T(now);
                }
                if b(m, 2) {
                    let et = (now - f(m, 4)).min(pt);
                    m[a + 3] = V::T(et);
                    if et >= pt - 1e-12 {
                        m[a + 2] = V::B(false);
                    }
                } else if !inp {
                    m[a + 3] = V::T(0.0);
                }
                m[a + 5] = V::B(inp);
            }
            StdFb::Tonr => {
                let (inp, pt, r) = (b(m, 0), f(m, 1), b(m, 2));
                let mut et = f(m, 4);
                if r {
                    et = 0.0;
                } else if inp && b(m, 6) {
                    et = (et + (now - f(m, 5)).max(0.0)).min(pt);
                }
                m[a + 6] = V::B(inp && !r);
                m[a + 5] = V::T(now);
                m[a + 4] = V::T(et);
                m[a + 3] = V::B(!r && et >= pt - 1e-12);
            }
            StdFb::Ctu => {
                let (cu, r) = (b(m, 0), b(m, 1));
                let mut cv = m[a + 4].f() as i64;
                if r {
                    cv = 0;
                } else if cu && !b(m, 5) {
                    cv += 1;
                }
                m[a + 5] = V::B(cu);
                m[a + 4] = V::I(cv);
                m[a + 3] = V::B(cv >= f(m, 2) as i64);
            }
            StdFb::Ctd => {
                let (cd, ld) = (b(m, 0), b(m, 1));
                let mut cv = m[a + 4].f() as i64;
                if ld {
                    cv = f(m, 2) as i64;
                } else if cd && !b(m, 5) {
                    cv -= 1;
                }
                m[a + 5] = V::B(cd);
                m[a + 4] = V::I(cv);
                m[a + 3] = V::B(cv <= 0);
            }
            StdFb::Ctud => {
                let (cu, cd, r, ld) = (b(m, 0), b(m, 1), b(m, 2), b(m, 3));
                let pv = f(m, 4) as i64;
                let mut cv = m[a + 7].f() as i64;
                if r {
                    cv = 0;
                } else if ld {
                    cv = pv;
                } else {
                    if cu && !b(m, 8) {
                        cv += 1;
                    }
                    if cd && !b(m, 9) {
                        cv -= 1;
                    }
                }
                m[a + 8] = V::B(cu);
                m[a + 9] = V::B(cd);
                m[a + 7] = V::I(cv);
                m[a + 5] = V::B(cv >= pv);
                m[a + 6] = V::B(cv <= 0);
            }
            StdFb::RTrig => {
                let c = b(m, 0);
                m[a + 1] = V::B(c && !b(m, 2));
                m[a + 2] = V::B(c);
            }
            StdFb::FTrig => {
                let c = b(m, 0);
                m[a + 1] = V::B(!c && b(m, 2));
                m[a + 2] = V::B(c);
            }
            StdFb::Sr => {
                let q = b(m, 0) || (!b(m, 1) && b(m, 2));
                m[a + 2] = V::B(q);
            }
            StdFb::Rs => {
                let q = !b(m, 1) && (b(m, 0) || b(m, 2));
                m[a + 2] = V::B(q);
            }
            StdFb::Pt1 | StdFb::Ramp => {
                let inp = f(m, 0);
                if !b(m, 3) {
                    m[a + 2] = V::R(inp);
                    m[a + 3] = V::B(true);
                    m[a + 4] = V::T(now);
                } else {
                    let dt = (now - f(m, 4)).max(0.0);
                    let out = f(m, 2);
                    let o = if k == StdFb::Pt1 {
                        let tc = f(m, 1);
                        if tc <= 0.0 { inp } else { out + (inp - out) * (1.0 - (-dt / tc).exp()) }
                    } else {
                        let r = f(m, 1).abs() * dt;
                        out + (inp - out).clamp(-r, r)
                    };
                    m[a + 2] = V::R(o);
                    m[a + 4] = V::T(now);
                }
            }
            StdFb::Pid => {
                let (sp, pv, kp, ti, td, lo, hi) = (f(m, 0), f(m, 1), f(m, 2), f(m, 3), f(m, 4), f(m, 5), f(m, 6));
                let e = sp - pv;
                let dt = if b(m, 11) { (now - f(m, 10)).max(0.0) } else { 0.0 };
                let mut i = f(m, 8);
                if ti > 0.0 && dt > 0.0 {
                    i += kp * e * dt / ti;
                }
                let d = if td > 0.0 && dt > 0.0 { kp * td * (e - f(m, 9)) / dt } else { 0.0 };
                let (lo, hi) = if hi > lo { (lo, hi) } else { (f64::NEG_INFINITY, f64::INFINITY) };
                let raw = kp * e + i + d;
                let out = raw.clamp(lo, hi);
                if raw != out {
                    i -= raw - out; // anti-windup: hold the integral at the limit
                }
                m[a + 7] = V::R(out);
                m[a + 8] = V::R(i);
                m[a + 9] = V::R(e);
                m[a + 10] = V::T(now);
                m[a + 11] = V::B(true);
            }
        }
    }

    /// run until the frames are done (Ok(None)) or a breakpoint is reached (Ok(Some(frames, line))).
    /// `skip`: don't stop on the very first instruction (it is the breakpoint we are resuming from).
    fn exec(&mut self, mut frames: Vec<Frame>, budget: &mut u64, mut skip: bool) -> Result<Option<(Vec<Frame>, usize)>, String> {
        while let Some(&mut (c, pc0, _, _)) = frames.last_mut() {
            if !self.breaks.is_empty() && !skip {
                if let Some(&line) = self.codes[c].marks.get(&pc0) {
                    if self.breaks.contains(&line) {
                        return Ok(Some((frames, line)));
                    }
                }
            }
            skip = false;
            let Some(&mut (c, ref mut pc, b, _)) = frames.last_mut() else { break };
            if *budget == 0 {
                return Err("watchdog: the scan did not finish (a loop runs too long)".into());
            }
            *budget -= 1;
            let op = self.codes[c].ops[*pc].clone();
            *pc += 1;
            match op {
                Op::Const(v) => self.stack.push(v),
                Op::Load(o, g) => self.stack.push(self.mem[if g { o } else { b + o }].clone()),
                Op::Store(o, g, t) => {
                    let v = self.stack.pop().unwrap();
                    self.mem[if g { o } else { b + o }] = t.coerce(v)?;
                }
                Op::PushAddr(o, g) => self.stack.push(V::I((if g { o } else { b + o }) as i64)),
                Op::AddrIdx(lo, hi, es, line) => {
                    let i = self.stack.pop().unwrap();
                    let i = match i {
                        V::I(x) => x,
                        v => v.f() as i64,
                    };
                    if i < lo || i > hi {
                        return Err(format!("line {line}: index {i} outside [{lo}..{hi}]"));
                    }
                    let a = self.stack.pop().unwrap().f() as usize;
                    self.stack.push(V::I((a + (i - lo) as usize * es) as i64));
                }
                Op::AddrOff(k) => {
                    let a = self.stack.pop().unwrap().f() as usize;
                    self.stack.push(V::I((a + k) as i64));
                }
                Op::LoadA => {
                    let a = self.stack.pop().unwrap().f() as usize;
                    self.stack.push(self.mem[a].clone());
                }
                Op::StoreA(t) => {
                    let a = self.stack.pop().unwrap().f() as usize;
                    let v = self.stack.pop().unwrap();
                    self.mem[a] = t.coerce(v)?;
                }
                Op::Bin(o, line) => {
                    let y = self.stack.pop().unwrap();
                    let x = self.stack.pop().unwrap();
                    self.stack.push(binop(o, x, y).map_err(|m| format!("line {line}: {m}"))?);
                }
                Op::Neg => {
                    let v = self.stack.pop().unwrap();
                    self.stack.push(match v {
                        V::I(i) => V::I(-i),
                        V::R(r) => V::R(-r),
                        V::T(r) => V::T(-r),
                        v => v,
                    });
                }
                Op::Not => {
                    let v = self.stack.pop().unwrap();
                    self.stack.push(match v {
                        V::I(i) => V::I(!i),
                        v => V::B(!v.b()),
                    });
                }
                Op::InRange(lo, hi) => {
                    let v = self.stack.pop().unwrap().f();
                    self.stack.push(V::B(v >= lo as f64 && v <= hi as f64));
                }
                Op::Jmp(t) => *pc = t,
                Op::Jz(t) => {
                    if !self.stack.pop().unwrap().b() {
                        *pc = t;
                    }
                }
                Op::Pop => {
                    self.stack.pop();
                }
                Op::Dup => {
                    let v = self.stack.last().unwrap().clone();
                    self.stack.push(v);
                }
                Op::CallFb(fb, o, g) => {
                    let nb = if g { o } else { b + o };
                    let h = self.stack.len();
                    frames.push((self.units[fb].code, 0, nb, h));
                }
                Op::CallFbA(fb) => {
                    let nb = self.stack.pop().unwrap().f() as usize;
                    let h = self.stack.len();
                    frames.push((self.units[fb].code, 0, nb, h));
                }
                Op::CallStd(k, o, g) => self.std_fb(k, if g { o } else { b + o }),
                Op::CallStdA(k) => {
                    let a = self.stack.pop().unwrap().f() as usize;
                    self.std_fb(k, a)
                }
                Op::CallFn(u) => {
                    let h = self.stack.len();
                    let base = self.units[u].base;
                    frames.push((self.units[u].code, 0, base, h));
                }
                Op::Builtin(f, n, line) => {
                    let at = self.stack.len() - n;
                    let args: Vec<V> = self.stack.drain(at..).collect();
                    self.stack.push(builtin(f, &args).map_err(|m| format!("line {line}: {m}"))?);
                }
                Op::Ret => {
                    let (_, _, _, h) = frames.pop().unwrap();
                    self.stack.truncate(h);
                }
            }
        }
        Ok(None)
    }

    /// every exported variable with its current value, as JSON
    pub fn vars_json(&self) -> String {
        let items: Vec<String> = self
            .vars
            .iter()
            .map(|v| format!("{{\"name\":{:?},\"prog\":{:?},\"type\":\"{}\",\"sect\":\"{}\",\"at\":{},\"value\":{}}}", v.name, v.prog, v.ty.name(), v.sect, v.at.as_ref().map(|a| format!("{a:?}")).unwrap_or("null".into()), self.mem[v.addr].to_json()))
            .collect();
        format!("[{}]", items.join(","))
    }
}

fn builtin(f: Bf, a: &[V]) -> Result<V, String> {
    let x = || a[0].f();
    Ok(match f {
        Bf::Abs => match &a[0] {
            V::I(i) => V::I(i.abs()),
            V::T(t) => V::T(t.abs()),
            _ => V::R(x().abs()),
        },
        Bf::Sqrt => V::R(x().sqrt()),
        Bf::Ln => V::R(x().ln()),
        Bf::Log => V::R(x().log10()),
        Bf::Exp => V::R(x().exp()),
        Bf::Sin => V::R(x().sin()),
        Bf::Cos => V::R(x().cos()),
        Bf::Tan => V::R(x().tan()),
        Bf::Asin => V::R(x().asin()),
        Bf::Acos => V::R(x().acos()),
        Bf::Atan => V::R(x().atan()),
        Bf::Min | Bf::Max => {
            let mut best = a[0].clone();
            for v in &a[1..] {
                let less = binop("<", v.clone(), best.clone())?.b();
                if less == (f == Bf::Min) {
                    best = v.clone();
                }
            }
            best
        }
        Bf::Limit => {
            let (mn, v, mx) = (&a[0], &a[1], &a[2]);
            if binop("<", v.clone(), mn.clone())?.b() {
                mn.clone()
            } else if binop(">", v.clone(), mx.clone())?.b() {
                mx.clone()
            } else {
                v.clone()
            }
        }
        Bf::Sel => {
            if a[0].b() {
                a[2].clone()
            } else {
                a[1].clone()
            }
        }
        Bf::Trunc => V::I(x().trunc() as i64),
        Bf::Round => V::I(x().round() as i64),
        Bf::Len => match &a[0] {
            V::S(s) => V::I(s.chars().count() as i64),
            _ => return Err("LEN needs a STRING".into()),
        },
        Bf::Concat => {
            let mut s = String::new();
            for v in a {
                match v {
                    V::S(x) => s.push_str(x),
                    o => s.push_str(&o.to_json()),
                }
            }
            V::S(Rc::from(s.as_str()))
        }
        Bf::Add | Bf::Mul => {
            let mut acc = a[0].clone();
            for v in &a[1..] {
                acc = binop(if f == Bf::Add { "+" } else { "*" }, acc, v.clone())?;
            }
            acc
        }
        Bf::Sub => binop("-", a[0].clone(), a[1].clone())?,
        Bf::Div => binop("/", a[0].clone(), a[1].clone())?,
        Bf::Mod => binop("MOD", a[0].clone(), a[1].clone())?,
        Bf::Expt => binop("**", a[0].clone(), a[1].clone())?,
        Bf::Move => a[0].clone(),
        Bf::Mux => {
            let k = a[0].f().trunc() as i64;
            let n = a.len() as i64 - 1;
            if k < 0 || k >= n {
                return Err(format!("MUX index {k} is outside 0 … {}", n - 1));
            }
            a[k as usize + 1].clone()
        }
        Bf::Shl | Bf::Shr | Bf::Rol | Bf::Ror => {
            // ANY_BIT shifts: 16-bit (WORD) like the Blocks word blocks; a value above 16#FFFF is taken as a 32-bit DWORD
            let x = a[0].f().trunc() as i64;
            let w: u32 = if (0..=0xFFFF).contains(&x) { 16 } else { 32 };
            let mask: u64 = if w == 16 { 0xFFFF } else { 0xFFFF_FFFF };
            let v = (x as u64) & mask;
            let k = a[1].f().trunc().max(0.0) as u32;
            let r = match f {
                Bf::Shl => if k >= w { 0 } else { (v << k) & mask },
                Bf::Shr => if k >= w { 0 } else { v >> k },
                Bf::Rol => { let k = k % w; if k == 0 { v } else { ((v << k) | (v >> (w - k))) & mask } }
                _ => { let k = k % w; if k == 0 { v } else { ((v >> k) | (v << (w - k))) & mask } }
            };
            V::I(r as i64)
        }
        Bf::NormX => {
            let (mn, v, mx) = (a[0].f(), a[1].f(), a[2].f());
            V::R(if mx != mn { (v - mn) / (mx - mn) } else { 0.0 })
        }
        Bf::ScaleX => {
            let (mn, v, mx) = (a[0].f(), a[1].f(), a[2].f());
            V::R(mn + v * (mx - mn))
        }
        Bf::Conv(t) => match (t, &a[0]) {
            (Scal::Str, v) => V::S(Rc::from(match v {
                V::S(s) => s.to_string(),
                V::T(s) => format!("T#{}ms", (s * 1000.0).round()),
                o => o.to_json(),
            }.as_str())),
            (Scal::Bool, v) => V::B(v.b()),
            (_, V::S(s)) => {
                let r: f64 = s.trim().parse().map_err(|_| format!("cannot convert '{s}' to a number"))?;
                t.coerce(V::R(r))?
            }
            (t, v) => t.coerce(v.clone())?,
        },
    })
}

fn bf_by_name(n: &str) -> Option<(Bf, usize, usize)> {
    // name → (fn, min args, max args)
    Some(match n {
        "ABS" => (Bf::Abs, 1, 1),
        "SQRT" => (Bf::Sqrt, 1, 1),
        "LN" => (Bf::Ln, 1, 1),
        "LOG" => (Bf::Log, 1, 1),
        "EXP" => (Bf::Exp, 1, 1),
        "SIN" => (Bf::Sin, 1, 1),
        "COS" => (Bf::Cos, 1, 1),
        "TAN" => (Bf::Tan, 1, 1),
        "ASIN" => (Bf::Asin, 1, 1),
        "ACOS" => (Bf::Acos, 1, 1),
        "ATAN" => (Bf::Atan, 1, 1),
        "MIN" => (Bf::Min, 2, 16),
        "MAX" => (Bf::Max, 2, 16),
        "LIMIT" => (Bf::Limit, 3, 3),
        "SEL" => (Bf::Sel, 3, 3),
        "TRUNC" => (Bf::Trunc, 1, 1),
        "ROUND" => (Bf::Round, 1, 1),
        "LEN" => (Bf::Len, 1, 1),
        "CONCAT" => (Bf::Concat, 2, 16),
        "ADD" => (Bf::Add, 2, 16),
        "SUB" => (Bf::Sub, 2, 2),
        "MUL" => (Bf::Mul, 2, 16),
        "DIV" => (Bf::Div, 2, 2),
        "MOD" => (Bf::Mod, 2, 2),
        "EXPT" => (Bf::Expt, 2, 2),
        "MOVE" => (Bf::Move, 1, 1),
        "MUX" => (Bf::Mux, 2, 17),
        "SHL" => (Bf::Shl, 2, 2),
        "SHR" => (Bf::Shr, 2, 2),
        "ROL" => (Bf::Rol, 2, 2),
        "ROR" => (Bf::Ror, 2, 2),
        "NORM_X" => (Bf::NormX, 3, 3),
        "SCALE_X" => (Bf::ScaleX, 3, 3),
        _ => {
            if let Some((_, to)) = n.split_once("_TO_") {
                return scal_by_name(to).map(|s| (Bf::Conv(s), 1, 1));
            }
            if let Some(to) = n.strip_prefix("TO_") {
                return scal_by_name(to).map(|s| (Bf::Conv(s), 1, 1));
            }
            return None;
        }
    })
}

/// a resolved place: static (offset, global) or dynamic (address on the stack), with its type
enum Place {
    Static(usize, bool, Ty),
    Dyn(Ty),
}

impl<'a> Cx<'a> {
    fn err(&mut self, line: usize, m: &str) {
        self.errs.push(format!("line {line}: {m}"));
    }
    fn lookup(&self, n: &str) -> Option<(usize, bool, Ty)> {
        let u = &self.units[self.unit];
        if let Some(f) = u.fields.iter().find(|f| f.name == n) {
            if f.sect == Sect::Global && u.kind == PouKind::Program {
                return Some((u.base + f.off, true, f.ty.clone()));
            }
            return Some((f.off, false, f.ty.clone()));
        }
        if u.kind == PouKind::Function && n == u.name {
            return Some((0, false, Ty::S(u.ret.unwrap_or(Scal::Int))));
        }
        self.globals.get(n).map(|(a, t)| (*a, true, t.clone()))
    }
    /// resolve a path; emits address code for dynamic parts
    fn place(&mut self, segs: &[Seg], line: usize) -> Option<Place> {
        let Seg::Name(first) = &segs[0] else { return None };
        let Some((off, g, ty)) = self.lookup(first) else {
            self.err(line, &format!("unknown variable {first}"));
            return None;
        };
        let mut cur = Place::Static(off, g, ty);
        for s in &segs[1..] {
            let ty = match &cur {
                Place::Static(_, _, t) | Place::Dyn(t) => t.clone(),
            };
            match s {
                Seg::Name(m) => {
                    let (fo, ft) = match &ty {
                        Ty::Fb(i) => match self.units[*i].fields.iter().find(|f| &f.name == m) {
                            Some(f) => (f.off, f.ty.clone()),
                            None => {
                                self.err(line, &format!("{} has no member {m}", self.units[*i].name));
                                return None;
                            }
                        },
                        Ty::Std(k) => match k.fields().iter().position(|f| f.0 == m) {
                            Some(j) => (j, Ty::S(k.fields()[j].1)),
                            None => {
                                self.err(line, &format!("{k:?} has no member {m}"));
                                return None;
                            }
                        },
                        _ => {
                            self.err(line, &format!("'.{m}': not a function block instance"));
                            return None;
                        }
                    };
                    cur = match cur {
                        Place::Static(o, g, _) => Place::Static(o + fo, g, ft),
                        Place::Dyn(_) => {
                            self.ops.push(Op::AddrOff(fo));
                            Place::Dyn(ft)
                        }
                    };
                }
                Seg::Index(e) => {
                    let Ty::Arr(lo, hi, el) = &ty else {
                        self.err(line, "indexing something that is not an ARRAY");
                        return None;
                    };
                    let es = sizeof(self.units, el);
                    if let Place::Static(o, g, _) = cur {
                        self.ops.push(Op::PushAddr(o, g));
                    }
                    self.expr(e);
                    self.ops.push(Op::AddrIdx(*lo, *hi, es, line));
                    cur = Place::Dyn((**el).clone());
                }
            }
        }
        Some(cur)
    }
    fn load_path(&mut self, segs: &[Seg], line: usize) {
        match self.place(segs, line) {
            Some(Place::Static(o, g, Ty::S(_))) => self.ops.push(Op::Load(o, g)),
            Some(Place::Dyn(Ty::S(_))) => self.ops.push(Op::LoadA),
            Some(_) => {
                self.err(line, "this is not a simple value (an array or a function block instance)");
                self.ops.push(Op::Const(V::B(false)))
            }
            None => self.ops.push(Op::Const(V::B(false))),
        }
    }
    fn store_path(&mut self, segs: &[Seg], line: usize, value: &Expr) {
        // value first, then (for dynamic places) the address
        self.expr(value);
        let mark = self.ops.len();
        match self.place(segs, line) {
            Some(Place::Static(o, g, Ty::S(s))) => self.ops.push(Op::Store(o, g, s)),
            Some(Place::Dyn(Ty::S(s))) => self.ops.push(Op::StoreA(s)),
            Some(_) => {
                self.ops.truncate(mark);
                self.err(line, "cannot assign to an array or a function block instance as a whole");
                self.ops.push(Op::Pop)
            }
            None => self.ops.push(Op::Pop),
        }
    }
    fn expr(&mut self, e: &Expr) {
        match e {
            Expr::Lit(t, _) => self.ops.push(Op::Const(lit(t))),
            Expr::Path(segs, l) => self.load_path(segs, *l),
            Expr::Un(op, x, _) => {
                self.expr(x);
                self.ops.push(if *op == "-" { Op::Neg } else { Op::Not });
            }
            Expr::Bin(op, a, b, l) => {
                self.expr(a);
                self.expr(b);
                let o: &'static str = match op.as_str() {
                    "AND" => "AND",
                    "OR" => "OR",
                    "XOR" => "XOR",
                    "=" => "=",
                    "<>" => "<>",
                    "<" => "<",
                    ">" => ">",
                    "<=" => "<=",
                    ">=" => ">=",
                    "+" => "+",
                    "-" => "-",
                    "*" => "*",
                    "/" => "/",
                    "MOD" => "MOD",
                    _ => "**",
                };
                self.ops.push(Op::Bin(o, *l));
            }
            Expr::Call(n, args, l) => self.call_expr(n, args, *l),
            Expr::List(_, l) => {
                self.err(*l, "a list [..] is only allowed as an initial value");
                self.ops.push(Op::Const(V::B(false)));
            }
        }
    }
    fn call_expr(&mut self, n: &str, args: &[Arg], line: usize) {
        if let Some((f, mn, mx)) = bf_by_name(n) {
            // 0.8: named arguments for the functions whose IEC / Siemens forms use them (NORM_X(MIN := …, VALUE := …, MAX := …),
            // SHL(IN := …, N := …), LIMIT(MN, IN, MX), SEL(G, IN0, IN1)); they are put in the function's order
            let order: &[&str] = match f {
                Bf::NormX | Bf::ScaleX => &["MIN", "VALUE", "MAX"],
                Bf::Shl | Bf::Shr | Bf::Rol | Bf::Ror => &["IN", "N"],
                Bf::Limit => &["MN", "IN", "MX"],
                Bf::Sel => &["G", "IN0", "IN1"],
                _ => &[],
            };
            if args.len() < mn || args.len() > mx || args.iter().any(|a| a.name.is_some() && order.is_empty()) {
                self.err(line, &format!("{n} takes {mn}{} arguments", if mx > mn { format!(" to {mx}") } else { String::new() }));
            }
            let mut list: Vec<&Arg> = args.iter().collect();
            if !order.is_empty() && args.iter().all(|a| a.name.is_some()) && args.len() == order.len() {
                let pos = |a: &Arg| order.iter().position(|o| a.name.as_deref().map(|x| x.eq_ignore_ascii_case(o)).unwrap_or(false));
                if args.iter().all(|a| pos(a).is_some()) {
                    list.sort_by_key(|a| pos(a).unwrap());
                } else {
                    self.err(line, &format!("{n}: the inputs are {}", order.join(", ")));
                }
            }
            for a in list {
                self.expr(&a.e);
            }
            self.ops.push(Op::Builtin(f, args.len(), line));
            return;
        }
        let fu = self.units.iter().position(|u| u.name == n && u.kind == PouKind::Function);
        let Some(fu) = fu else {
            self.err(line, &format!("unknown function {n} (to call a function block instance, write it as a statement)"));
            self.ops.push(Op::Const(V::B(false)));
            return;
        };
        let ins: Vec<Field> = self.units[fu].fields.iter().filter(|f| f.sect == Sect::Input || f.sect == Sect::InOut).cloned().collect();
        let base = self.units[fu].base;
        for (k, a) in args.iter().enumerate() {
            let f = match &a.name {
                Some(nm) => ins.iter().find(|f| &f.name == nm).cloned(),
                None => ins.get(k).cloned(),
            };
            match f {
                Some(Field { off, ty: Ty::S(s), .. }) => {
                    self.expr(&a.e);
                    self.ops.push(Op::Store(base + off, true, s));
                }
                _ => self.err(line, &format!("{n}: argument {} does not match an input", k + 1)),
            }
        }
        self.ops.push(Op::CallFn(fu));
        self.ops.push(Op::Load(base, true));
    }
    fn call_stmt(&mut self, path: &Expr, args: &[Arg], line: usize) {
        let Expr::Path(segs, _) = path else { return };
        let name = match &segs[0] {
            Seg::Name(n) => n.clone(),
            _ => String::new(),
        };
        // a FUNCTION used as a statement
        if segs.len() == 1 && self.lookup(&name).is_none() {
            let p = name.split('.').map(|s| Seg::Name(s.to_string())).collect::<Vec<_>>();
            if p.len() == 1 {
                self.call_expr(&name, args, line);
                self.ops.push(Op::Pop);
                return;
            }
            return self.call_stmt(&Expr::Path(p, line), args, line);
        }
        let mark = self.ops.len();
        let pl = self.place(segs, line);
        let (ty, stat) = match &pl {
            Some(Place::Static(o, g, t)) => (t.clone(), Some((*o, *g))),
            Some(Place::Dyn(t)) => (t.clone(), None),
            None => return,
        };
        // dynamic instance: keep its address in the code we just emitted, replay it for each field access
        let addr_code: Vec<Op> = self.ops.drain(mark..).collect();
        let fields: Vec<(String, usize, Scal, bool)> = match &ty {
            Ty::Fb(i) => self.units[*i].fields.iter().filter_map(|f| if let Ty::S(s) = f.ty { Some((f.name.clone(), f.off, s, f.sect == Sect::Input || f.sect == Sect::InOut)) } else { None }).collect(),
            Ty::Std(k) => k.fields().iter().enumerate().map(|(j, f)| (f.0.to_string(), j, f.1, f.2)).collect(),
            _ => {
                self.err(line, &format!("{name} is not a function block instance"));
                return;
            }
        };
        let inputs: Vec<&(String, usize, Scal, bool)> = fields.iter().filter(|f| f.3).collect();
        let mut outs = vec![];
        for (k, a) in args.iter().enumerate() {
            if a.out {
                outs.push(a);
                continue;
            }
            let f = match &a.name {
                Some(nm) => fields.iter().find(|f| &f.0 == nm && f.3),
                None => inputs.get(k).copied(),
            };
            let Some((_, fo, s, _)) = f else {
                self.err(line, &format!("{name}: no input {}", a.name.clone().unwrap_or_else(|| format!("#{}", k + 1))));
                continue;
            };
            self.expr(&a.e);
            match stat {
                Some((o, g)) => self.ops.push(Op::Store(o + fo, g, *s)),
                None => {
                    self.ops.extend(addr_code.iter().cloned());
                    self.ops.push(Op::AddrOff(*fo));
                    self.ops.push(Op::StoreA(*s));
                }
            }
        }
        match (&ty, stat) {
            (Ty::Fb(i), Some((o, g))) => self.ops.push(Op::CallFb(*i, o, g)),
            (Ty::Std(k), Some((o, g))) => self.ops.push(Op::CallStd(*k, o, g)),
            (Ty::Fb(i), None) => {
                self.ops.extend(addr_code.iter().cloned());
                self.ops.push(Op::CallFbA(*i));
            }
            (Ty::Std(k), None) => {
                self.ops.extend(addr_code.iter().cloned());
                self.ops.push(Op::CallStdA(*k));
            }
            _ => {}
        }
        for a in outs {
            let nm = a.name.clone().unwrap_or_default();
            let Some((_, fo, _, _)) = fields.iter().find(|f| f.0 == nm && !f.3) else {
                self.err(line, &format!("{name}: no output {nm}"));
                continue;
            };
            match stat {
                Some((o, g)) => self.ops.push(Op::Load(o + fo, g)),
                None => {
                    self.ops.extend(addr_code.iter().cloned());
                    self.ops.push(Op::AddrOff(*fo));
                    self.ops.push(Op::LoadA);
                }
            }
            let Expr::Path(ts, tl) = &a.e else {
                self.err(line, "an output (=>) needs a variable");
                self.ops.push(Op::Pop);
                continue;
            };
            let m2 = self.ops.len();
            match self.place(ts, *tl) {
                Some(Place::Static(o, g, Ty::S(s))) => self.ops.push(Op::Store(o, g, s)),
                Some(Place::Dyn(Ty::S(s))) => self.ops.push(Op::StoreA(s)),
                _ => {
                    self.ops.truncate(m2);
                    self.ops.push(Op::Pop);
                }
            }
        }
    }
    fn stmts(&mut self, ss: &[Stmt]) {
        for s in ss {
            self.stmt(s);
        }
    }
    fn stmt(&mut self, s: &Stmt) {
        let line = match s {
            Stmt::Assign(_, _, l) | Stmt::Call(_, _, l) | Stmt::If(_, _, l) | Stmt::Case(_, _, _, l) | Stmt::For(_, _, _, _, _, l) | Stmt::While(_, _, l) | Stmt::Repeat(_, _, l) | Stmt::Exit(l) | Stmt::Return(l) => *l,
        };
        self.marks.push((self.ops.len(), line));
        match s {
            Stmt::Assign(lhs, e, l) => match lhs {
                Expr::Path(segs, _) => self.store_path(segs, *l, e),
                _ => self.err(*l, "the left side of := must be a variable"),
            },
            Stmt::Call(p, args, l) => self.call_stmt(p, args, *l),
            Stmt::If(arms, els, _) => {
                let mut ends = vec![];
                for (c, b) in arms {
                    self.expr(c);
                    let jz = self.ops.len();
                    self.ops.push(Op::Jz(0));
                    self.stmts(b);
                    ends.push(self.ops.len());
                    self.ops.push(Op::Jmp(0));
                    let here = self.ops.len();
                    self.ops[jz] = Op::Jz(here);
                }
                self.stmts(els);
                let end = self.ops.len();
                for j in ends {
                    self.ops[j] = Op::Jmp(end);
                }
            }
            Stmt::Case(sel, arms, els, _) => {
                self.expr(sel);
                let mut ends = vec![];
                for (labels, body) in arms {
                    for (k, (lo, hi)) in labels.iter().enumerate() {
                        self.ops.push(Op::Dup);
                        self.ops.push(Op::InRange(*lo, *hi));
                        if k > 0 {
                            self.ops.push(Op::Bin("OR", 0));
                        }
                    }
                    let jz = self.ops.len();
                    self.ops.push(Op::Jz(0));
                    self.ops.push(Op::Pop);
                    self.stmts(body);
                    ends.push(self.ops.len());
                    self.ops.push(Op::Jmp(0));
                    let here = self.ops.len();
                    self.ops[jz] = Op::Jz(here);
                }
                self.ops.push(Op::Pop);
                self.stmts(els);
                let end = self.ops.len();
                for j in ends {
                    self.ops[j] = Op::Jmp(end);
                }
            }
            Stmt::For(v, a, b, by, body, l) => {
                let seg = [Seg::Name(v.clone())];
                self.store_path(&seg, *l, a);
                let top = self.ops.len();
                // continue while (step >= 0 and v <= b) or (step < 0 and v >= b)
                let step = by.clone().unwrap_or(Expr::Lit(Tok::Int(1), *l));
                let vv = Expr::Path(seg.to_vec(), *l);
                let cond = Expr::Bin(
                    "OR".into(),
                    Box::new(Expr::Bin("AND".into(), Box::new(Expr::Bin(">=".into(), Box::new(step.clone()), Box::new(Expr::Lit(Tok::Int(0), *l)), *l)), Box::new(Expr::Bin("<=".into(), Box::new(vv.clone()), Box::new(b.clone()), *l)), *l)),
                    Box::new(Expr::Bin("AND".into(), Box::new(Expr::Bin("<".into(), Box::new(step.clone()), Box::new(Expr::Lit(Tok::Int(0), *l)), *l)), Box::new(Expr::Bin(">=".into(), Box::new(vv.clone()), Box::new(b.clone()), *l)), *l)),
                    *l,
                );
                self.expr(&cond);
                let jz = self.ops.len();
                self.ops.push(Op::Jz(0));
                self.loops.push(vec![]);
                self.stmts(body);
                let inc = Expr::Bin("+".into(), Box::new(vv), Box::new(step), *l);
                self.store_path(&seg, *l, &inc);
                self.ops.push(Op::Jmp(top));
                let end = self.ops.len();
                self.ops[jz] = Op::Jz(end);
                for j in self.loops.pop().unwrap() {
                    self.ops[j] = Op::Jmp(end);
                }
            }
            Stmt::While(c, body, _) => {
                let top = self.ops.len();
                self.expr(c);
                let jz = self.ops.len();
                self.ops.push(Op::Jz(0));
                self.loops.push(vec![]);
                self.stmts(body);
                self.ops.push(Op::Jmp(top));
                let end = self.ops.len();
                self.ops[jz] = Op::Jz(end);
                for j in self.loops.pop().unwrap() {
                    self.ops[j] = Op::Jmp(end);
                }
            }
            Stmt::Repeat(body, c, _) => {
                let top = self.ops.len();
                self.loops.push(vec![]);
                self.stmts(body);
                self.expr(c);
                self.ops.push(Op::Jz(top));
                let end = self.ops.len();
                for j in self.loops.pop().unwrap() {
                    self.ops[j] = Op::Jmp(end);
                }
            }
            Stmt::Exit(l) => {
                if self.loops.is_empty() {
                    self.err(*l, "EXIT outside a loop");
                } else {
                    let j = self.ops.len();
                    self.ops.push(Op::Jmp(0));
                    self.loops.last_mut().unwrap().push(j);
                }
            }
            Stmt::Return(_) => self.ops.push(Op::Ret),
        }
    }
}
