// `mesh` commands. Publishing and recall go through Ruflo's own MCP tools.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { randomBytes, createHash } from 'node:crypto';
import { openSync, readSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { makeView } from './view.mjs';
import { approvers, items, isMember, joinRequests, signRequest, verdictKind, clean } from './shared.mjs';
import { getNodeIdentity, readPeers, readEnvelopes } from '../tooling/node_modules/@claude-flow/cli/dist/src/mcp-tools/agentbbs-federation.js';
const ROOT = new URL('..', import.meta.url).pathname, BBS = `${ROOT}project/.agentbbs`, [cmd, ...a] = process.argv.slice(2);
const cfg = JSON.parse(readFileSync(`${ROOT}mesh.json`, 'utf8')), die = (m) => { console.error(m); process.exit(1); };
const st = existsSync(`${ROOT}inbox-state.json`) ? JSON.parse(readFileSync(`${ROOT}inbox-state.json`, 'utf8')) : {};
const tool = (name, args) => { const o = execFileSync(process.execPath, [`${ROOT}control/mcp-call.mjs`, JSON.stringify([[name, args]])], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); try { return JSON.parse(o.slice(o.indexOf('\n') + 1)); } catch { die(`Ruflo error: ${o.slice(0, 300)}`); } };
const room = (n) => cfg.rooms[n] || die(`unknown room "${n || ''}". This machine has: ${Object.keys(cfg.rooms).join(', ')}   (join: mesh project <name>)`);
const publish = (n, payload) => tool('federation_bbs_publish', { roomId: room(n), msgType: 'task-result', payload: { rev: 1, from: cfg.label, ...payload } }).success || die('publish failed');
const names = Object.fromEntries(readPeers(BBS).map((p) => [p.nodeId, p.label])), self = (await getNodeIdentity(BBS)).nodeId;
const who = (o) => o === self ? cfg.label : names[o] || (names[o] = readPeers(BBS).find((p) => p.nodeId === o)?.label) || `unknown machine ${String(o).slice(0, 6)}`; // a machine may have joined after this command started
const all = () => Object.entries(cfg.rooms).flatMap(([n, r]) => readEnvelopes(BBS, r).map((e) => ({ ...e, n, p: e.payload || {} }))).sort((x, y) => x.timestamp.localeCompare(y.timestamp));
const rows = (n) => readEnvelopes(BBS, cfg.rooms[n]), who_ok = () => approvers(rows('company'), st.server);
const list = () => { const ok = who_ok(); return Object.keys(cfg.rooms).flatMap((n) => items(rows(n), n, ok).map((x) => ({ ...x, n }))); };
const show = (x) => { console.log(`${clean(x.e.payload.id).padEnd(12)}${x.state.padEnd(10)}${(x.decision ? 'decision' : 'lesson').padEnd(10)}${x.n.padEnd(12)}${who(x.e.origin)}${x.e.payload.auto ? ' (suggested by its agent)' : ''}\n    ${clean(x.e.payload.text).slice(0, 500)}`); };
const text = (from) => { const t = a.slice(from).join(' ').trim(); if (!t || t.length > 4000) die('text missing or longer than 4000 characters'); return t; };
const restart = () => { writeFileSync(`${ROOT}mesh.json`, JSON.stringify(cfg, null, 1)); if (spawnSync(`${ROOT}mesh`, ['_restart'], { stdio: 'ignore' }).status) console.log('(service not running; start it with the install line)'); };

if (cmd === 'status') {
  const r = await fetch(`${cfg.hub}/roster`, { signal: AbortSignal.timeout(8000), headers: { authorization: `Bearer ${readFileSync(`${ROOT}join-token`, 'utf8').trim()}` } }).catch((e) => die(`server not reachable: ${cfg.hub}`));
  if (!r.ok) die(`server said ${r.status}`);
  for (const p of await r.json()) console.log((p.lastSeen && Date.now() - Date.parse(p.lastSeen) < 45000 ? 'ONLINE' : 'offline').padEnd(8), p.label.padEnd(30), p.server ? 'server' : '');
  console.log(`rooms on this machine: ${Object.keys(cfg.rooms).join(', ')}`);
} else if (cmd === 'project') {
  if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(a[0] || '') || a[0] === 'company') die('usage: mesh project <name>   (small letters, digits, -)');
  const r = tool('federation_bbs_register', { roomLabel: `#project-${a[0]}` }); if (!r.roomId) die(`failed: ${JSON.stringify(r)}`);
  cfg.rooms[a[0]] = r.roomId;
  restart();
  if (isMember(rows('company'), st.server, self, r.roomId)) console.log(`joined project ${a[0]}`);
  else { publish('company', { kind: 'member-request', project: a[0], room: r.roomId }); console.log(`asked to join ${a[0]}. Someone who may approve now runs:  mesh allow ${cfg.label} ${a[0]}`); }
} else if (cmd === 'folder') {
  cfg.folders ??= {};
  if (!a[0]) { for (const [n, f] of Object.entries(cfg.folders)) console.log(`${n.padEnd(20)}${f}`); if (!Object.keys(cfg.folders).length) console.log('no folders; agents answer without seeing code'); process.exit(0); }
  if (a[0] === 'remove') { if (!Object.hasOwn(cfg.folders, a[1] || '')) die('no folder is linked to that project'); delete cfg.folders[a[1]]; restart(); console.log(`agents can no longer read ${a[1]}`); process.exit(0); }
  if (!a[1] || a[0] === 'company') die('usage: mesh folder <project> <path>'); room(a[0]);
  const f = resolve(process.env.MESH_PWD || '.', a[1]), d = `${ROOT}view/.try`; let v; try { v = makeView(f, d); } catch (e) { die(`not a readable git folder: ${f}`); } finally { rmSync(d, { recursive: true, force: true }); }
  if (!v.files) die('git tracks no readable files there');
  cfg.folders[a[0]] = f; restart(); console.log(`agents in "${a[0]}" can now read ${f}\n${v.files} files readable, ${v.skipped} left out (secrets, data, binary, large). Answers can quote this code to every machine in "${a[0]}".`);
} else if (cmd === 'ask' || cmd === 'send' || cmd === 'propose' || cmd === 'lesson') {
  const t = text(1), [kind, p] = cmd === 'propose' ? ['decision-proposal', 'D'] : cmd === 'lesson' ? ['lesson', 'L'] : ['question', 'Q'], id = `${p}-${randomBytes(4).toString('hex')}`;
  publish(a[0], { kind, id, text: t }); console.log(`${id} sent to ${a[0]}${kind === 'question' ? '' : kind === 'lesson' && a[0] !== 'company' ? '' : '; a human approver decides (popup, or: mesh pending)'}`);
  if (kind === 'question') { // wait for answers; Ctrl-C is fine, they stay in `mesh log`
    const seen = new Set(), end = Date.now() + 120000; let last = 0;
    while (Date.now() < end && !(last && Date.now() - last > 20000)) { for (const e of rows(a[0])) if (e.payload?.kind === 'answer' && e.payload.id === id && !seen.has(e.envelopeId)) { seen.add(e.envelopeId); last = Date.now(); console.log(`\n[${who(e.origin)}]\n${String(e.payload.text).split('\n').map(clean).join('\n')}`); } await new Promise((r) => setTimeout(r, 500)); }
    if (!seen.size) console.log('no answer yet; look later with: mesh log');
  }
} else if (cmd === 'lessons' || cmd === 'pending') {
  const l = list().filter((x) => cmd === 'lessons' || x.state === 'waiting'); for (const x of l) { show(x); if (cmd === 'pending') for (const e of rows(x.n)) if (e.payload?.kind === 'answer' && e.payload.re === x.e.envelopeId) console.log(`      ${who(e.origin)}: ${clean(e.payload.text)}`); }
  if (cmd === 'pending') for (const r of joinRequests(rows('company'), st.server)) { l.push(r); console.log(`${who(r.node)} (${r.node.slice(0, 6)}) wants to join project ${r.project}   ->  mesh allow ${who(r.node)} ${r.project}`); }
  if (!l.length) console.log(cmd === 'pending' ? 'nothing is waiting for approval' : 'no lessons yet');
} else if (cmd === 'approve' || cmd === 'reject' || cmd === 'revoke') {
  if (!who_ok().has((await getNodeIdentity(BBS)).nodeId)) die(`this machine is not an approver. Approvers: ${[...who_ok()].map(who).join(', ')}`);
  const m = list().filter((x) => x.e.payload.id === a[0]); if (m.length !== 1) die(m.length ? 'more than one item has this id; nothing done' : 'no such item here (see: mesh pending). To decide in a project, use an approver machine that is in that project');
  show(m[0]); let tty; try { tty = openSync('/dev/tty', 'r+'); } catch { die('approval needs a person at a terminal'); }
  process.stdout.write(`\n${cmd} this? type yes: `); const b = Buffer.alloc(16); if (b.subarray(0, readSync(tty, b)).toString().trim() !== 'yes') die('nothing done');
  publish(m[0].n, { kind: verdictKind(m[0], cmd === 'approve'), id: a[0], re: m[0].e.envelopeId }); console.log(`${cmd}: ${a[0]}`);
} else if (cmd === 'allow' || cmd === 'deny') {
  if (!who_ok().has(self)) die(`this machine is not an approver. Approvers: ${[...who_ok()].map(who).join(', ')}`);
  const m = readPeers(BBS).filter((p) => p.label === a[0] || (/^[0-9a-f]{6,16}$/.test(a[0] || '') && p.nodeId.startsWith(a[0]))); if (m.length !== 1) die(m.length ? `two machines have this name; use the id: ${m.map((p) => p.nodeId.slice(0, 6)).join(' or ')}` : 'no such machine (see: mesh status)');
  if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(a[1] || '') || a[1] === 'company') die(`usage: mesh ${cmd} <machine> <project>`);
  const id = `project-${a[1]}-${createHash('sha256').update(`agentbbs:room:project-${a[1]}`).digest('hex').slice(0, 8)}`; // Ruflo's room id for that name
  publish('company', { kind: 'member', re: m[0].nodeId, project: a[1], room: id, on: cmd === 'allow' }); console.log(`${m[0].label} (${m[0].nodeId.slice(0, 6)}) ${cmd === 'allow' ? 'can now use' : 'can no longer use'} project ${a[1]}`);
} else if (cmd === 'web') {
  const h = signRequest(await getNodeIdentity(BBS), 'GET', '/ui/login'), url = `${process.env.HUB_URL || cfg.hub}/ui/login?node=${h['x-mesh-node']}&time=${h['x-mesh-time']}&sig=${h['x-mesh-sig']}`;
  console.log(`Open this in a browser on the same network. It works once, within 10 minutes, and shows what this machine may see:\n\n${url}\n`);
  if (process.platform === 'darwin') spawnSync('open', [url]);
} else if (cmd === 'members') {
  const c = rows('company'), all = new Map(c.filter((e) => e.payload?.kind === 'member').map((e) => [e.payload.room, e.payload.project]));
  for (const [r, p] of all) console.log(`${clean(p).padEnd(20)}${readPeers(BBS).filter((x) => x.nodeId !== st.server && isMember(c, st.server, x.nodeId, r)).map((x) => x.label).concat(isMember(c, st.server, self, r) && self !== st.server ? [cfg.label] : []).join(', ') || '-'}`);
  if (!all.size) console.log('no project members yet (mesh allow <machine> <project>)');
} else if (cmd === 'approver') {
  const me = (await getNodeIdentity(BBS)).nodeId; if (!a[0]) { for (const o of who_ok()) console.log(who(o)); process.exit(0); }
  if (me !== st.server) die('only the server machine can change approvers');
  const off = a[0] === 'remove', name = a[off ? 1 : 0], m = Object.entries(names).filter(([, l]) => l === name); if (m.length !== 1) die(m.length ? 'two machines have this name; rename one first' : 'no such machine (see: mesh status)');
  publish('company', { kind: 'approver', id: name, re: m[0][0], on: !off }); console.log(`${name} ${off ? 'can no longer approve' : 'can now approve'}`);
} else if (cmd === 'recall') {
  const q = a.join(' ') || die('usage: mesh recall <question>');
  const hits = Object.keys(cfg.rooms).flatMap((n) => (tool('memory_search', { query: q, namespace: n, limit: 5 }).results || []).map((h) => ({ ...h, n }))).sort((x, y) => (y.similarity ?? 0) - (x.similarity ?? 0));
  const full = new Map(all().map((e) => [e.envelopeId, e])); // Ruflo's search shortens the value; the room log has the full text
  for (const h of hits.slice(0, 5)) { const e = full.get(h.key); console.log((h.similarity ?? 0).toFixed(2), h.n.padEnd(12), (e ? who(e.origin) : '').padEnd(18), clean(e?.p.text ?? h.value)); } if (!hits.length) console.log('nothing found');
} else if (cmd === 'log') {
  for (const e of all().filter((e) => e.p.kind).slice(-30)) console.log(e.timestamp.slice(11, 19), e.n.padEnd(12), who(e.origin).padEnd(20), clean(e.p.kind).padEnd(18), clean(e.p.id).padEnd(16), clean(e.p.text).slice(0, 100));
}
