# Electric simulation: control circuits, VFD and servo

HYDRA can now run the electric sheets of a project together with the hydraulic or pneumatic sheet. A coil that gets
voltage pulls in, its contacts switch, a valve solenoid shifts the valve, a contactor starts the pump motor, a PLC
input sees the real voltage on its terminal. This uses the electric solver in hydra-core.

## Turning it on

Settings › Solver & fluid › **Electric simulation**. It is off by default, so projects behave exactly as in v0.8.0
until you switch it on. It works with both engines (classic and hydra-core); the electric part always runs in
hydra-core, which loads on first use.

Then press Simulate (F5) on the hydraulic sheet. If you press Simulate on an electric sheet, HYDRA starts the fluid
sheet that holds the linked valves and keeps the electric sheet in view.

## Operating the circuit while it runs

- On the electric sheet, **press and hold** a pushbutton or foot switch; **click** a selector, key switch, isolator
  or E-stop to toggle it. A tripped breaker, overload, blown fuse or faulted drive is reset by clicking it.
- Parts that carry current show green; tripped or faulted parts show red.
- The Simulation tab has an **Electric** panel with the same buttons, any trip or fault with a Reset button, and
  the last electric events with their times (coil pulled in, contact opened, fuse blown, drive at speed …).

## What is simulated

| Part | Behaviour |
|---|---|
| Supply (DC, AC), net labels `+24V`, `L+`, `L1` … | Voltage source. Labels `0V`, `M`, `N`, `L-`, `GND` are the return. Samples without a supply symbol work through their labels. |
| Pushbuttons, foot switch | Momentary: closed only while held. |
| Selector, key switch, isolator, E-stop | Maintained: click to change. E-stop latches. |
| Relay and contactor coils, valve solenoids | Pull in at 75 % of rated voltage after 20 ms, drop out below 40 % after 15 ms. Coil current from its power rating. |
| Timer relays (on-delay, off-delay) | Delay from the part's field; their timed contacts switch at the exact time. |
| Contacts (NO, NC, changeover, main contacts) | Follow the coil (or overload) with the same tag. |
| Fuse | Melts when its heat I²t reaches 3·In²·1 s (rises with I² − In², cools over 30 s). |
| MCB / motor protection breaker | Thermal (I²t) plus instant magnetic trip at 4 / 7.5 / 15 × In for B / C / D, 13 × In for an MPCB. |
| Thermal overload | Trip class 10 by default; its contacts open when it trips. |
| Lamps, LEDs, buzzer, heater, resistor | Loads; lamps light above half their voltage. |
| Motors (3-phase, DC) | Run up and down in 0.5 s; a pump driven by the motor's tag turns at the motor's speed. |
| Limit switches and sensors | Switch from the position of the cylinder they watch (field “Watches cylinder”). |
| PLC input / output terminals | Inputs read the terminal voltage (on above 45 %). Outputs drive 24 V through 0.1 Ω when the PLC sets them. |
| Frequency inverter (VFD) | DI1 forward, DI2 reverse. Ramps with its up / down times (through zero when reversing). RA–RC closes when ready, AA–AC at set speed. Field “Drives pump” names the drive tag it turns. Losing supply while running faults it until reset. |
| Servo drive with axis | EN enables, IN1 moves to position 1, IN2 to position 2, with a trapezoid speed profile and a following lag. RA–RC closes when ready, PA–PC when in position (0.5 mm). A following error over the limit faults it until reset. |

## How it is solved

The electric network is solved node by node (conductances and sources, one dense solve), and only when something
switches. Between switchings nothing is recomputed. The solver tells the fluid simulation the exact time of its next
own event (a coil pulling in, a timer running out, a fuse melting, a ramp ending), and the simulation stops at that
time, so contact times are exact rather than rounded to the time step. If a circuit keeps switching at one instant
(for example a relay that cuts its own coil with no delay) the simulation reports “does not settle” instead of
hanging.

## Limits of this first version

- Transformers and power supplies are always on and ideal.
- A three-phase motor drawn single-line is simulated as one phase to the return.
- Diodes are taken as not conducting (freewheel diodes); capacitors are left out.
- AC is simulated by its RMS value; there is no phase angle.
- All returns (0V, N, M) are one common reference.
- The phone version and browser test suites for these screens come with the 0.9 work.

## Checks

- `cargo test -p hydra-elec`: 11 tests, including golden #28 (start/stop latch: pull-in and drop-out times exact,
  no restart after supply loss) and golden #29 (fuse: 2.08 A on a 1 A fuse melts at 1.403 s, within 1 ms of hand
  calculation).
- `tests/engine/m4_elec.ts`: 25 checks on the app's own samples and a handmade VFD + servo sheet, on both engines.
