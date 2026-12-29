# Engine backtests

Native Rust tests of hydra-core's physics engine (`hydra-physics`) and simulation engine (`hydra-sim`): part laws against
their textbook forms, simulations against closed-form transients, solver behaviour, the 0.8 engine features, and a
regression lock made of recorded runs. They run without the app (no browser, no Node) in about 7 s after the build.

```
cd hydra-core
cargo test --release -p hydra-physics        # part laws, every library part, recorded part curves
cargo test --release -p hydra-sim            # transients, solver, features, conservation, Jacobian, recorded runs
```

## The corpus

`golden/backtest/corpus_*.json` hold hydra-core circuit JSON (the shape `app/src/engine/export.ts` writes) and a scenario
for each case; the native tests replay the scenario. Exported by the app:

```
JSDOM_PATH=$PWD/app/node_modules/jsdom node tests/node/run.mjs app tests/backtest/export_corpus.ts /tmp/x.json
```

| File | Cases | Scenario |
|---|---|---|
| `corpus_golden.json` | the 27 golden circuits (`tests/engine/golden_cases.ts`) | each circuit's own steps (runs, valve commands, live values, waits for a cylinder, the PLC program of #27) |
| `corpus_samples.json` | the 6 hydraulic / pneumatic sample sheets | 1 s as drawn, 1 s every valve in box a, 1 s every valve in its last box |
| `corpus_library.json` | every fluid library part (541) on a test rig, at its default values; two-port parts (not pumps, not valves) also the other way round (688 in all) | 0.5 s as drawn, then 0.4 s in each valve box |

The test rig: oil parts get a pump (16 cm³, 1450 rpm) with a 160 bar relief on their first work port (P if they have one)
and a tank on every other port; air parts get a 6 bar source and a silencer on every other port; a pump or compressor
feeds a 100 bar relief (oil) or a receiver bled through a throttle (air). Cylinders start at mid-stroke.

Export the corpus again only when the library or the samples change (a new part, a changed default). Then re-record.

## Suites

### hydra-physics (`crates/hydra-physics/tests`)

| File | What it checks |
|---|---|
| `laws.rs` | Orifice q = K·√Δp above the laminar transition and K·Δp/√Δpt below it: odd, monotonic, continuous at Δpt; a rated restriction passes its rating at any pressure level and opening. ISO 6358: choked q = ρ0·C·p1 for p2/p1 ≤ 0.3 independent of p2, subsonic ellipse above, reversal, continuity at b and at the linear end; C from Qn gives Qn back at the 6 → 5 bar rating point (to 1e-4: the rating uses 7.013 bar absolute). |
| `parts_hydraulic.rs` | Pumps: Q = Vg·n·(1 − (1 − ηv)·p/200 bar/vf), stall band, live speed n (the prime-mover link) and displacement, pressure compensator band, double pump, case drain, heat = Q·Δp·(1/ηm − 1). Relief: G = Q_rated/max(0.2 bar, Δp_override), rated flow at setting + override, vented relief. Reducing, sequence, counterbalance. Check valve cracking and blocking, pilot-operated check. Compensated flow control holds Q_set for every Δp ≥ Δp_comp, both ways, any level; throttles with their viscosity exponent; one-way throttle; divider share. Cylinder force F = pA·Ac − pB·Ar − F_load and the area ratio, chamber flows ∓A·v and capacities (V_dead + A·x)/β, motion law and break-away. Hydraulic motor flow k·ω, torque, break-away, brake release. Gas accumulator: ∫C dp equals the gas-law oil volume (adiabatic and isothermal), spring accumulator, start charge. Hose rating, rotary union, filter clogging and bypass, heater / cooler heat, intensifier ratio, pressure-switch hysteresis and its event roots. |
| `parts_pneumatic.rs` | Air source, compressor cut-out / cut-in, receiver V/(κRT), cylinder mass flow ρ·A·v with ρ = p/(RT), regulator (supply and relief never both), shuttle / AND, quick exhaust, relief and silencer, ejector, timer delay and its timed event. |
| `parts_valves.rs` | Every library directional valve (292), every box, each port pressurised in turn: exactly the ports the box joins receive the rated restriction's flow (throttle share, check paths one way above 0.3 bar, P → T leakage), nothing created. Spool reaches a box exactly one response time after the command. Switching overlap (positive / negative / zero). |
| `parts_corpus.rs` | Every library part: each connected port reaches the model (or is signal-only by design); flows finite and conserving over random pressure grids at three viscosities; a jump detector (bisection down to 1e-7 Pa) finds no discontinuity except in the parts that switch by design (shuttle / AND ball, divider); **recorded part curves** (below). |

### hydra-sim (`crates/hydra-sim/tests`)

