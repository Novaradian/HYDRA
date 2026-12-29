// The loaded hydra-core module, kept in a file with no imports so that the PLC compiler (plc/st.ts) can reach it
// without importing the engine adapter (which would close an import cycle through the circuit geometry code).
export const coreHandle: { core: any; load: (() => Promise<any>) | null } = { core: null, load: null };
