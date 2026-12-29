# How the hydra-core solver works

**State.** Every line (net) is a node with a pressure. Parts with motion or memory add their own states: piston position and speed, motor speed and angle, oil temperature.

**Steps.** The solver is a variable-order BDF (backward differentiation formula) method with a sparse LU factorisation. It picks its own step size from the error estimate: large while nothing happens, small during fast changes. The Time step setting caps the step.

**Events.** Things that switch are found exactly instead of at the next fixed step:
- a valve reaches its new position (command time + response time; the spool still jumps, as in v0.8.0),
- a piston reaches an end stop or leaves it,
- a cushion zone is entered,
- a pilot pressure, pressure switch, cam or sensor passes its threshold (with hysteresis),
- a compressor cuts out or in.

At each event the solver stops at that instant, switches, and restarts.

**Rigid end stops.** A piston that reaches its end stops there with no bounce. Impact speed and energy (½ m v²) are recorded as before. It leaves the stop when the net force reverses past friction.

**Cavitation.** Oil pressure cannot fall far below −0.95 bar gauge; below that a draining node is held at vapour pressure.

**When it cannot converge.** A step that fails is shortened. If it stays below 1 ns for 200 steps the run stops with a message naming the time. Nothing is accepted silently. A part that switches more than 50 times in 10 ms raises a chatter warning naming the part.

**Smooth part models.** A variable-step solver needs every flow law to change smoothly, or to change at an event. A few v0.8.0 models switched a valve fully open or shut inside a time step with no event (the cartridge poppet, pilot-operated check pilots, the reverse checks inside reducing and sequence valves, the quick exhaust). On a fixed step that is harmless; on hydra-core it can stall the run. hydra-core blends these over a small pressure band (0.1 to 0.5 bar) instead. The whole part library gives the same test results on both engines with these changes. See [part models](07-part-models.md).

**An empty sheet.** A sheet with nothing that has a pressure or a position has no equations; hydra-core only moves the clock (PLC scans still happen).
