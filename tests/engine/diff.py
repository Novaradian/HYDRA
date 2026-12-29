# Compares hydra-core results with the v0.8.0 snapshot: node pressures and cylinder/motor states per phase.
import json, sys
cases = {f"{c['sample']}/{c['sheet']}": c for c in json.load(open(sys.argv[1]))['cases']}
runs = json.load(open(sys.argv[2]))['runs']
verbose = len(sys.argv) > 3
rows = []
for r in runs:
    c = cases[r['case']]; ref = c['ref']
    print(f"== {r['case']}  ({c['refMs']} ms v0.8.0 total for 3 s, hydra-core {r['ms']:.1f} ms)" + (f"  ERROR {r['error']}" if r.get('error') else ''))
    hyd = c['type'] == 'hydraulic'
    for k, (ph, rp) in enumerate(zip(r['phases'], ref['phases'])):
        dp = [abs(a - b) / 1e5 for a, b in zip(ph['p'], rp['p'])]
        worst = max(range(len(dp)), key=lambda i: dp[i]) if dp else -1
        line = f"  phase {k}: t {ph['t']:.3f} vs {rp['t']:.3f}  max |dp| {max(dp):.3f} bar at node {worst} ({ph['p'][worst]/1e5:.3f} vs {rp['p'][worst]/1e5:.3f})"
        print(line)
        refst = {t: s for t, s, _ in rp['els']}
        for e in ph['els']:
            st = e['state']
            if e['kind'] in ('actuator', 'motor') and isinstance(st, dict):
                rs = refst.get(e['tag']); rs = json.loads(rs) if rs else {}
                if 'x' in st: print(f"     {e['tag']}: x {st['x']*1000:.2f} mm vs {rs.get('x', float('nan'))*1000:.2f}  v {st['v']:.4f} vs {rs.get('v', float('nan')):.4f}  F {st.get('F',0):.0f} vs {rs.get('F', float('nan'))}")
                elif 'w' in st: print(f"     {e['tag']}: w {st['w']:.2f} vs {rs.get('w')}")
            elif verbose and e['kind'] == 'valve':
                rs = refst.get(e['tag']); print(f"     {e['tag']}: {json.dumps(st)}  ref {rs}")
        if verbose: print('     stats', ph.get('stats'), 'warns', ph.get('warns'), 'ref alerts', rp['alerts'])