| File | What it checks |
|---|---|
| `analytic.rs` | Closed volume: ramp Q/C with C = (V + 2e-5 m³)/β for three β, then p(t) = p∞ − (p∞ − set)·e^(−t/τ), τ = C/G. Cylinder stroke time L·A/Q and speed Q/A, extend and retract. Motor speed (Q − leakage)·2π/Vg and torque Δp·Vg·ηm/2π. Accumulator discharge against an RK4 (2 µs) of the same part laws. Receiver filling at the choked rate ρ0·C·p1 and the time it stays choked. Oil temperature from the tank heat balance over 600 s. |
| `solver.rs` | Convergence to a 1e-8 reference down to the absolute tolerances; hmax and the frame size do not change the result; valve shift exactly one response time after the command; end stop met exactly at the stroke; pressure switch flips at its setting inside a long run call; PLC scans exactly every scan time, TON output written at its scan; restarts keep the state; no drift over 600 s. |
| `features.rs` | Pump with no prime mover (live n = 0) gives no flow and no pressure, delivers when driven; dead-headed pump stalls at pstall and warns; hydraulic motor stalls above its relief torque and turns below it; screw and winch loads (the app's equivalent torque) balance; flow arrow signs while extending and retracting; two circuits with no common node run as if each ran alone. |
| `conservation.rs` | Every sampled state of every corpus run: Σ part port flows at a node = its storage rate (`flows()`), C·dp/dt from the solver's right-hand side = storage rate, every part without a chamber or exhaust conserves mass, `layout()` matches `flows()`. |
| `jacobian.rs` | The solver's part-by-part Jacobian against forward differences of the whole right-hand side, column by column, at 9850 corpus states (rows in the cavitation band left out: the engine uses the gate's exact slope there). |
| `backtest_corpus.rs` | **Recorded runs** (below). |
| `flows.rs`, `empty_sheet.rs` | flows() / layout() on golden 2; an empty sheet runs. |

## The regression lock

| Recording | Read by | Holds | Tolerance |
|---|---|---|---|
| `expected_golden.json`, `expected_samples.json`, `expected_library.json` | `hydra-sim tests/backtest_corpus.rs` | for every corpus case: the whole state vector (node pressures, cylinder x / v, motor ω / angle) at every sample, the number of switching events, the error text if the run stopped | per variable the solver's absolute tolerance (0.01 bar oil, 0.001 bar air, 0.01 mm …) or 1e-4 of the variable's range, whichever is larger; same sample times; same event count |
| `expected_part_curves.json` | `hydra-physics tests/parts_corpus.rs` | for every library part: each node swept over 41 points (others at 0 and at 50 bar oil / 3 bar air), every port flow and capacity | 1e-6 of the curve's largest value |

Values are kept to 7 significant digits. Parts that share a model give the same run or curve; each distinct one is
stored once and every case names it by index.

The recordings were made from the committed engine (HEAD fa007ff); the working tree with the technical-parameter work
of Dec 28 reproduces them, so parts at their default values behave as before.

**Re-record** only after a deliberate change of the physics, never to make a failure go away, and say in the commit what
changed:

```
RECORD=1 cargo test --release -p hydra-sim --test backtest_corpus
RECORD=1 cargo test --release -p hydra-physics --test parts_corpus part_curves
```

## Engine bugs these tests found (fixed Dec 28, 0.8)

The tests that showed them were marked `#[ignore]`; they run with the rest now. The recorded runs of the parts concerned
were re-recorded (and only those: golden 14 in `expected_golden.json`; the library rigs h_ce_seat_2b, h_cyl_single,
h_filter_suction, h_intensifier, h_source, h_tele_single, p_bellows, p_cyl_spring_ext in `expected_library.json`; the part
curves of e_V11_5_4_04, h_ce_seat_2b, h_filter_suction, h_intensifier, h_source in `expected_part_curves.json`).

| Test | Bug, and the fix |
|---|---|
| `hydra-physics parts_hydraulic.rs single_acting_spring_return`, `hydra-sim analytic.rs single_acting_cylinder_returns_on_its_spring` | The return spring of a single-acting cylinder pushed the rod out (sign of `sf` in `parts/actuators.rs`, inherited from v0.8.0); the spring-extend cylinder's spring pulled it in. Now `sf = spring·(F0 + ks·x)` (return, spring = −1) and `spring·(F0 + ks·(L − x))` (extend, +1). |
| `hydra-physics parts_hydraulic.rs intensifier_conserves_oil`, `hydra-sim conservation.rs intensifier_conserves_oil` | The intensifier returned ratio·q at R instead of (ratio − 1)·q: it created the delivered flow q. Now R returns (ratio − 1)·q. |
| `hydra-physics parts_corpus.rs known_port_gaps_are_fixed` | Five library parts read port keys they do not have. Now: e_V11_5_4_04 is a non-return block (A → A1, B → B1 free); h_source reads P (oil: a pressure source at its setting through its rated orifice); h_ce_seat_2b joins B1 to the B chamber; h_cyl_clamp reads X in its event function (clamped while X ≥ its clamping pressure, like h_cyl_lock); h_filter_suction is a one-port strainer that feeds S from the tank. |

Also found: the Solver dialog's tolerance scales only the relative tolerance; the absolute tolerances are fixed, so results
stop converging at about 0.01 mm / 0.1 bar however tight the setting (`solver.rs`). `01-engine-and-settings.md` says the
tolerance is relative and absolute.
