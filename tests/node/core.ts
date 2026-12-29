// Loads hydra-core (the shipped glue assets/engine/core.js + the WebAssembly file) into the app code under test, the way
// the app does at its first Simulate. Every simulation runs on hydra-core, so a test that simulates calls this first.
import { useCore } from '@app/engine/coresim';
export async function loadAppCore(appDir: string) {
  const fs = (globalThis as any).process.getBuiltinModule('node:fs');
  const holder: any = {}; new Function('self', 'module', fs.readFileSync(appDir + '/assets/engine/core.js', 'utf8'))(holder, undefined);
  const core = await holder.HydraCore.load(fs.readFileSync((globalThis as any).process.env.WASM || appDir + '/assets/engine/hydra_core.wasm')); useCore(core); return core;
}
