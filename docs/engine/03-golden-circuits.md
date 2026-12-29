# Golden circuits

**Since 0.8 (classic solver removed):** `tests/engine/golden_run.ts` runs every golden circuit on hydra-core, applies its hand
check, and compares every probe curve with the curves recorded in `golden/core_expected.json` (hydra-core's own results,
recorded on 2026-12-28 before the classic solver was removed). Each row is *identical*, *within tolerance* (same tolerances as
below), *changed* (fails) or *fails* its hand check. `RECORD=1` records a new reference, only after a change was checked on
purpose. The comparison with v0.8.0 below is the history that led to the switch.

30 small circuits check hydra-core against physics and against v0.8.0.

- **1 to 27** are fluid circuits (27 drives a solenoid from a PLC timer) and run on both engines in one test.
- **28 and 29** are electric (relay latch, fuse) and run as tests of the electric engine (`cargo test -p hydra-elec`), since v0.8.0 had no electric simulation to compare with.
- **30** is the press sample (m01) with its PLC program, run through homing and one AUTO cycle on both engines in its own test (`tests/engine/golden30_m01.ts`). The program runs in v0.8.0's own PLC runtime. It can't be run as Structured Text yet: the Blocks to Structured Text copy (see `04-plc-structured-text.md`) does not cover SEQUENCE, PID, alarms, messages and the filled E-STOP, RESET and FAULT stacks that this program uses.

Each fluid circuit has a **hand check** (a law worked out by hand: pump flow over piston area, the gas law, ISO 6358 flow, a heat balance …) and is run on both engines. Each row of the report is one of:

- **within tolerance:** curves agree (pressure 0.5 bar or 2 % of range, position 1 mm or 2 %, speed 5 mm/s or 3 %, temperature 0.1 K or 2 %).
- **explained:** curves differ for a known reason: events now land at their exact time (shift up to 20 ms), v0.8.0 smooths a fast transient with its 1 ms step, or v0.8.0 fails the hand check and hydra-core passes.
- **accepted by you:** a row you accepted in `golden/accepted.json`, and nothing in it has grown more than 10 % since.
- **needs your decision:** anything else.

## Your decisions: golden/accepted.json

Add a row to accept it, or to record that you reject it:

```json
{ "rows": [
  { "id": 8, "decision": "accept", "date": "2026-12-12", "note": "the swing is real on our press", "maxDiff": { "x": 0.84, "pA": 7.62, "pB": 1.91, "pP": 7.66 } },
  { "id": 21, "decision": "reject", "note": "fix the air chamber law first" }
] }
```

`maxDiff` holds the largest difference per probe (bar, mm or °C, as the report page shows them) at the time you accepted. List every probe of the row: a probe left out counts as grown. If a later change makes any of them more than 10 % larger, the row goes back to "needs your decision" and the report says what grew. A rejected row stays "needs your decision" with your note shown.

hydra-core does not become the default engine while any row needs a decision; the golden run fails if someone changes the default anyway. #30 has its own test, so its decision is a row `{ "id": "30", "decision": "accept", "coreCycle_s": 22.92 }` in the same file: it is accepted only while hydra-core still gives that cycle time to within one PLC scan (10 ms).

## Results today (classic stays the default)

