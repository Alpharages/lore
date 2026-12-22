// One `ruflo mcp start` process, run the tool calls given as JSON on argv[2], print each result.
// usage: node mcp-call.mjs '[["memory_store",{...}],["memory_search",{...}]]'   (cwd = project folder)
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { writeFileSync, readFileSync, unlinkSync } from 'node:fs';
const lab = new URL('..', import.meta.url).pathname;
const calls = JSON.parse(process.argv[2]);
// Two Ruflo processes starting at the same moment can stall one of them for ~90 s (measured), so calls on this Mac take turns.
const lock = lab + '.ruflo-lock';
for (;;) try { writeFileSync(lock, String(process.pid), { flag: 'wx' }); break; } catch (e) {
  if (e.code !== 'EEXIST') throw e;
  try { const pid = +readFileSync(lock, 'utf8'); if (pid) process.kill(pid, 0); } catch (x) { if (x.code === 'ESRCH') try { unlinkSync(lock); } catch {} } // owner died
  await new Promise((r) => setTimeout(r, 100));
}
process.on('exit', () => { try { unlinkSync(lock); } catch {} });
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => process.exit(1));
const p = spawn(lab + 'tooling/node_modules/.bin/ruflo', ['mcp', 'start'], {
  stdio: ['pipe', 'pipe', 'ignore'],
  env: { ...process.env, HOME: lab + 'control/init-sandbox-home', RUFLO_FUNNEL: '0', CLAUDE_FLOW_MODE: 'v3',
    CLAUDE_FLOW_HOOKS_ENABLED: 'true', CLAUDE_FLOW_MEMORY_BACKEND: 'hybrid', CLAUDE_FLOW_MAX_AGENTS: '4', npm_config_update_notifier: 'false' },
});
const waiting = new Map();
createInterface({ input: p.stdout }).on('line', (l) => { try { const m = JSON.parse(l); waiting.get(m.id)?.(m); } catch {} });
const rpc = (id, method, params) => new Promise((res) => { waiting.set(id, res); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
await rpc(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'lab-test', version: '0' } });
p.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
let id = 2;
for (const [name, args] of calls) {
  if (name === "_sleep") { await new Promise((r) => setTimeout(r, args)); continue; } // hold the server open (serve endpoint lives in it)
  const r = await rpc(id++, 'tools/call', { name, arguments: args });
  console.log(`### ${name} ${JSON.stringify(args)}`);
  console.log(r.error ? 'ERROR ' + JSON.stringify(r.error) : r.result.content.map((c) => c.text).join('\n'));
}
p.on('exit', () => process.exit()); p.stdin.end(); setTimeout(() => p.kill(), 1500); // the lock is held until Ruflo is really gone
