# HYDRA part libraries (`hydra.library/1`)

A part library is a zip that adds ready-to-use parts to HYDRA: symbol, ports, data, parameter fields and simulation.
Imported parts appear in **Components** and the Designer's **Parts** list next to the standard parts, can be searched,
placed, replaced and simulated like them. Libraries are managed in **Menu › Part Libraries…** (also the package icon in
Components, and **Import › Part library (.zip)**): import, export as zip, remove.

HYDRA ships one library built in: the **HYDRA hydraulic library** (276 parts, `hydra.hydraulic`). It is the first
example of the format; `make_hydraulic_pack.mjs` builds it. `samples/` holds two small examples: pneumatic and electrical.

## Zip layout
```
manifest.json      required
library.json       required (or the file named by manifest.items)
operators.json     optional: extra valve operator drawings (or the file named by manifest.operators)
```
Files may sit in one sub-folder. Anything else in the zip is ignored. Script and program files (`.js .html .exe .bat
.wasm …`) are ignored with a warning: **a library cannot run code**. Limits: 50 MB zip, 5000 parts.

## manifest.json
| Key | Required | Meaning |
|---|---|---|
| `schema` | yes | `"hydra.library/1"` |
| `id` | yes | 3–64 characters `a-z 0-9 . _ -`, e.g. `acme.pneumatic`. Importing a library with the same id replaces the older one (an update). `hydra.hydraulic` is reserved. |
| `name` | yes | Shown in Part Libraries |
| `version` | yes | `1.0.0` style |
| `domains` | | `hydraulic`, `pneumatic`, `electrical` |
| `description`, `author`, `license`, `source`, `notes` | | Shown in Part Libraries |
| `categories` | | List of the categories used (information only) |
| `items`, `operators` | | File names, default `library.json`, `operators.json` |

## library.json
`{ "items": [ part, … ] }`. Each part:

| Key | Required | Meaning |
|---|---|---|
| `id` | yes | `A-Z a-z 0-9 _ . -`, max 80, unique across HYDRA. A part with the id of a HYDRA standard part or of a part in another library is skipped. |
| `name` | yes | |
| `domain` | yes | `hydraulic`, `pneumatic` or `electrical` |
| `cls` | yes | Part class. The simulation model comes from the class (see below). |
| `category` | | Group in Components (default "Library parts") |
| `standard`, `tags`, `template`, `note` | | As in HYDRA's own parts |
| `letter` | | ISO 1219-2 / IEC 81346 code letter for tags (A, V, B, Y …) |
| `ents` | | The symbol: drawing elements (below) |
| `ports` | | `{ name, x, y, or, role, domain, dir }` — `or` is the direction the line leaves the port (0 right, 90 up, 180 left, 270 down); `role` one of `work supply return pilot drain signal suction exhaust power coolant vacuum`; `dir` `in`, `out`, `bi` |
| `specs` | | Technical data shown in the part's data sheet: `{ key, label, qty, value, unit }` |
| `fields` | | Parameter fields shown in Properties for each placed part (below) |
| `data` | | Any extra data (catalogue numbers, wiring colours …); kept with the part, not interpreted |
| `simAs` | | Id of a HYDRA standard part whose simulation model and fields this part uses, e.g. `h_check`, `p_oneway`, `e_prox` |
| `valve` | | A directional valve definition (`hydra.valve/1`, the Valve Creator format) |
| `valveBody`, `valveBodyPorts`, `vparts`, `opsAllowed` | | For drawn valves (below) |
| `anim` | | `false` turns off the cylinder animation |

### Drawing elements (`ents`)
Coordinates in mm, y up, origin at the part's insertion point. Types: `line {x1,y1,x2,y2}`, `circle {cx,cy,r}`,
`arc {cx,cy,r,a0,a1}`, `rect {x,y,w,h}`, `poly {pts:[[x,y]…], closed}`, `spline {pts}`, `text {x,y,s,h}`. Optional:
`layer` (`L0` normal; `L1` = the moving part of a cylinder), `stroke`, `line_type` (`dashed` …), `color`, `hidden`.

### Simulation
The simulation is declarative: a library part never brings its own physics code. It uses one of HYDRA's models:
- **By class** — `pump source valve pressure check flow shutoff cylinder rotary motor accumulator receiver gauge switch
  sensor filter cooler heater dryer lubricator connection frl silencer exhaust logic vacuum intensifier cartridge nozzle
  charging compensator drive tank`. A fluid part of another class with two working ports is simulated as a plain line;
  with other ports it is drawn and listed but ignored by the simulation (the import report says so).
- **By `simAs`** — the part behaves exactly like the named HYDRA part: same model, same parameter fields, same
  electrical logic (sensors, coils, contacts, lamps in the Electric Designer and the PLC link). An unknown `simAs` is a
  warning; the part then uses its class.
- **Valves** — `valve` is the switching logic: matrix, boxes (paths `{a,b,d}` with optional `thr` throttle 0–1 and
  `chk` check), operators per side. The valve switches, slides its spool in the animation, takes pilot pressure on
  pilot ports, and solenoids from the PLC, like HYDRA's own valves.
- **Cylinders** — mark the piston and rod with layer `L1`; they move with the simulated stroke.

### Parameter fields (`fields`)
`{ key, label, qty, def, unit, min, max, options, sim, hint }`. `qty` is one of `pressure flow force length volume
temperature area speed displacement rotation power torque viscosity density time percent voltage current mass angle
none text`, or give `options` for a list. Numbers are in `unit` and converted to SI. A field with the same key as a field
of the model (e.g. `open` of a flow control, `bore` and `stroke` of a cylinder, `set` of a relief valve) sets that model
value; other fields are data the user fills in per placed part.

### Valves
Two ways:
1. **Definition only** (no `ents`): HYDRA draws the valve from `valve` like its own valves (port letters per ISO 5599
   for pneumatic). The user can change the operators on the placed valve.
2. **Drawn** (`ents`): `valveBody` = the elements without operators (or indices into `ents`), `valveBodyPorts` = names
   of the body's ports, `vparts` = `{ stat, move, boxes, rest, cx }` — which elements stay and which slide with the spool
   (or indices). Without `vparts` HYDRA splits it: port leads stay, the rest slides. `opsAllowed: "all"` (or a list of
   operator codes) lets the user pick operators on the placed valve; HYDRA draws them on the body and adds pilot ports.

Operator codes: `spring detent solenoid solenoid.o solenoid.p proportional servo pilot manual:general manual:pushbutton
manual:lever manual:pedal manual:plunger manual:roller`, and `g:<name>` for an operator drawing from `operators.json`
(`{ name: { type, label, cat, g, len, vmin, vmax } }`, the format of HYDRA's operator glyphs).

## What a library cannot do
- Run code or scripts, or add new physics: simulation always maps onto HYDRA's own models.
- Replace or change HYDRA's standard parts (same ids are skipped).
- Simulate electrical parts beyond HYDRA's electrical logic (`simAs` an `e_…` part).

## Checks on import
Every part is checked (id, domain, class, drawing elements, ports, valve definition, indices). Bad parts are skipped
with the reason; the rest is imported. A broken zip or manifest imports nothing and changes nothing. Imported libraries
are stored in the browser (or the desktop app's storage) and load at start. Removing a library leaves circuits intact:
its parts show as "Missing part" until the library is imported again.

## Notes
The built-in hydraulic library's drawings derive from EPLAN symbol files. Check EPLAN's terms before releasing that
library publicly.
