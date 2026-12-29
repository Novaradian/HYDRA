# PLC: Structured Text programs

HYDRA v0.8.0 could keep a Structured Text (ST) program only as text: opening it in the Logic Coder turned it into an
empty Blocks program. Now an ST program is a real program. It is compiled to bytecode and runs on a small virtual
machine (VM) written in Rust inside hydra-core, through the same PLC runtime as Blocks programs.

## Writing a program

In the Logic Coder, **New Structured Text program** opens a program with a short template. The editor shows line
numbers; the Rule check lists every error with its line, for example `line 3: unknown variable NOPE`.

```iecst
PROGRAM Main
VAR
  t1 : TON;
END_VAR
t1(IN := _1S1, PT := T#500ms);   (* start button held for 500 ms ... *)
_1Y1 := t1.Q;                    (* ... switches solenoid 1Y1 *)
END_PROGRAM
```

### Circuit names

The circuit's tags can be used without declaring them. The left panel lists them with their ST names:

| Circuit | ST name | Type |
|---|---|---|
| input or output tag `1S1`, `1Y1` | `_1S1`, `_1Y1` (a leading digit gets `_`) | BOOL |
| analog input / output (`1A1 pos`, `1Z5 p`) | `_1A1_POS`, `_1Z5_P` (other characters become `_`) | REAL |
| cylinder end positions | `_1A1_PLUS`, `_1A1_MINUS` | BOOL |

A variable declared `AT %I0.0` (or `%IX0.0`) or `AT %Q0.0` is connected to the PLC address of the same name.
A local variable with the same name as a circuit tag hides the tag; the Rule check warns about it.

## What the language covers

- `PROGRAM`, `FUNCTION_BLOCK`, `FUNCTION`, `VAR`, `VAR_INPUT`, `VAR_OUTPUT`, `VAR_IN_OUT`, `VAR_GLOBAL`, `CONSTANT`, `AT`
- types `BOOL`, `INT`/`DINT`/`SINT`/`LINT`/`UINT`/… (all integer types are 64-bit inside the VM: no wrap-around at 16 or 32 bits), `REAL`/`LREAL`, `TIME` (`T#1s200ms`), `STRING`, arrays `ARRAY[1..10] OF INT`, function block instances and arrays of them
- `IF / ELSIF / ELSE`, `CASE` (lists and ranges), `FOR … BY`, `WHILE`, `REPEAT … UNTIL`, `EXIT`, `RETURN`
- standard blocks `TON TOF TP CTU CTD CTUD R_TRIG F_TRIG SR RS`, and `PT1 RAMP PID`
- functions `ABS SQRT LN LOG EXP SIN COS TAN ASIN ACOS ATAN MIN MAX LIMIT SEL TRUNC ROUND LEN CONCAT`, conversions `INT_TO_REAL`, `TO_INT` and the like

## How it runs

- Every scan (1 to 100 ms, set in the toolbar) the runtime reads the circuit's inputs, runs every PROGRAM once and
  writes the outputs, exactly as for a Blocks program. Run, Pause, Scan, Stop, Reset, E-STOP, the I/O table, trend,
  event log and operator panel all work the same way.
