// Any-model API key (no browser): the "own API key" provider with an OpenAI-compatible server (Ollama, LM Studio,
// OpenRouter …), with a stand-in for HYDRA.exe's native side like tests/a6.py. Checks what the page asks HYDRA.exe to
// send (server address, model, tools), the tool loop, a model without tool support, that Anthropic and OpenAI requests
// are unchanged, saved settings, and the Connect an AI card.
// node tests/node/run.mjs app tests/node/ai_compat.ts out.json
import { h, render } from 'preact';
import * as AS from '@app/ai/settings';
import * as P from '@app/ai/providers';
import * as SE from '@app/ai/session';
import { apiModels } from '@app/ai/mcp';
import { MCP_TOOLS } from '@app/ai/schemas';
import { ConnectDlg } from '@app/ai/Connect';
import { kvGet, kvSet } from '@app/db';

const fails: string[] = []; const check = (ok: any, m: string) => { if (!ok) fails.push(m); return !!ok; };
const tick = (ms = 30) => new Promise(r => setTimeout(r, ms));
const calls: any[] = []; const api: any[] = []; const keys: Record<string, boolean> = { anthropic: true, openai: false, compatible: false };
(window as any).__TAURI__ = { core: { invoke: async (cmd: string, args: any) => {
  calls.push([cmd, JSON.parse(JSON.stringify(args || {}))]);
  switch (cmd) {
    case 'ai_key_has': return !!keys[args.provider];
    case 'ai_cli_detect': return { claude: null, codex: null };
    case 'ai_claude_config': return { targets: [], installed: false };
    case 'ai_api_models': return ['llama3.1:8b', 'qwen2.5:14b'];
    case 'ai_api_chat': { const r = api.shift(); if (r === undefined) throw 'no scripted reply'; if (typeof r === 'string') throw r; return r; }
    default: return null;
  } } }, event: { listen: async () => () => { } } };
const chats = () => calls.filter(c => c[0] === 'ai_api_chat').map(c => c[1]);
const said = () => SE.thread.value.filter((x: any) => x.kind === 'ai' || x.kind === 'error').map((x: any) => x.kind + ': ' + x.text);