27 fluid rows: 11 within tolerance, 13 explained, 3 need your decision. hydra-core passes its hand check on 26 of 27 (all but #21, a law it shares with v0.8.0). Electric #28 and #29 pass. #30 runs on both engines and needs your decision (below).

| # | Circuit | Result | Why |
|---|---|---|---|
| 1 | Pump into relief valve, dead-headed | within tolerance |  |
| 2 | Pump, 4/3 valve, cylinder: extend | explained | differences only inside fast transients (v0.8.0 damps them with its 1 ms step) |
| 3 | Pump, 4/3 valve, cylinder: retract | explained | differences only inside fast transients (v0.8.0 damps them with its 1 ms step) |
| 4 | Meter-out flow control (s_meter_out) | explained | differences only inside fast transients (v0.8.0 damps them with its 1 ms step) |
| 5 | Regenerative circuit (s_regen) | within tolerance |  |
| 6 | Pressure reducing valve | within tolerance |  |
| 7 | Sequence valve, two cylinders | explained | same curves, shifted up to 20 ms (events now land on their exact time) |
| 8 | Counterbalance valve with hanging load | needs your decision | pressure at the cylinder's A port (cap side) differs up to 7.6 bar (tolerance 0.5): while lowering it dips to 5.3 bar on hydra-core and stays near 11.5 bar on v0.8.0. Position and speed agree and both pass the hand check; a 100× tighter tolerance gives the same, so it is the model, not solver noise |
| 9 | Pilot-operated check holding a load | needs your decision | pressure at the cylinder's A port differs up to 8.8 bar (tolerance 1.1) when the lift starts. Position agrees and both engines hold the load with no drift |
| 10 | Accumulator charge | explained | v0.8.0 fails the hand check, hydra-core passes |
| 11 | Hydraulic motor | within tolerance |  |
| 12 | Pressure-compensated pump | within tolerance |  |
| 13 | Double pump with unloading valve | explained | same curves, shifted up to 20 ms (events now land on their exact time) |
| 14 | Intensifier | within tolerance |  |
| 15 | Cylinder hitting its end stop | explained | differences only inside fast transients (v0.8.0 damps them with its 1 ms step) |
| 16 | Cushioned cylinder | explained | differences only inside fast transients (v0.8.0 damps them with its 1 ms step) |
| 17 | Warm-up with heater (tank only) | within tolerance |  |
| 18 | Filter clogging with bypass | within tolerance |  |
| 19 | Basic cylinder sample (s_basic_cyl) | explained | differences only inside fast transients (v0.8.0 damps them with its 1 ms step) |
| 20 | Press sample (s_press) | explained | differences only inside fast transients (v0.8.0 damps them with its 1 ms step) |
| 21 | Pneumatic cylinder with one-way flow controls | needs your decision | both engines fail the hand check (about 195 against 170 mm/s): the chamber law from v0.8.0 divides by κ·R·T where physics says R·T |
| 22 | Sonic flow through a restriction (ISO 6358) | within tolerance |  |
| 23 | Receiver filling from a compressor | within tolerance |  |
| 24 | Pneumatic reciprocation (s_pneu_recip) | explained | same curves, shifted up to 20 ms (events now land on their exact time) |
| 25 | Pneumatic AND and OR valves | within tolerance |  |
| 26 | Sequence A+ B+ B− A− (s_sequence) | explained | same curves, shifted up to 20 ms (events now land on their exact time) |
| 27 | PLC on-delay timer driving a solenoid | explained | v0.8.0 fails the hand check, hydra-core passes |
| 28 | Relay start/stop latch (electric) | passes (electric test) | checked against the hand-worked latch sequence |
| 29 | 1 A fuse with a 12 Ω load switched in (electric) | passes (electric test) | fuse blows at the hand-worked time |
| 30 | Press sample m01 with its PLC program, homing and one AUTO cycle | needs your decision | both engines home and finish the cycle; cycle time 27.82 s on v0.8.0, 22.92 s on hydra-core (see below) |

## #30 in detail

Both engines home the press and run one AUTO cycle, and the PLC sets the same outputs in the same order at the same times through homing and the cycle start. From the first motion step (S2, at 2.76 s on v0.8.0 and 2.86 s on hydra-core) the times part:

- **Decompress (S8)** takes 6.58 s on v0.8.0 and 0.64 s on hydra-core. Worked by hand: about 10.5 L of oil on the cap side, 24 L/min leaving through 1V3 at the start, oil stiffness 1.4 GPa, so the pressure should start falling at about 540 bar/s. Over the first 0.12 s hydra-core falls at about 460 bar/s (the flow drops as the pressure does); v0.8.0 at 33 bar/s.
- **Why v0.8.0 is slow here:** its step solver stops after one correction when that correction is under 0.02 bar, even when the flows don't yet balance. In the 0.5 ms steps I measured at the start of decompress, 22.8 of the 24.3 L/min leaving the cap side was left unbalanced.
- **How much the answer depends on the solver:** with v0.8.0's solver made stricter (for this test only, then put back), its cycle time moves from 27.82 s to 32.14 s and its first motion step from 2.76 s to 7.47 s. hydra-core with a 100 times tighter tolerance moves from 22.92 s to 22.94 s.
- **What I couldn't check by hand:** the fast approach (S4) takes 8.42 s on v0.8.0 and 9.57 s on hydra-core, and pressing (S6) 5.63 s and 5.40 s. I can say v0.8.0's numbers move with its solver; I can't say hydra-core's are right for those steps. A warning lamp (0H2) blinks on both engines from 9 s at the same moments; I didn't trace which warning it is.

So v0.8.0 is not a fixed reference for this circuit. Accepting #30 means taking hydra-core's 22.92 s cycle as the new reference.

## Run them

`node tests/node/run.mjs app tests/engine/golden_run.ts out.json` from the HYDRA folder (#30: `node tests/node/run.mjs app tests/engine/golden30_m01.ts out.json`, about 17 s). Set `HTML=report.html` for the report page with plots (grey = v0.8.0, blue = hydra-core), `ONLY=8,9` for some rows, `ACCEPTED=file.json` to use another decisions file.