- Timers use the exact scan time: a `T#500ms` on-delay started at 0.21 s switches at the scan at 0.71 s.
- With the new engine (hydra-core), the simulation stops exactly at each scan time, so an output that switches at
  0.71 s acts on the valve at 0.71 s. The classic engine runs scans at the end of its own time steps, which can be up
  to one step later (golden circuit #27 shows the difference).
- A program that runs 2,000,000 instructions in one scan (an endless loop), divides by zero or indexes outside an
  array stops with a fault that names the program, the time and the cause. Reset clears it.

## Breakpoints

- Click a line number in the Structured Text editor to set a breakpoint (●); click again to remove it. A breakpoint
  can sit on any line where a statement starts, also inside a FUNCTION_BLOCK; on other lines it never stops.
- When a scan reaches the line, the program stops before that statement, in the middle of the scan. The machine
  pauses with it, the editor marks the line with ▶ and a message names the line. Statements above it have run in
  this scan; the line itself and everything after it have not, and the outputs still hold the last scan's values.
- Resume carries on from that statement. If the line is reached again in the same scan (inside a loop), it
  stops again. The scan's outputs are written at the scan's own time, so a run with breakpoints ends exactly where the
  same run without them does. Timers count scan time, not how long you were paused.
- The endless-loop guard still counts every instruction of the scan, before and after the pause.

## Checked

- 9 VM tests (timers, counters, control flow, arrays, user blocks and functions, globals and addresses, PID/PT1/RAMP,
  error messages with line numbers, host I/O names).
- Golden circuit #27: an ST on-delay timer drives a valve; hydra-core switches at exactly 0.740 s.
- App check (Node): an ST timer program drives a real solenoid on both engines with the same PLC event log; the
  `s_sequence` sample's program runs its A+ B+ A− B− cycle on both engines.

- Breakpoints: 5 VM tests (stop mid-scan and finish with the same result, stop inside a block, scan time kept,
  dropping a paused scan, the loop guard across a pause); 12 checks with golden circuit #27 running on hydra-core
  (a stop on every scan, each at the scan time with the solver waiting there, same output log, valve switching time
  and cylinder position as without breakpoints); 14 checks through the app's PLC runtime on both engines (same
  event log and end position as without breakpoints). The click-to-set line numbers are not tried in a browser yet.

## Blocks program as Structured Text

- In a Blocks program, the export menu has **Structured Text copy**. It makes a new program next to it, named
  "<name> (ST)", with the same logic written as Structured Text, and opens it. The Blocks program is not changed and
  stays the one that runs. You can read the ST copy, edit it, or swap which of the two runs yourself.
- If the program uses a block that has no ST version yet, nothing is made and a message lists those blocks.
- How the copy is built: each ON START / MAIN / TASK stack becomes a small step machine (`CASE` on a step number),
  so WAIT, DELAY and loops that wait carry on at the next scan exactly as in Blocks. ACTIVATE outputs, analog outputs
  that are only written once the program sets them, ALL OUTPUTS OFF under E-STOP, a restart after RESET, and the
  division-by-zero fault all behave as in Blocks. Names starting with `__` are the copy's own helper variables.
- Blocks it covers: IF/ELSE, REPEAT, WHILE/UNTIL, WAIT, DELAY, SET/ACTIVATE output, analog output, set/change
  variable, LATCH, TON/TOF/TP, CTU/CTD/CTUD and RESET COUNTER, comments; and in expressions: logic, compare,
  BETWEEN, maths (with ROOT, ROUND, MOD, MIN/MAX, SCALE, LIMIT), inputs, output state, cylinder end positions, analog
  inputs, TRUE FOR, EDGE, CLOCK, TIME WINDOW, HYSTERESIS, DEADBAND, SELECT, RAMP, FILTER, BLINK.
- Every other block is not covered yet: the copy is refused and the blocks are named. That includes SEQUENCE and
  its step blocks, PARALLEL, PID, alarms, SHOW MESSAGE, operating modes, shift registers, arrays, tables and records,
  function blocks and functions, two-hand and watchdog blocks, the real-time clock, and ON E-STOP / ON RESET /
  ON FAULT stacks with other blocks in them. The m01 press sample (golden circuit #30) uses several of these, so it can't be copied yet.
- Not reproduced in the copy: the warning when two stacks write the same output in one scan, and the per-loop
  limit of Blocks loops (the ST program uses the 2,000,000-instruction guard instead).

Checked (Node, both engines): six test programs on the m01 press signals run once as Blocks and once as their ST
copy with the same input changes, and give the same output changes at the same times, the same analog outputs every
scan, the same variables at the end (one filter value differs in the 17th digit) and the same fault time; a
cylinder cycle linked to the `s_basic_cyl` circuit gives the same 9 events from Blocks and from ST, on classic and on
hydra-core; the m01 press program is refused with its missing blocks named and is left unchanged. 36 checks, 0
failed. When one timer threshold in the translator was changed on purpose, the test caught it. The menu item itself
is not tried in a browser yet.