export async function run() {
  const out: any = {}; const ran: any[] = [];
  P.setExec((name, input) => { ran.push([name, input]); return { ok: true, data: { name, parts: 3 } }; });
  P.registerDesktopProviders(); await tick(50);
  const set = (p: Partial<AS.AiSettings>) => AS.saveAiSettings({ ...AS.aiSettings.peek(), ...p });
  set({ enabled: true, provider: 'api-key', apiVendor: 'compatible', apiBaseUrl: '', apiModel: '' }); await P.refreshKeys();
  const prov = SE.provider.value!;
  check(prov && prov.status() === 'missing', 'server without address or model should not be ready');
  await SE.send({ mode: 'ask', text: 'hi' }); check(said().some(x => /server address and the model/.test(x)), 'missing address should be explained: ' + said());
  check(!chats().length, 'nothing must be sent without an address');

  // ---------- a local server, no key, tools work; arguments come as an object (some servers) and as a string ----------
  SE.clearThread(); set({ apiBaseUrl: 'http://localhost:11434/v1', apiModel: 'llama3.1:8b' });
  check(prov.status() === 'ready', 'address + model should be ready without a key');
  api.push({ choices: [{ message: { role: 'assistant', content: 'Reading the sheet.', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_sheet', arguments: { sheet: 'x' } } }, { id: 'c2', type: 'function', function: { name: 'validate', arguments: '{"strict":true}' } }] } }] },
    { choices: [{ message: { role: 'assistant', content: 'The sheet has 3 parts.' } }] });
  await SE.send({ mode: 'ask', text: 'What is on the sheet?' });
  const b = chats(); out.first = b[0] && { provider: b[0].provider, baseUrl: b[0].baseUrl, model: b[0].body.model, tools: b[0].body.tools?.length, msgs: b[0].body.messages.length };
  check(b.length === 2, 'tool loop should make two requests, made ' + b.length);
  check(b[0]?.provider === 'compatible' && b[0]?.baseUrl === 'http://localhost:11434/v1', 'request should go to the user server: ' + JSON.stringify(out.first));
  check(b[0]?.body.model === 'llama3.1:8b' && b[0]?.body.tools?.length === MCP_TOOLS.length && b[0]?.body.messages[0].role === 'system', 'request should carry model, system prompt and HYDRA tools');
  check(JSON.stringify(ran) === JSON.stringify([['get_sheet', { sheet: 'x' }], ['validate', { strict: true }]]), 'tools should run with their arguments: ' + JSON.stringify(ran));
  check(b[1]?.body.messages.filter((m: any) => m.role === 'tool').map((m: any) => m.tool_call_id).join() === 'c1,c2', 'tool results should go back');
  check(said().join('|') === 'ai: Reading the sheet.|ai: The sheet has 3 parts.', 'replies should show in the panel: ' + said());
  check(!JSON.stringify(calls).includes('sk-'), 'no key may reach the page');

  // ---------- a model without tool support: answers without tools, says so once, keeps that for this model ----------
  SE.clearThread(); calls.length = 0; set({ apiModel: 'tiny' });
  api.push('Your AI server answered with error 400: this model does not support tools', { choices: [{ message: { role: 'assistant', content: 'Hello.' } }] });
  await SE.send({ mode: 'ask', text: 'hello' });
  const nb = chats(); check(nb.length === 2 && nb[0].body.tools && !nb[1].body.tools, 'second try should go without tools');
  check(said().some(x => /cannot use HYDRA’s tools/.test(x)) && said().some(x => x === 'ai: Hello.'), 'should explain and answer: ' + said());
  calls.length = 0; api.push({ choices: [{ message: { role: 'assistant', content: 'Again.' } }] }); await SE.send({ mode: 'ask', text: 'again' });
  check(chats().length === 1 && !chats()[0].body.tools, 'same model: no tools straight away');
  calls.length = 0; set({ apiModel: 'qwen2.5:14b' }); api.push({ choices: [{ message: { role: 'assistant', content: 'Ok.' } }] }); await SE.send({ mode: 'ask', text: 'x' });
  check(chats()[0]?.body.tools?.length === MCP_TOOLS.length, 'another model should get the tools again');
  // other errors are not treated as missing tool support
  SE.clearThread(); calls.length = 0; api.push('Network error: connection refused'); await SE.send({ mode: 'ask', text: 'x' });
  check(chats().length === 1 && said().some(x => /^error: Network error/.test(x)), 'a network error should show as an error: ' + said());
  // empty / odd answers
  SE.clearThread(); api.push({ choices: [{ message: { role: 'assistant', content: [{ type: 'text', text: 'Parts ' }, { type: 'text', text: 'listed.' }] } }] }); await SE.send({ mode: 'ask', text: 'x' });
  check(said().includes('ai: Parts listed.'), 'content given as parts should be joined: ' + said());
  SE.clearThread(); api.push({ choices: [] }); await SE.send({ mode: 'ask', text: 'x' }); check(said().some(x => /Empty answer from your AI server/.test(x)), 'empty answer should say so');

  // ---------- Anthropic and OpenAI requests as before ----------
  SE.clearThread(); calls.length = 0; set({ apiVendor: 'anthropic', apiModel: '' });
  api.push({ content: [{ type: 'text', text: 'A.' }], stop_reason: 'end_turn' }); await SE.send({ mode: 'ask', text: 'x' });
  const a = chats()[0]; out.anthropic = a && { provider: a.provider, keys: Object.keys(a).sort(), model: a.body.model };
  check(a?.provider === 'anthropic' && a.body.model === 'claude-opus-5-5' && a.body.fallbacks === 'default' && a.body.tools.length === MCP_TOOLS.length && !('baseUrl' in a), 'Anthropic request changed: ' + JSON.stringify(out.anthropic));
  SE.clearThread(); calls.length = 0; keys.openai = true; await P.refreshKeys(); set({ apiVendor: 'openai', apiModel: '' });
  api.push({ choices: [{ message: { role: 'assistant', content: 'O.' } }] }); await SE.send({ mode: 'ask', text: 'x' });
  const o = chats()[0]; out.openai = o && { provider: o.provider, baseUrl: o.baseUrl, model: o.body.model };
  check(o?.provider === 'openai' && o.baseUrl === null && o.body.model === 'gpt-5' && o.body.tools.length === MCP_TOOLS.length, 'OpenAI request changed: ' + JSON.stringify(out.openai));

  // ---------- saved settings ----------
  set({ apiVendor: 'compatible', apiBaseUrl: 'https://openrouter.ai/api/v1', apiModel: 'meta-llama/llama-3.3-70b-instruct' }); await tick(50);
  AS.aiSettings.value = { ...AS.AI_DEFAULTS }; await AS.loadAiSettings();
  check(AS.aiSettings.value.apiVendor === 'compatible' && AS.aiSettings.value.apiBaseUrl === 'https://openrouter.ai/api/v1' && AS.aiSettings.value.apiModel === 'meta-llama/llama-3.3-70b-instruct', 'server settings should be kept: ' + JSON.stringify(AS.aiSettings.value));
  const raw: any = await kvGet('ai.settings', null); await kvSet('ai.settings', { ...raw, apiVendor: 'nonsense' }); await AS.loadAiSettings();
  check(AS.aiSettings.value.apiVendor === 'anthropic', 'an unknown saved vendor should fall back to Anthropic');
  check(JSON.stringify(await apiModels('http://localhost:1234/v1')) === '["llama3.1:8b","qwen2.5:14b"]' && calls.some(c => c[0] === 'ai_api_models' && c[1].baseUrl === 'http://localhost:1234/v1'), 'model list should be asked of HYDRA.exe');

  // ---------- Connect an AI: the card ----------
  { set({ apiVendor: 'compatible', apiBaseUrl: '', apiModel: '', provider: 'none' }); const root = document.createElement('div'); document.body.appendChild(root);
    const errs: string[] = []; const oe = console.error; console.error = (...x: any[]) => errs.push(x.map(String).join(' '));
    render(h(ConnectDlg, {}), root); await tick(80);
    const sel = [...root.querySelectorAll('select')].find(s => [...s.options].some(o => o.value === 'compatible')) as HTMLSelectElement | undefined;
    check(sel, 'Connect card should offer any model'); check(sel?.value === 'compatible', 'card should open on the vendor in use');
    const addr = [...root.querySelectorAll('input')].find(i => i.placeholder === 'http://localhost:11434/v1') as HTMLInputElement | undefined;
    check(addr, 'server address field should show');
    if (addr) { addr.value = 'http://localhost:11434/v1'; addr.dispatchEvent(new window.Event('input', { bubbles: true })); addr.dispatchEvent(new window.Event('change', { bubbles: true })); await tick(); }
    const find = [...root.querySelectorAll('button')].find(b => /Find models/.test(b.textContent || '')) as HTMLButtonElement | undefined;
    find?.click(); await tick(80); check(root.querySelector('datalist#ai-models')?.children.length === 2, 'found models should be offered');
    const model = [...root.querySelectorAll('input')].find(i => i.placeholder === 'llama3.1:8b') as HTMLInputElement | undefined;
    if (model) { model.value = 'llama3.1:8b'; model.dispatchEvent(new window.Event('change', { bubbles: true })); await tick(); }
    const use = [...root.querySelectorAll('button')].find(b => /Use this model/.test(b.textContent || '')) as HTMLButtonElement | undefined;
    check(use, 'Use this model should show once address and model are set'); use?.click(); await tick();
    const s = AS.aiSettings.value; out.card = { provider: s.provider, vendor: s.apiVendor, base: s.apiBaseUrl, model: s.apiModel };
    check(s.provider === 'api-key' && s.apiVendor === 'compatible' && s.apiBaseUrl === 'http://localhost:11434/v1' && s.apiModel === 'llama3.1:8b', 'card should save the server and model: ' + JSON.stringify(out.card));
    render(null, root); console.error = oe; check(!errs.some(e => /Error/.test(e)), 'console errors: ' + errs.slice(0, 2).join(' | ')); }

  return { failed: fails.length, summary: { failures: fails.length, first: fails.slice(0, 12), ...out }, out };
}
