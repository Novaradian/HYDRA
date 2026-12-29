# Part models in hydra-core

Every part on a fluid sheet becomes one model in hydra-core. This page lists each kind of model, the values it reads from the part's parameters, the default it uses when a part gives none, and the law it follows. The laws and defaults are the same as the classic v0.8.0 solver, except where a section says **smoothed in hydra-core**.

Units: pressures are gauge, in bar; flows in L/min (hydraulic) or normal L/min (pneumatic); lengths in mm or m as the parameter dialog shows them.

## Laws shared by all parts

| Law | What it says |
|---|---|
| Hydraulic orifice | Flow q = K·√Δp, with K set from a rated point (rated flow at rated Δp). Below a small transition pressure the flow is linear in Δp (laminar), so the flow is smooth through zero. The transition is 0.15 bar × vf², where vf is the viscosity factor below. |
| Viscosity factor | vf = e^(−0.0336·(T − 40 °C)), kept between 0.15 and 25. Cold oil slows leakage and laminar flow. |
| Pneumatic flow (ISO 6358) | Mass flow = ρ₀·C·p₁·φ(p₂/p₁), with critical ratio b = 0.3; choked (φ = 1) below b. C is set from the rated normal flow at 6 bar and 1 bar drop. |
| Chamber pressure | Each line node has a volume; oil pressure rises with the bulk modulus (Settings › Solver & fluid), air by the gas law (κ = 1.2). |
| Pilot thresholds | A pilot port counts as "on" above 5 bar (hydraulic) or 1.5 bar (pneumatic). |

## Supply and conditioning

| Part kind | Parameters (default) | Model |
|---|---|---|
| Tank, reservoir | `pt` pressure (0 bar), `vol` (60 L), `kth` heat loss (15 W/K), `temp` start (40 °C), `tamb` (25 °C) | Holds its lines at tank pressure; heat balance of the oil (pump losses in, losses to ambient out). |
| Fixed or variable pump | `vg` displacement (16 cm³/rev; double pump 25 + 8), `n` speed (1450 rpm), `disp` setting (100 %), `ev` volumetric (95 %), `em` mechanical (90 %), `pstall` (350 bar), `leak`, `dir` | q = vg·n/60·disp·(1 − (1 − ev)·p/200 bar / vf); the flow falls to zero over the last 3 % below `pstall`, with a warning when no relief protects the outlet. |
| Pressure-compensated pump | `pc` (180 bar), `pcb` band (6 bar) | Flow cut linearly from `pc − pcb` … `pc`. |
| Compressor | `q` (300 NL/min), `pmax` (8 bar), `band` (1 bar) | On/off between `pmax − band` and `pmax`, switched by an exact event. |
| Vacuum pump | `q`, `pvac` (−0.95 bar) | Sonic flow down to `pvac`. |
| Air source | `p` (6 bar), `q` | Fixed pressure behind a restriction. |
| Receiver | `vol` (50 L), `pmax` (11 bar) | Air volume; warning above `pmax`. |
| Accumulator | `vol` (4 L), `pre` precharge (90 bar), `poly` (adiabatic 1.4, or isothermal), `pfull` (130 bar, spring/weight types), `init` (Empty / Pre-charged only / Full) | Gas law p·Vⁿ = const above the precharge. **Smoothed in hydra-core:** the gas capacity is blended in over 0.5 bar around the precharge instead of switching on inside one time step. |
| Cooler, heater | `p` power (3000 / 2000 W), `tset` (45 / 35 °C), `q` | Removes or adds heat until the oil reaches `tset`. |
| Filter | `clog` (0 %), `dp` (3 bar hydraulic, 0.5 bar air) | Restriction that grows with clogging; the bypass opens at `dp`. |
| Dryer, lubricator, connection, silencer | `q` | Plain restrictions (silencer: vent to atmosphere). |
| Regulator (FRL) | `set` (6 bar), `q` (2500 NL/min), `band` (0.25 bar) | Opening falls linearly as outlet pressure reaches `set`; relieving to exhaust above it. |

## Valves

