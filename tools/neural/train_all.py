"""(Dec 28: the early-warning and step-guide networks were removed.)
Writes app/src/neural/weights.ts from the trained networks and their held-out reports, and decides which networks are
on by default. A network is on only if it passed its gate on held-out circuits:
  flowdir  more right arrows and fewer wrong-way arrows than physics alone
  smooth   closer to the centred flow than the 50 ms average (checked per engine; classic keeps the average if not)
  specs    every default reads as plausible and unit slips on held-out parts are caught
usage: python3 train_all.py <weightsdir> <app/src/neural/weights.ts>"""
import sys, json
W, OUT = sys.argv[1], sys.argv[2]
ld = lambda n: json.load(open(f'{W}/{n}'))
lines = ld('lines_report.json'); specs = ld('specs_report.json')
fd = lines['flowdir']['test']; ph, nn = fd['physicsOnly']['all'], fd['withNetwork']['all']
sm = lines['smooth']['test']
on = {
  'flow': nn['right'] > ph['right'] and nn['wrongWay'] <= ph['wrongWay'],
  'smooth': sm['core']['networkRms'] < sm['core']['average50msRms'],
  'smoothClassic': sm['classic']['networkRms'] < sm['classic']['average50msRms'],
  'specs': specs['defaultsFlagged'] == 0 and min(specs['heldOutCaught'][k] for k in ('x1000', 'x0.001')) >= 0.95,
}
why = {
  'flow': f"held-out right arrows {ph['right']:.3f} -> {nn['right']:.3f}, wrong-way {ph['wrongWay']:.5f} -> {nn['wrongWay']:.5f}",
  'smooth': f"hydra-core RMS {sm['core']['average50msRms']:.4f} (50 ms average) vs {sm['core']['networkRms']:.4f} (network); classic {sm['classic']['average50msRms']:.4f} vs {sm['classic']['networkRms']:.4f}",
  'specs': f"defaults flagged {specs['defaultsFlagged']}; held-out unit slips x1000 caught {specs['heldOutCaught']['x1000']}, /1000 {specs['heldOutCaught']['x0.001']}",
}
on['why'] = why
nets = {k: ld(f'weights_{f}.json') for k, f in (('flowdir', 'flowdir'), ('smooth', 'smooth'), ('specs', 'specs'))}
with open(OUT, 'w') as f:
    f.write('// Trained weights of the HYDRA 0.8 networks (written by tools/neural/train_all.py; do not edit by hand).\n')
    f.write('// int8 weights with one scale per row; see tools/neural/mlp.py. NN_ON = the defaults the held-out gates allow.\n')
    f.write('export const NETS: Record<string, any> = ' + json.dumps(nets, separators=(',', ':')) + ';\n')
    f.write('export const NN_ON: Record<string, any> = ' + json.dumps(on, indent=1) + ';\n')
print(json.dumps(on, indent=1))
neur = sum(sum(l['rows'] for l in n['layers']) for n in nets.values()); nodes = neur + sum(n['layers'][0]['cols'] for n in nets.values())
print('neurons', neur, 'nodes incl inputs', nodes)
