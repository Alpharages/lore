// `mesh` commands. Publishing and recall go through Ruflo's own MCP tools.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { randomBytes, scryptSync, createPublicKey, createCipheriv, createDecipheriv, generateKeyPairSync, createPrivateKey, sign } from 'node:crypto';
import { openSync, readSync, writeSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { makeView } from './view.mjs';
import { lessonRef } from './lesson-ref.mjs';
import { publish as append } from './publish.mjs';
import { access, items, isMember, mayApprove, member, approval, digest, step, isProject, roomOf, signRequest, verdictKind, clean } from './shared.mjs';
import { getNodeIdentity, readPeers, readEnvelopes } from '../tooling/node_modules/@claude-flow/cli/dist/src/mcp-tools/agentbbs-federation.js';
const ROOT = new URL('..', import.meta.url).pathname, BBS = `${ROOT}project/.agentbbs`, [cmd, ...a] = process.argv.slice(2);
const cfg = JSON.parse(readFileSync(`${ROOT}mesh.json`, 'utf8')), die = (m) => { console.error(m); process.exit(1); };
const st = existsSync(`${ROOT}inbox-state.json`) ? JSON.parse(readFileSync(`${ROOT}inbox-state.json`, 'utf8')) : {};
const tool = (name, args) => { const o = execFileSync(process.execPath, [`${ROOT}control/mcp-call.mjs`, JSON.stringify([[name, args]])], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); try { return JSON.parse(o.slice(o.indexOf('\n') + 1)); } catch { die(`Ruflo error: ${o.slice(0, 300)}`); } };
const room = (n) => cfg.rooms[n] || die(`unknown room "${n || ''}". This machine has: ${Object.keys(cfg.rooms).join(', ')}   (join: mesh project <name>)`);
const publish = (n, payload) => append(BBS, room(n), { from: cfg.label, ...payload });
const names = Object.fromEntries(readPeers(BBS).map((p) => [p.nodeId, p.label])), self = (await getNodeIdentity(BBS)).nodeId;
const who = (o) => o === self ? cfg.label : names[o] || (names[o] = readPeers(BBS).find((p) => p.nodeId === o)?.label) || `unknown machine ${String(o).slice(0, 6)}`; // a machine may have joined after this command started
const all = () => Object.entries(cfg.rooms).flatMap(([n, r]) => readEnvelopes(BBS, r).map((e) => ({ ...e, n, p: e.payload || {} }))).filter((e) => typeof e.timestamp === 'string').sort((x, y) => x.timestamp.localeCompare(y.timestamp));
const rows = (n) => readEnvelopes(BBS, cfg.rooms[n]), acc = () => access(rows('company'), st.server);
const list = () => { const ok = acc(); return Object.keys(cfg.rooms).flatMap((n) => items(rows(n), ok).map((x) => ({ ...x, n }))); };
const show = (x) => { console.log(`${clean(x.e.payload.id).padEnd(12)}${x.state.padEnd(10)}${(x.decision ? 'decision' : 'lesson').padEnd(10)}${x.n.padEnd(12)}${who(x.e.origin)}${x.e.payload.auto ? ' (suggested by its agent)' : ''}\n    ${clean(x.e.payload.text).slice(0, 500)}`); };
const text = (from) => { const t = a.slice(from).join(' ').trim(); if (!t || t.length > 4000) die('text missing or longer than 4000 characters'); return t; };
const hub = async (path) => {
  const r = await fetch(cfg.hub + path, { signal: AbortSignal.timeout(8000), headers: { authorization: `Bearer ${readFileSync(`${ROOT}join-token`, 'utf8').trim()}`, ...signRequest(await getNodeIdentity(BBS), 'GET', path) } }).catch(() => die(`server not reachable: ${cfg.hub}`));
  return r.ok ? r.json() : die(r.status === 404 ? 'the hub runs an older version of Lore: update it first' : `server said ${r.status} ${clean(await r.text()).slice(0, 160)}`);
};
const roster = () => hub('/roster'), hubAccess = async () => Object.fromEntries(Object.entries(await hub('/access')).map(([k, v]) => [k, k === 'server' ? v : k === 'old' ? new Set(v) : new Map(v)]));
const machine = async (n, gone = false) => { // by name or id, among the current machines or (gone) the removed ones
  const out = (await hubAccess()).removed, all = (await roster()).filter((p) => p.nodeId !== self); for (const p of all) names[p.nodeId] ??= p.label; // the hub also knows machines that joined but never wrote anything
  if (/^[0-9a-f]{16}$/.test(n || '')) return all.find((p) => p.nodeId === n && out.has(n) === gone) || die(gone ? 'this machine was not removed' : 'no such machine (see: mesh status)'); // a full id is never read as a name
  const m = all.filter((p) => out.has(p.nodeId) === gone).map((p) => (gone ? { ...p, label: out.get(p.nodeId) } : p)).filter((p) => p.label === n || (/^[0-9a-f]{6,16}$/.test(n || '') && p.nodeId.startsWith(n)));
  return m.length === 1 ? m[0] : die(m.length ? `two machines have this name; use the id: ${m.map((p) => p.nodeId.slice(0, 8)).join(' or ')}` : gone ? 'no removed machine has this name' : 'no such machine (see: mesh status)');
};
// A question to the person at the terminal, never answered from a pipe.
const askPerson = (q, hidden) => {
  let tty; try { tty = openSync('/dev/tty', 'r+'); } catch { die('this needs a person at a terminal'); }
  const echo = (on) => hidden && spawnSync('stty', [on ? 'echo' : '-echo'], { stdio: [tty, 'ignore', 'ignore'] }).status; if (echo(false)) die('cannot hide the passphrase here; nothing done');
  const back = () => { echo(true); process.exit(1); }; process.on('SIGINT', back);
  try { writeSync(tty, q); const b = Buffer.alloc(1024); return b.subarray(0, readSync(tty, b)).toString().replace(/\r?\n$/, ''); } finally { echo(true); if (hidden) writeSync(tty, '\n'); process.off('SIGINT', back); }
};
const KEYFILE = `${ROOT}approver-key.json`, lock = (pass, salt) => scryptSync(pass, salt, 32, { N: 2 ** 17, r: 8, p: 1, maxmem: 2 ** 28 });
const pubOf = (pk) => createPublicKey(pk).export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
const unlock = (k, q) => { // the key in the file must be the one the passphrase opens: another program could have put a file there
  try { const d = createDecipheriv('aes-256-gcm', lock(askPerson(q, true), Buffer.from(k.salt, 'hex')), Buffer.from(k.iv, 'hex')); d.setAuthTag(Buffer.from(k.tag, 'hex')); const pk = createPrivateKey({ key: Buffer.concat([d.update(Buffer.from(k.data, 'hex')), d.final()]), format: 'der', type: 'pkcs8' }); if (pubOf(pk) === k.key) return pk; } catch {}
  die('wrong passphrase, or this key file is not yours (then: mesh approver-key new); nothing done');
};
const mustApprove = async () => { const x = await hubAccess(); if (!mayApprove(x, self)) die(`this machine is not an approver. Approvers: ${[x.server, ...x.approvers.keys()].map(who).join(', ')}`); return x; };
// What an approver adds to a yes or no: a signature only the passphrase can make. On the hub nothing.
const signed = (x, roomId, kind, re, detail) => {
  if (self === x.server) return {};
  const k = existsSync(KEYFILE) ? JSON.parse(readFileSync(KEYFILE, 'utf8')) : die('the approval key is missing on this machine: mesh approver-key');
  if (k.key !== x.approvers.get(self)) die('the hub knows another approval key for this machine. If you made a new one, run: mesh approver-key');
  const pk = unlock(k, 'Approval passphrase: ');
  return { approval: sign(null, Buffer.from(approval(x.server, self, roomId, kind, re, detail)), pk).toString('hex') };
};
const restart = () => { writeFileSync(`${ROOT}mesh.json`, JSON.stringify(cfg, null, 1)); if (spawnSync(`${ROOT}mesh`, ['_restart'], { stdio: 'ignore' }).status) console.log('(service not running; start it with the install line)'); };

if (cmd === 'status') {
  for (const p of (await roster()).filter((x) => !x.removed)) console.log((p.lastSeen && Date.now() - Date.parse(p.lastSeen) < 45000 ? 'ONLINE' : 'offline').padEnd(8), p.nodeId, p.label.padEnd(30), p.server ? 'server' : '');
  console.log(`rooms on this machine: ${Object.keys(cfg.rooms).join(', ')}`);
} else if (cmd === 'project') {
  if (!isProject(a[0])) die('usage: mesh project <name>   (small letters, digits, -)');
  const r = tool('federation_bbs_register', { roomLabel: `#project-${a[0]}` }); if (!r.roomId) die(`failed: ${JSON.stringify(r)}`);
  cfg.rooms[a[0]] = r.roomId;
  restart();
  if (isMember(await hubAccess(), self, r.roomId)) console.log(`joined project ${a[0]}`);
  else { await publish('company', { kind: 'member-request', project: a[0], room: r.roomId }); console.log(`asked to join ${a[0]}. Someone who may approve now runs:  mesh allow ${self} ${a[0]}`); }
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
  await publish(a[0], { kind, id, text: t }); console.log(`${id} sent to ${a[0]}${kind === 'question' ? '' : '; a human approver decides (mesh pending)'}`);
  if (kind === 'question') { // wait for answers; Ctrl-C is fine, they stay in `mesh log`
    const seen = new Set(), end = Date.now() + 120000; let last = 0;
    while (Date.now() < end && !(last && Date.now() - last > 20000)) { for (const e of rows(a[0])) if (e.payload?.kind === 'answer' && e.payload.id === id && !seen.has(e.envelopeId)) { seen.add(e.envelopeId); last = Date.now(); console.log(`\n[${who(e.origin)}]\n${String(e.payload.text).split('\n').map(clean).join('\n')}`); } await new Promise((r) => setTimeout(r, 500)); }
    if (!seen.size) console.log('no answer yet; look later with: mesh log');
  }
} else if (cmd === 'lesson-ref') {
  if (a.length !== 2 || !isProject(a[0]) || room(a[0]) !== roomOf(a[0])) die('usage: mesh lesson-ref <project> <L-xxxxxxxx>');
  const live = await hubAccess();
  try { console.log(JSON.stringify(lessonRef(rows(a[0]), live, self, a[0], a[1], acc()))); }
  catch (err) { die(err.message); }
} else if (cmd === 'lessons' || cmd === 'pending') {
  const l = list().filter((x) => cmd === 'lessons' || x.state === 'waiting'); for (const x of l) { show(x); if (cmd === 'pending') for (const e of rows(x.n)) if (e.payload?.kind === 'answer' && e.payload.re === x.e.envelopeId) console.log(`      ${who(e.origin)}: ${clean(e.payload.text)}`); }
  if (cmd === 'pending') for (const r of (await hubAccess()).asked.values()) { l.push(r); console.log(`${who(r.node)} (${r.node.slice(0, 6)}) wants to join project ${r.project}   ->  mesh allow ${r.node} ${r.project}`); }
  if (!l.length) console.log(cmd === 'pending' ? 'nothing is waiting for approval' : 'no lessons yet');
} else if (cmd === 'approve' || cmd === 'reject' || cmd === 'revoke') {
  const x = await mustApprove(), m = list().filter((x) => (x.e.payload.id === a[0] || x.e.envelopeId === a[0]) && (!a[1] || x.n === a[1])); if (m.length !== 1) die(m.length ? `more than one item has this id; add the project, or use the long id:\n${m.map((x) => `  mesh ${cmd} ${/^[\w:.-]+$/.test(x.e.envelopeId) ? x.e.envelopeId : '?'} ${x.n}   from ${who(x.e.origin)}: ${clean(x.e.payload.text).slice(0, 80)}`).join('\n')}` : 'no such item here (see: mesh pending). To decide in a project, use an approver machine that is in that project');
  const { e, decision, n } = m[0], kind = verdictKind(m[0], cmd === 'approve');
  console.log(`${decision ? 'Decision' : 'Lesson'} ${clean(e.payload.id)} in ${n}, from ${who(e.origin)}:\n\n${e.payload.text.split('\n').map(clean).join('\n')}\n`); // all of it: this is what gets signed
  if (self === x.server && askPerson(`${cmd} this? type yes: `).trim() !== 'yes') die('nothing done');
  if (self !== x.server) console.log(`To ${cmd} this, enter your passphrase.`);
  await publish(n, { kind, id: e.payload.id, re: e.envelopeId, ...signed(x, room(n), kind, e.envelopeId, digest(e.payload.text)) }); console.log(`${cmd}: ${a[0]}`);
} else if (cmd === 'allow' || cmd === 'deny') {
  if (!isProject(a[1])) die(`usage: mesh ${cmd} <machine> <project>`);
  if (cmd === 'allow' && !/^[0-9a-f]{16}$/.test(a[0])) die(`a machine chooses its own name, so access is given by id. Ask the person there for it: \`mesh project ${a[1]}\` on their machine prints the whole line.\nThen compare it with \`mesh pending\` and run: mesh allow <16-character id> ${a[1]}`);
  const x = await mustApprove(), m = await machine(a[0]), on = cmd === 'allow', id = roomOf(a[1]), k = member(m.nodeId, id);
  if (self !== x.server) console.log(`${on ? 'Let' : 'Remove'} ${m.label} (${m.nodeId}) ${on ? 'into' : 'from'} project ${a[1]}`);
  const mine = await publish('company', { kind: 'member', re: m.nodeId, project: a[1], room: id, on, after: step(x, on, m.nodeId, id), ...signed(x, id, 'member', m.nodeId, step(x, on, m.nodeId, id)) });
  let y = x; for (let i = 0; i < 20 && y.heads.get(k) === x.heads.get(k); i++) { await new Promise((r) => setTimeout(r, 500)); y = await hubAccess(); }
  if (y.heads.get(k) !== mine) die('the hub did not apply this: it is not reachable, or someone else decided about this machine at the same time. See: mesh members');
  console.log(`${m.label} (${m.nodeId.slice(0, 6)}) ${on ? 'can now use' : 'can no longer use'} project ${a[1]}`);
} else if (cmd === 'web') {
  const at = process.env.HUB_URL || cfg.hub, h = signRequest(await getNodeIdentity(BBS), 'GET', '/ui/login', at), url = `${at}/ui/login?node=${h['x-mesh-node']}&time=${h['x-mesh-time']}&sig=${h['x-mesh-sig']}`;
  console.log(`Open this in a browser on the same network. It works once, within 10 minutes, and shows what this machine may see:\n\n${url}\n`);
  if (process.platform === 'darwin') spawnSync('open', [url]);
} else if (cmd === 'members') {
  const by = new Map(); for (const m of (await hubAccess()).members.values()) by.set(m.project, [...(by.get(m.project) || []), who(m.node)]);
  for (const [p, l] of by) console.log(`${p.padEnd(20)}${l.join(', ')}`);
  if (!by.size) console.log('no project members yet (mesh allow <machine> <project>)');
} else if (cmd === 'approver-key') {
  let key; if (existsSync(KEYFILE) && a[0] !== 'new') { console.log('This machine has an approval key. To replace it: mesh approver-key new'); key = pubOf(unlock(JSON.parse(readFileSync(KEYFILE, 'utf8')), 'Approval passphrase: ')); }
  else {
    const pass = askPerson('New approval passphrase (12 characters or more): ', true); if (pass.length < 12) die('too short; nothing done'); if (askPerson('Again: ', true) !== pass) die('not the same; nothing done');
    const { privateKey } = generateKeyPairSync('ed25519'), salt = randomBytes(16), iv = randomBytes(12), c = createCipheriv('aes-256-gcm', lock(pass, salt), iv), data = Buffer.concat([c.update(privateKey.export({ format: 'der', type: 'pkcs8' })), c.final()]); key = pubOf(privateKey);
    rmSync(KEYFILE, { force: true }); writeFileSync(KEYFILE, JSON.stringify({ key, salt: salt.toString('hex'), iv: iv.toString('hex'), tag: c.getAuthTag().toString('hex'), data: data.toString('hex') }), { mode: 0o600, flag: 'wx' });
  }
  console.log(`Give this line to the hub's owner yourself (call or direct message), so they know the key is yours:\n\n  mesh approver ${self} ${key}\n`);
} else if (cmd === 'approver') {
  const x = await hubAccess(); if (!a[0]) { for (const o of [x.server, ...x.approvers.keys()]) console.log(who(o)); for (const o of x.old) if (!x.approvers.has(o)) console.log(`${who(o)}  (cannot approve any more until it has a key: run mesh approver-key there)`); process.exit(0); }
  if (self !== x.server) die('only the hub can change approvers');
  const off = a[0] === 'remove', m = await machine(a[off ? 1 : 0]), name = m.label;
  if (!off && !/^[0-9a-f]{64}$/.test(a[1] || '')) die(`usage: mesh approver <machine> <key>   (the person there runs: mesh approver-key)`);
  await publish('company', { kind: 'approver-key', id: name, re: m.nodeId, on: !off, ...(!off && { key: a[1] }) });
  if (off && x.old.has(m.nodeId)) await publish('company', { kind: 'approver', id: name, re: m.nodeId, on: false });
  console.log(`${name} ${off ? 'can no longer approve; what it approved waits for approval again' : 'can now approve'}`);
} else if (cmd === 'remove' || cmd === 'restore') {
  if (self !== st.server) die('only the hub can remove or restore a machine');
  const on = cmd === 'restore', m = await machine(a[0], on), x = await hubAccess(), let_in = [...x.members.values()].filter((p) => p.by === m.nodeId && p.node !== m.nodeId);
  if (!on && spawnSync(`${ROOT}mesh`, ['new-join-line'], { stdio: 'ignore' }).status !== 0) die('could not change the join line; nothing removed'); // first, so it cannot come back under a new identity
  await publish('company', { kind: 'machine', id: m.label, re: m.nodeId, on });
  if (!on && x.old.has(m.nodeId)) await publish('company', { kind: 'approver', id: m.label, re: m.nodeId, on: false }); // machines on an older version only know this message
  let now, ok = false; for (let i = 0; i < 20 && !ok; i++) { now = await roster(); ok = now.some((p) => p.nodeId === m.nodeId && !p.removed) === on; if (!ok) await new Promise((r) => setTimeout(r, 500)); }
  if (!ok) die('the hub has not applied this yet; check with: mesh status');
  if (on) console.log(`${m.label} may connect again. It has no projects and cannot approve until you allow that again.`);
  else {
    console.log(`${m.label} (${m.nodeId.slice(0, 6)}) is removed. What it already received stays on that machine.\nThe old join line no longer works; new one: mesh join-line   (connected machines are not affected)`);
    for (const p of let_in) console.log(`${m.label} had let ${who(p.node)} into project ${p.project}. If that was wrong: mesh deny ${p.node} ${p.project}`);
    console.log(`Still connected: ${now.filter((p) => !p.removed && !p.server).map((p) => `${clean(p.label)} (${p.nodeId.slice(0, 6)})`).join(', ') || 'no other machine'}. Remove any you do not know: a machine that had the old line could have joined twice.`);
  }
} else if (cmd === 'recall') {
  const q = a.join(' ') || die('usage: mesh recall <question>');
  const ok = new Set(list().filter((x) => x.state === 'active').map((x) => `${x.n} ${x.e.envelopeId}`)); // only what is approved now
  const hits = Object.keys(cfg.rooms).flatMap((n) => (tool('memory_search', { query: q, namespace: n, limit: 5 }).results || []).filter((h) => ok.has(`${n} ${h.key}`)).map((h) => ({ ...h, n }))).sort((x, y) => (y.similarity ?? 0) - (x.similarity ?? 0));
  const full = new Map(all().map((e) => [`${e.n} ${e.envelopeId}`, e])); // Ruflo's search shortens the value; the room log has the full text
  for (const h of hits.slice(0, 5)) { const e = full.get(`${h.n} ${h.key}`); console.log((h.similarity ?? 0).toFixed(2), h.n.padEnd(12), (e ? who(e.origin) : '').padEnd(18), clean(e?.p.text ?? h.value)); } if (!hits.length) console.log('nothing found');
} else if (cmd === 'log') {
  for (const e of all().filter((e) => e.p.kind).slice(-30)) console.log(e.timestamp.slice(11, 19), e.n.padEnd(12), who(e.origin).padEnd(20), clean(e.p.kind).padEnd(18), clean(e.p.id).padEnd(16), clean(e.p.text).slice(0, 100));
}
