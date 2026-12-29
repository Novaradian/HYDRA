# Library integration in a real browser: library parts in Components, a library valve driving the sample cylinder,
# the operator picker, Part Libraries import of the sample zips (and they stay after a reload), Valve Creator v2.
# Needs the sample zips: node library/samples/make_samples.mjs <dir>; set HYDRA_ZIPS to that dir.
import sys, os, json
from playwright.sync_api import sync_playwright
S=os.environ.get('HYDRA_ROOT', os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')))
Z=os.environ.get('HYDRA_ZIPS', S+'/library/samples')
SHOT=os.environ.get('HYDRA_SHOTS', S)
R=[]
def check(n,c,x=''): R.append(('PASS' if c else 'FAIL',n,str(x)[:300]))
LV='std:e_V11_5_1_43_08'
with sync_playwright() as p:
    b=p.chromium.launch(); ctx=b.new_context(viewport={'width':1500,'height':940}); pg=ctx.new_page()
    errs=[]; pg.on('pageerror',lambda e: errs.append(str(e))); pg.on('console',lambda m: errs.append('console:'+m.text) if m.type=='error' else None)
    pg.goto('file://'+S+'/dist/HYDRA/HYDRA.html'); pg.wait_for_timeout(2500)
    ev=pg.evaluate; H="window.HYDRA.S"; DS="window.HYDRA.designer.st"; SIM="window.HYDRA.designer.sim"; G="window.HYDRA.designer.geom"
    # 1. library part draws in the browser
    g=ev(f"(()=>{{const g={G}.geomOf('{LV}'); return {{ports:g.ports.map(q=>q.key), boxes:g.valve?.boxes?.length}}}})()")
    check('library valve geometry', set(['A','B','P','T'])<=set(g['ports']) and g['boxes']==3, g)
    # 2. Components panel shows the library categories
    ev(f"{H}.activeTab.value='home'"); pg.wait_for_timeout(300)
    try: pg.click('.dv-tab:has-text("Components")', timeout=3000); pg.wait_for_timeout(400)
    except Exception as e: pass
    body=pg.inner_text('body')
    check('Components lists library parts', '(library)' in body.lower(), [l for l in body.split('\n') if 'library' in l.lower()][:5])
    pg.screenshot(path=SHOT+'/lib_components.png')
    # 3. sample circuit with the stock 4/3 valve swapped for a library 4/3 valve, simulate both ways
    ev("window.HYDRA.actions.openSampleCopy('s_basic_cyl')"); pg.wait_for_timeout(1500)
    sh=ev(f"{DS}.D.value.sheetId")
    sw=ev(f"""(()=>{{const H=window.HYDRA; const c=H.S.project.value.circuits['{sh}']; const v=c.components.find(x=>x.ref==='std:v_43_closed');
      if(!v) return null; v.ref='{LV}'; H.S.project.value={{...H.S.project.value}}; return v.id}})()""")
    check('valve swapped for library valve', sw is not None, sw)
    pg.wait_for_timeout(600)
    pg.screenshot(path=SHOT+'/lib_circuit.png')
    ev(f"{DS}.D.value.simRun()"); pg.wait_for_timeout(1500)
    info=ev(f"(()=>{{const s={SIM}.SIM; return {{t:s.t, issues:s.issues.map(i=>i.text), v:s.els.filter(e=>e.kind==='valve').map(e=>e.el?.comp?.ref)}}}})()")
    check('sim running with library valve', info['t']>0.5 and LV in info['v'], info)
    vk=ev(f"{SIM}.SIM.els.find(e=>e.kind==='valve' && e.el?.comp?.ref==='{LV}').key")
    x0=ev(f"{SIM}.SIM.els.find(e=>e.kind==='actuator').state.x")
    ev(f"{SIM}.simClickValve('{vk}', 0)"); pg.wait_for_timeout(3000)
    xa=ev(f"{SIM}.SIM.els.find(e=>e.kind==='actuator').state.x")
    pg.screenshot(path=SHOT+'/lib_sim_a.png')
    ev(f"{SIM}.simClickValve('{vk}', 2)"); pg.wait_for_timeout(4000)
    xb=ev(f"{SIM}.SIM.els.find(e=>e.kind==='actuator').state.x")
    pg.screenshot(path=SHOT+'/lib_sim_b.png')
    check('library valve moves cylinder both ways', (xa-x0)*(xb-xa)<0 and abs(xa-xb)>0.05, (x0,xa,xb))
    check('no sim issues', not info['issues'], info['issues'])
    ev(f"{DS}.D.value.simStop()"); pg.wait_for_timeout(400)
    # 4. operator picker on the selected library valve
    ev(f"{DS}.sel.value={{sheet:'{sh}', ids:['{sw}']}}"); pg.wait_for_timeout(500)
    t=pg.inner_text('body')
    check('operator picker shown', 'side a (left)' in t.lower() and 'side b (right)' in t.lower())
    pg.screenshot(path=SHOT+'/lib_operators.png')
    sel=pg.query_selector('select:has(option[value="pilot"])')
    if sel:
        sel.select_option('pilot'); pg.wait_for_timeout(500)
        nr=ev(f"{H}.project.value.circuits['{sh}'].components.find(c=>c.id==='{sw}').ref")
        np=ev(f"{H}.project.value.circuits['{sh}'].pipes.filter(q=>q.a?.c==='{sw}'||q.b?.c==='{sw}').length")
        check('operator change keeps part and lines', '~' in nr and np==4, (nr,np))
        pg.screenshot(path=SHOT+'/lib_operators_pilot.png')
    else: check('operator select found', False)
    # 5. Part Libraries: import the pneumatic and electric sample zips
    ev("window.HYDRA.cmds.runCmd('menu.packs')"); pg.wait_for_timeout(500)
    check('Part Libraries window', 'HYDRA hydraulic library' in pg.inner_text('.modal'))
    for z in ['hydra-pneumatic-sample.zip','hydra-electric-sample.zip']:
        with pg.expect_file_chooser() as fc: pg.click('.modal footer button:has-text("Import library")')
        fc.value.set_files(os.path.join(Z,z)); pg.wait_for_timeout(1500)
    mt=pg.inner_text('.modal')
    check('both sample zips imported', 'sample' in mt.lower() and mt.lower().count('sample')>=2, mt[:400])
    pg.screenshot(path=SHOT+'/lib_packs.png')
    pg.keyboard.press('Escape'); pg.wait_for_timeout(300)
    # 6. imported parts survive a reload and draw
    pg.reload(); pg.wait_for_timeout(3000)
    gp=ev(f"(()=>{{try{{const a={G}.geomOf('std:smp.p52_sol'), b={G}.geomOf('std:smp.e_prox_m12'); return [a.ports.map(q=>q.key), b.ports.length]}}catch(e){{return String(e)}}}})()")
    check('imported parts after reload', isinstance(gp,list) and len(gp[0])>=5 and gp[1]>0, gp)
    ev("window.HYDRA.cmds.runCmd('menu.packs')"); pg.wait_for_timeout(500)
    check('packs listed after reload', pg.inner_text('.modal').lower().count('sample')>=2)
    pg.keyboard.press('Escape'); pg.wait_for_timeout(300)
    # 7. Valve Creator v2 opens
    n0=len(ctx.pages)
    try:
        with ctx.expect_page(timeout=4000) as np_: ev("window.HYDRA.cmds.runCmd('tool.valve')")
        vp=np_.value; vp.wait_for_timeout(2000); vt=vp.title()+' '+vp.inner_text('body')[:300]; vp.screenshot(path=SHOT+'/lib_valve_creator.png')
    except Exception:
        pg.wait_for_timeout(1500); vt=pg.inner_text('body')[:2000]; pg.screenshot(path=SHOT+'/lib_valve_creator.png')
    check('Valve Creator opens', 'Valve' in vt, vt[:200])
    real=[e for e in errs if 'favicon' not in e]
    check('no page errors', not real, real[:5])
    b.close()
for r in R: print(*r)
print(f"{sum(1 for r in R if r[0]=='PASS')} / {len(R)}")