| Part kind | Parameters (default) | Model |
|---|---|---|
| Directional valve (all n/m) | `q` rated flow (40 L/min / 800 NL/min), `dp` (5 / 1 bar), `leak`, `resp` response time (30 / 15 ms), `overlap`, `start` position, `cam` | Each spool path is a restriction. A shift happens at an exact event `resp` after the command; the paths jump to the new position (your spec answer 2: valve shift jumps). |
| Relief | `set` (100 / 6 bar), `q` (120 L/min / 1500 NL/min), `dpr` override band (5 bar) | q = g·(p − set) above `set`, where g = rated flow / band. Cross relief: both directions. Vented relief: `ventp` (3 bar). |
| Reducing, 3-way reducing | `set`, `q`, `dpr` | Opening falls linearly as outlet pressure reaches `set` (3-way: relieves above it). **Smoothed in hydra-core:** the built-in reverse check opens over 0.5 bar instead of jumping fully open. |
| Sequence, unloading | `set`, `q`, `dpr` | Opens linearly above `set` (pilot from inlet or X). **Smoothed in hydra-core:** the built-in reverse check, as above. |
| Counterbalance, overcentre | `set`, `ratio` (3) | Opens when load pressure + ratio × pilot pressure passes `set`. |
| Check | `crack` (0.5 / 0.1 bar) | Opens linearly above the cracking pressure. |
| Pilot-operated check, double POC | `crack`, `ratio` (3) | Reverse flow opens when pilot × ratio beats the load side. **Smoothed in hydra-core:** the pilot opening is blended over a small band instead of switched inside a step (the classic model switched it; a hard switch with no event stalls a variable-step solver). |
| Cartridge (logic element) | `set` spring (2 bar), `area` ratio (1) | The poppet opens when the larger of A/B beats area × pilot + spring. **Smoothed in hydra-core:** it opens over 0.5 bar (oil) or 0.1 bar (air) instead of fully open or shut. |
| Throttle, one-way flow control | `q` (20 L/min / 100 NL/min), `dpr` (5 bar), `open` (50 %), `qfree` (60 L/min / 600 NL/min), `crack` | Restriction scaled by `open`; the bypass check passes free flow the other way. |
| Pressure-compensated flow control, divider, 3-way FCV | `dpc` (6 bar), `ratio`, `acc` | Holds the set flow while Δp is above `dpc`; divider splits by `ratio`. |
| Charging valve | `poff` (160 bar), `pon` (140 bar) | Charges the accumulator between the two pressures. |
| Compensator | `dpc` (10 bar) | Holds a fixed Δp across a metering orifice. |
| Shut-off | `state` (Open) | Open or shut; you can tap it during the run. |
| Intensifier | `ratio` (4), `q` | Outlet pressure up to ratio × inlet. |
| Quick exhaust | `q`, `qx` | Supplies the outlet while inlet pressure is higher, exhausts it otherwise. **Smoothed in hydra-core:** the change-over is blended over 0.1 bar. |
| Pneumatic logic (AND, OR / shuttle, timer) | `q`, `delay` (2 s) | AND / OR pass the lower / higher input; the timer opens `delay` after its pilot passes 1.5 bar (exact event). |
| Vacuum ejector, suction cup | `q`, `qv`, `pvac` (−0.85 bar), `vol` | Ejector draws vacuum while supplied; the cup is a small volume. |
| Nozzle, spray gun | `q`, `trig` | Vents to atmosphere while open. |

## Actuators

| Part kind | Parameters (default) | Model |
|---|---|---|
| Cylinder (single, double, through-rod, rodless, telescopic, locking, cushioned) | `bore` (63 mm), `rod`, `stroke` (200 mm), `load` mass, `mpist` piston mass (2 / 0.2 kg), `friction` (400 / 30 N), `F0` breakaway (300 / 25 N), `ks`, `vis` viscous (2500 / 60 N·s/m), `angle` of mounting, `dead` volumes, `leakP` internal leak | Newton's law on the piston: chamber pressures × areas − load − friction − gravity × sin(angle). Friction has stuck, slipping, seated and locked modes. The ends are rigid stops (your spec answer 1): the piston stops at once and the impact energy ½·m·v² is reported. |
| Cylinder start position | `start`, `startFrac` (0) | Starts at a stroke fraction (used by the library test to start mid-stroke). |
| Cushions | `cushion` (None / Cap end / Rod end / Both ends), `cushL` (25 mm), `cushB` | Extra damping over the last `cushL` of travel. |
| Locking cylinder | `unlock` (5 bar) | Held until the unlock port passes `unlock`. |
| Load profile | `lmode` (Constant / Spring / Versus position / Versus time), `lF0`, `lk`, `ltab`, `ltabt`, `fext` | External force: constant, a spring, or a table by position or by time. |
| Rotary actuator | `disp` (125 / 38 cm³ per rev), `swing` (180°), `inertia`, `friction`, `torque` | Same law turned into angle and torque. |
| Hydraulic motor | `vg` (25 cm³/rev), `ev` (96 %), `em` (92 %), `inertia`, `torque` load (50 N·m), `nmax` (3000 rpm), `leak` (drain types) | Speed from flow / displacement, torque from Δp × displacement × em, against load and inertia. |
| Pneumatic motor | `q` (200 NL/min) | Restriction to exhaust; speed follows the flow. |

## Instruments

| Part kind | Parameters (default) | Model |
|---|---|---|
| Gauge, pressure switch, sensors | `damp` (0), `hyst` (5 %), `set` | Reads its node; a switch changes state with hysteresis at an exact event. Temperature sensors read the oil temperature. |

## Electric parts

Electric parts (contacts, coils, lamps, motors, VFD, servo) are solved by the electric engine, not by these models. See [electric simulation](05-electric.md).

## Where to see a part's values

Select a part during a run: its panel shows the live values the model computes (pressure, flow, position, the valve opening). The same values are what the AI/MCP `simSummary` command reports.
