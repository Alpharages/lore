// Starts a real hub on loopback with throwaway keys and checks who may read, write, join and sign in.
// Needs the pinned Ruflo tooling: TOOLING=/path/to/tooling (default: ~/ruflo-mesh/tooling).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { chmodSync, cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';

const ROOT = mkdtempSync(join(tmpdir(), 'hub-test-')), PORT = 47000 + (process.pid % 700), H = `http://127.0.0.1:${PORT}`;
cpSync(new URL('../mesh/bundle/control', import.meta.url), join(ROOT, 'control'), { recursive: true });
symlinkSync(process.env.TOOLING || join(homedir(), 'ruflo-mesh/tooling'), join(ROOT, 'tooling'));
const { getNodeIdentity, signEnvelope } = await import(join(ROOT, 'tooling/node_modules/@claude-flow/cli/dist/src/mcp-tools/agentbbs-federation.js'));
const { signRequest, access, items, approval, digest, isMember, mayApprove, membersBefore, roomOf, step, mayReject, checkRequest } = await import(join(ROOT, 'control/shared.mjs'));
const TOKEN = randomBytes(16).toString('hex'), COMPANY = 'company-cce0b9cb', ROOM = 'project-shop-1d332279', id = {}, seq = {};
let hub;
const pair = () => { const k = generateKeyPairSync('ed25519'); return { pub: k.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex'), sign: (d) => sign(null, Buffer.from(d), k.privateKey).toString('hex') }; }, KEY = pair();

const call = async (path, { as, body, headers } = {}) => {
  const raw = body && JSON.stringify(body), method = raw ? 'POST' : 'GET';
  const r = await fetch(H + path, { method, body: raw, redirect: 'manual', headers: { authorization: `Bearer ${TOKEN}`, ...(as && signRequest(id[as], method, path, raw)), ...headers } });
  return { status: r.status, text: await r.text(), headers: r.headers };
};
const push = async (as, room, payload, from = as) => {
  const e = await signEnvelope(join(ROOT, from), { envelopeId: randomBytes(12).toString('base64url'), roomId: room, seq: (seq[from] = (seq[from] || 0) + 1), msgType: 'task-result', payload, timestamp: new Date().toISOString(), hops: 0 });
  return call(`/rooms/${room}/push`, { as, body: { envelopes: [e] } });
};
const member = (who, on) => ({ kind: 'member', re: id[who].nodeId, room: ROOM, project: 'shop', on });
const POLL = `/rooms/${ROOM}/poll?wait=0&since=%7B%7D`;
const signIn = async (as, at = H) => {
  const h = signRequest(id[as], 'GET', '/ui/login', at), link = `/ui/login?node=${h['x-mesh-node']}&time=${h['x-mesh-time']}&sig=${h['x-mesh-sig']}`, r = await call(link);
  return { link, status: r.status, cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
};

before(async () => {
  for (const n of ['server', 'ali', 'eve']) id[n] = await getNodeIdentity(join(ROOT, n));
  cpSync(join(ROOT, 'server'), join(ROOT, 'project/.agentbbs'), { recursive: true });
  writeFileSync(join(ROOT, 'join-token'), TOKEN); writeFileSync(join(ROOT, 'server-node'), id.server.nodeId);
  hub = spawn(process.execPath, [join(ROOT, 'control/hub.mjs')], { env: { PATH: process.env.PATH, HUB_HOST: '127.0.0.1', HUB_PORT: String(PORT) }, stdio: ['ignore', 'ignore', 'inherit'] });
  for (let i = 0; i < 100; i++) { if (await fetch(H).then(() => 1, () => 0)) break; await new Promise((r) => setTimeout(r, 50)); }
  for (const n of Object.keys(id)) assert.equal((await call('/join', { as: n, body: { nodeId: id[n].nodeId, publicKey: id[n].publicKey, label: n } })).status, 200);
  assert.equal((await push('server', COMPANY, member('ali', true))).status, 200);
  assert.equal((await push('ali', ROOM, { kind: 'question', id: 'Q-1', text: 'SECRET <script>' })).status, 200);
});
after(() => { hub?.kill(); rmSync(ROOT, { recursive: true, force: true }); });

test('the CLI fingerprints a local candidate through the hub membership check', async () => {
  const { publish } = await import(join(ROOT, 'control/publish.mjs'));
  writeFileSync(join(ROOT, 'mesh.json'), JSON.stringify({ hub: H, rooms: { company: COMPANY, shop: ROOM } }));
  writeFileSync(join(ROOT, 'inbox-state.json'), JSON.stringify({ server: id.server.nodeId }));
  const text = 'Check existing paths first.', ref = 'L-1234abcd';
  await publish(join(ROOT, 'project/.agentbbs'), ROOM, { kind: 'lesson', id: ref, text });
  const out = execFileSync(process.execPath, [join(ROOT, 'control/cli.mjs'), 'lesson-ref', 'shop', ref], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(out), { format: 'lore.candidate.v1', project: 'shop', id: ref, sha256: digest(text) });
});

test('a machine that was let in can read', async () => { const r = await call(POLL, { as: 'ali' }); assert.equal(r.status, 200); assert.match(r.text, /SECRET/); });
test('a wrong join password opens nothing', async () => assert.equal((await call('/roster', { headers: { authorization: 'Bearer no' } })).status, 401));
test('the hub proves who it is, for this request only', async () => {
  const raw = JSON.stringify({ nodeId: id.ali.nodeId, publicKey: id.ali.publicKey, label: 'ali' }), h = signRequest(id.ali, 'POST', '/join', raw), r = await fetch(`${H}/join`, { method: 'POST', body: raw, headers: { authorization: `Bearer ${TOKEN}`, ...h } }), got = Object.fromEntries(r.headers);
  assert.equal(r.status, 200); assert(checkRequest(id.server.publicKey, got, 'HUB', h['x-mesh-sig'], H)); assert(!checkRequest(id.eve.publicKey, got, 'HUB', h['x-mesh-sig'], H)); assert(!checkRequest(id.server.publicKey, got, 'HUB', 'f'.repeat(128), H)); assert(!checkRequest(id.server.publicKey, {}, 'HUB', h['x-mesh-sig'])); assert.equal(got['x-mesh-hub'], H); assert(!checkRequest(id.server.publicKey, got, 'HUB', h['x-mesh-sig'], 'http://other'));
});
test('the hub does not store a no from a machine that may not decide', async () => {
  const send = async (as, payload) => JSON.parse((await push(as, COMPANY, payload)).text).merged, lesson = { kind: 'lesson', id: 'L-0000000a', text: 'x' };
  assert.equal(await send('eve', lesson), 1); const { envelopes } = JSON.parse((await call(`/rooms/${COMPANY}/poll?wait=0&since=%7B%7D`, { as: 'eve' })).text), re = envelopes.find((e) => e.payload.id === lesson.id).envelopeId;
  assert.equal(await send('eve', { kind: 'lesson-revoke', re }), 0); assert.equal(await send('server', { kind: 'lesson-revoke', re: 'unknown-one' }), 0); assert.equal(await send('server', { kind: 'lesson-revoke', re }), 1);
});
test('the hub serves no code', async () => { for (const p of [`/i/${TOKEN}`, '/bundle.tgz', '/install.sh']) assert.equal((await call(p)).status, 404); });
test('the join password alone opens no project', async () => assert.equal((await call(POLL)).status, 403));
test('a joined machine without access cannot read, write or see marks', async () => {
  assert.equal((await call(POLL, { as: 'eve' })).status, 403);
  assert.equal((await call(`/rooms/${ROOM}/marks`, { as: 'eve' })).status, 403);
  assert.equal((await push('eve', ROOM, { kind: 'question', id: 'Q-2', text: 'x' })).status, 403);
});
test('nobody can pose as another machine', async () => {
  const h = signRequest(id.eve, 'GET', POLL);
  assert.equal((await call(POLL, { headers: { ...h, 'x-mesh-node': id.ali.nodeId } })).status, 403);
  assert.equal((await call(POLL, { headers: signRequest(id.ali, 'GET', '/roster') })).status, 403);
  assert.equal((await call(POLL, { headers: { ...signRequest(id.ali, 'GET', POLL), 'x-mesh-time': String(Date.now() - 3600e3) } })).status, 403);
  assert.equal((await call('/join', { as: 'eve', body: { nodeId: id.ali.nodeId, publicKey: id.ali.publicKey, label: 'x' } })).status, 403);
});
test('a machine cannot let itself in', async () => {
  assert.equal((await push('eve', COMPANY, member('eve', true), 'server')).status, 403); // someone else's message
  assert.equal((await push('eve', COMPANY, member('eve', true))).status, 200); // its own is stored, but does not count
  assert.equal((await call(POLL, { as: 'eve' })).status, 403);
});
test('web screen: one-use link, own projects only, read only', async () => {
  assert.equal((await signIn('ali', 'http://other')).status, 403); // a link made for another hub
  const ali = await signIn('ali'), eve = await signIn('eve'), room = `/ui/api/room?room=${ROOM}`;
  assert.equal(ali.status, 302); assert.equal((await call(ali.link)).status, 403);
  assert.equal((await call('/ui')).status, 401);
  assert.match((await call(room, { headers: { cookie: ali.cookie } })).text, /SECRET/);
  assert.equal((await call(room, { headers: { cookie: eve.cookie } })).status, 403);
  assert.doesNotMatch((await call('/ui/api/overview', { headers: { cookie: eve.cookie } })).text, new RegExp(ROOM));
  assert.equal((await call('/ui', { headers: { cookie: ali.cookie }, body: {} })).status, 405);
});
test('a machine that lost a project is out of it at once, on the web screen too', async () => {
  const { cookie } = await signIn('ali');
  assert.equal((await push('server', COMPANY, member('ali', false))).status, 200);
  assert.equal((await call(POLL, { as: 'ali' })).status, 403);
  assert.equal((await call(`/ui/api/room?room=${ROOM}`, { headers: { cookie } })).status, 403);
});
test('a new join line stops the old one, but not the machines already in', async () => {
  const fresh = randomBytes(16).toString('hex'), eve = { as: 'eve', body: { nodeId: id.eve.nodeId, publicKey: id.eve.publicKey, label: 'eve' } }, co = `/rooms/${COMPANY}/marks`;
  id.new = await getNodeIdentity(join(ROOT, 'new')); const body = { nodeId: id.new.nodeId, publicKey: id.new.publicKey, label: 'new' };
  writeFileSync(join(ROOT, 'join-token'), fresh);
  assert.equal((await call('/join', { as: 'new', body })).status, 401);
  assert.equal((await call('/roster')).status, 401);
  assert.equal((await call('/roster', { headers: { 'x-mesh-node': id.eve.nodeId } })).status, 403); // a name without a signature
  assert.equal((await call('/join', { as: 'eve', body })).status, 403); // a joined machine cannot bring in another one
  for (const [path, o] of [['/join', eve], ['/roster', { as: 'eve' }], [co, { as: 'eve' }]]) assert.equal((await call(path, o)).status, 200);
  assert.equal((await call('/join', { as: 'new', body, headers: { authorization: `Bearer ${fresh}` } })).status, 200);
});
test('a removed machine is shut out; restored, it starts without rights', async () => {
  const co = `/rooms/${COMPANY}/marks`, set = (from, on) => push(from, COMPANY, { kind: 'machine', re: id.ali.nodeId, on }), join_ = () => call('/join', { as: 'ali', body: { nodeId: id.ali.nodeId, publicKey: id.ali.publicKey, label: 'ali' } });
  await push('server', COMPANY, member('ali', true)); await push('server', COMPANY, { kind: 'approver-key', re: id.ali.nodeId, key: KEY.pub, on: true });
  const { cookie } = await signIn('ali');
  await set('eve', false); assert.equal((await call(POLL, { as: 'ali' })).status, 200); // only the hub can remove
  const waiting = call(`/rooms/${ROOM}/poll?wait=1&since=${encodeURIComponent(JSON.stringify({ [id.ali.nodeId]: 1e9 }))}`, { as: 'ali' });
  await set('server', false);
  for (const path of [POLL, co, '/roster']) assert.equal((await call(path, { as: 'ali' })).status, 403);
  assert.equal((await join_()).status, 403); assert.equal((await push('ali', COMPANY, { kind: 'question', id: 'Q-9', text: 'x' })).status, 403);
  assert.equal((await call('/ui/api/overview', { headers: { cookie } })).status, 401); assert.equal((await signIn('ali')).status, 403);
  assert.equal(JSON.parse((await call('/roster', { as: 'server' })).text).find((p) => p.nodeId === id.ali.nodeId).removed, true); // listed, so its old messages can still be checked
  await set('server', true);
  assert.equal((await join_()).status, 200); assert.equal((await call(co, { as: 'ali' })).status, 200); assert.equal((await call(POLL, { as: 'ali' })).status, 403);
  await push('ali', COMPANY, member('ali', true)); assert.equal((await call(POLL, { as: 'ali' })).status, 403); // no longer an approver
  assert.equal((await waiting).status, 403);
});
test('a wild message number is refused: it would block the numbers after it', async () => {
  const at = seq.eve; seq.eve = 2 ** 53 - 10; assert.equal((await push('eve', COMPANY, { kind: 'question', id: 'Q-7', text: 'x' })).status, 422); seq.eve = at;
});
test('one bad message cannot stop the hub, and none gets in', async () => {
  const bad = async (change) => { const e = await signEnvelope(join(ROOT, 'eve'), { envelopeId: randomBytes(12).toString('base64url'), roomId: COMPANY, seq: ++seq.eve, msgType: 'task-result', payload: { kind: 'question' }, timestamp: new Date().toISOString(), hops: 0, ...change }); return (await call(`/rooms/${COMPANY}/push`, { as: 'eve', body: { envelopes: [{ ...e, ...change }] } })).status; };
  for (const c of [{ hops: 3 }, { hops: undefined }, { payload: { text: 'x'.repeat(65500) } }, { timestamp: { toString: 1, valueOf: 1 } }, { timestamp: 'x' }, { payload: null }, { envelopeId: '$(id)' }, { envelopeId: '-' }, { payload: { kind: 'question', id: 'x'.repeat(500) } }, { payload: { kind: 'lesson', id: {} } }, { payload: { kind: 'answer', text: { toString: 1 } } }]) assert.equal(await bad(c), 422, JSON.stringify(c));
  assert.equal((await push('eve', COMPANY, { kind: 'member-request', room: ROOM, project: { toString: 1, valueOf: 1 } })).status, 200);
  assert.equal((await call('/roster', { as: 'eve' })).status, 200); assert.equal((await call('/access', { as: 'eve' })).status, 200); assert.equal((await call('/access')).status, 401);
});
test('a message is numbered after every other one, also when many low numbers follow', async () => {
  const { publish } = await import(join(ROOT, 'control/publish.mjs')), dir = join(ROOT, 'server'), file = join(dir, `room-${ROOM}.jsonl`);
  writeFileSync(file, [9000, ...Array(1500).fill(3)].map((n, i) => JSON.stringify({ envelopeId: `low-${i}-xxxxx`, roomId: ROOM, seq: n, payload: { text: 'x'.repeat(50) }, timestamp: new Date().toISOString() })).join('\n') + '\n');
  const env = await publish(dir, ROOM, { kind: 'question', id: 'Q-5', text: 'x' }), last = JSON.parse(readFileSync(file, 'utf8').trim().split('\n').at(-1));
  assert.equal(last.envelopeId, env); assert.equal(last.seq, 9001); assert.equal((await call(`/rooms/${ROOM}/push`, { as: 'server', body: { envelopes: [last] } })).status, 200);
});
test('messages written at the same moment, also by other processes, get different numbers', async () => {
  const mod = join(ROOT, 'control/publish.mjs'), dir = join(ROOT, 'eve'), room = 'project-race-00000000', { publish } = await import(mod);
  const worker = join(ROOT, 'publish-race-worker.mjs');
  writeFileSync(worker, "const [mod, dir, room] = process.argv.slice(2);\nconst { publish } = await import(mod);\nawait Promise.all(Array.from({ length: 10 }, () => publish(dir, room, { kind: 'question' })));\n");
  const others = [1, 2, 3].map(() => new Promise((ok) => spawn(process.execPath, [worker, mod, dir, room], { stdio: 'inherit' }).on('exit', ok)));
  await Promise.all(Array.from({ length: 10 }, () => publish(dir, room, { kind: 'question' }))); assert.deepEqual(await Promise.all(others), [0, 0, 0]);
  const seqs = readFileSync(join(dir, `room-${room}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l).seq); assert.equal(seqs.length, 40); assert.equal(new Set(seqs).size, 40);
});
test('a message the hub could not store is not called bad, so the sender tries again', async () => {
  const file = join(ROOT, `hub-state/room-${COMPANY}.jsonl`), e = await signEnvelope(join(ROOT, 'eve'), { envelopeId: randomBytes(12).toString('base64url'), roomId: COMPANY, seq: ++seq.eve, msgType: 'task-result', payload: { kind: 'question', text: 'x' }, timestamp: new Date().toISOString(), hops: 0 });
  const send = async () => (await call(`/rooms/${COMPANY}/push`, { as: 'eve', body: { envelopes: [e] } })).status;
  chmodSync(file, 0o400); try { assert.equal(await send(), 500); } finally { chmodSync(file, 0o600); } assert.equal(await send(), 200);
});
// The rules themselves, on made-up logs.
let n = 0; const S = 'hub0', R = roomOf('p'), row = (origin, payload, envelopeId = `e${++n}`) => ({ origin, payload, envelopeId, roomId: R, timestamp: '2026-12-29T00:00:00Z' });
const reg = (on = true) => row(S, { kind: 'approver-key', re: 'ann', on, key: KEY.pub }), owner = (on) => row(S, { kind: 'member', re: 'bob', room: R, project: 'p', on });
const vote = (on, seen, k = KEY, re = 'bob') => row('ann', { kind: 'member', re, room: R, project: 'p', on, approval: k.sign(approval(S, 'ann', R, 'member', re, step(access(seen, S), on, re, R))) });
const inIt = (...rows) => isMember(access(rows, S), 'bob', R);
test('an approver needs the second key, for this action, target and hub', () => {
  const r = reg(), yes = vote(true, [r]);
  assert(inIt(r, yes)); assert(!inIt(yes)); assert(!inIt(r, vote(true, [r], pair())));
  const change = (p, v = yes) => ({ ...v, payload: { ...v.payload, ...p } });
  assert(!inIt(r, change({ approval: undefined }))); assert(!inIt(r, change({ re: 'bob' }, vote(true, [r], KEY, 'eve')))); assert(!inIt(r, change({ on: true }, vote(false, [r]))));
  assert(!inIt(row('ann', { kind: 'approver-key', re: 'ann', on: true, key: KEY.pub }), yes)); // cannot register itself
  assert(!inIt(r, change({ room: 'project-p-00000000' })));
});
test('a delayed or copied yes never overrules a newer decision', () => {
  const r = reg(), yes = vote(true, [r]), no = vote(false, [r, yes]), copy = { ...yes, envelopeId: 'copy' };
  assert(!inIt(r, yes, no, copy)); assert(!inIt(r, owner(false), yes)); assert(!inIt(r, yes, owner(false), copy));
  const gone = row(S, { kind: 'machine', re: 'bob', on: false }), back = row(S, { kind: 'machine', re: 'bob', on: true });
  assert(!inIt(r, gone, back, yes)); assert(!inIt(r, yes, gone, back, copy)); assert(!inIt(r, yes, gone)); assert(inIt(r, yes, gone, back, vote(true, [r, yes, gone, back])));
  assert(inIt(r, yes, no, vote(true, [r, yes, no])));
});
test('removing an approver opens nothing it had closed, and closes nothing', () => {
  const r = reg(), open = owner(true);
  assert(!inIt(r, open, vote(false, [r, open]), reg(false))); assert(inIt(r, vote(true, [r]), reg(false))); assert(!inIt(r, reg(false), vote(true, [r])));
});
test('project access from before the second key stays as it was; after that a node key decides nothing', () => {
  const old = row(S, { kind: 'approver', re: 'ann', on: true }), off = row(S, { kind: 'approver', re: 'ann', on: false }), un = (on) => row('ann', { kind: 'member', re: 'bob', room: R, project: 'p', on });
  const after = (early, ...later) => isMember(access([...early, ...later], S, { rows: early.length, members: membersBefore(early, S) }), 'bob', R);
  assert(after([old, un(true)])); assert(!after([old, owner(true), un(false)])); assert(!after([un(true)])); assert(!after([old, un(true), off])); // the last one: as before, a removed approver's yes no longer counts
  assert(!after([old], un(true))); assert(after([old, owner(true)], un(false))); assert(!after([old, un(true)], owner(false))); assert(!after([]));
  const r = reg(), seen = [old, un(true), r]; assert(!after([old, un(true)], r, row('ann', vote(false, seen).payload)) );
});
test('broken or foreign rows do not break the rules', () => {
  const odd = { toString: 1, valueOf: 1 };
  for (const p of [null, 'x', { kind: 'member', re: {}, room: R, on: true }, { kind: 'member', re: 'bob', room: odd, project: odd, on: true }, { kind: 'approver-key', re: 1 }, { kind: 'machine', re: 'x', id: odd }, { kind: 'member-request', room: {} }, { kind: 'lesson', id: odd, text: 'x' }, { kind: 'member-request', room: R, project: odd }]) for (const o of [S, 'eve']) assert(!inIt(row(o, p)));
  assert.equal(items([row('eve', { kind: 'lesson', id: odd, text: 'x' })], access([], S)).length, 0); assert(!mayApprove(access([], undefined), 'ann')); assert.equal(access([row('eve', { kind: 'member-request', room: 'project-$(id)-00000000', project: '$(id)' })], S).asked.size, 0);
});
test('a machine can ask again after a no or a restore', () => {
  const ask = () => row('bob', { kind: 'member-request', room: R, project: 'p' }), count = (...r) => access(r, S).asked.size;
  assert.equal(count(ask()), 1); assert.equal(count(ask(), owner(false)), 0); assert.equal(count(ask(), owner(false), ask()), 1);
  assert.equal(count(ask(), row(S, { kind: 'machine', re: 'bob', on: false })), 0);
});
test('a delayed yes of the hub does not overrule a newer no; its no always counts', () => {
  const r = reg(), at = (on, ...seen) => { const o = owner(on); return { ...o, payload: { ...o.payload, after: step(access(seen, S), on, 'bob', R) } }; };
  const late = at(true, r); assert(inIt(r, late)); assert(!inIt(r, vote(false, [r]), late)); assert(!inIt(r, vote(true, [r]), at(false, r))); assert(inIt(r, owner(true)));
});
test('what an approver rejected stays rejected without them; what they approved waits again', () => {
  const d = row('bob', { kind: 'decision-proposal', id: 'D-00000001', text: 't' }), say = (kind, k = KEY) => row('ann', { kind, re: d.envelopeId, approval: k.sign(approval(S, 'ann', R, kind, d.envelopeId, digest('t'))) }), yes = row(S, { kind: 'decision-approved', re: d.envelopeId });
  const state = (acc, ...r) => items([d, ...r], access(acc, S))[0].state, no = say('decision-rejected'), k2 = row(S, { kind: 'approver-key', re: 'ann', on: true, key: pair().pub }), gone = row(S, { kind: 'machine', re: 'ann', on: false });
  for (const later of [[], [reg(false)], [k2], [gone]]) assert.equal(state([reg(), ...later], yes, no), 'rejected');
  assert.equal(state([reg()], say('decision-approved')), 'active'); assert.equal(state([reg(), reg(false)], say('decision-approved')), 'waiting'); assert.equal(state([reg()], yes, say('decision-rejected', pair())), 'active');
  const may = (acc, e) => mayReject(access(acc, S), e, d); assert(may([reg()], no)); assert(!may([reg(), reg(false)], no)); assert(!may([row(S, { kind: 'approver', re: 'ann', on: true })], row('ann', { kind: 'decision-rejected', re: d.envelopeId }))); assert(may([], yes));
});
test('every lesson waits for a person; a no is final; the text is part of the yes', () => {
  const lesson = row('bob', { kind: 'lesson', id: 'L-00000001', text: 'use tabs' }, 'les'), old = row(S, { kind: 'approver', re: 'ann', on: true });
  const say = (kind, text = 'use tabs') => row('ann', { kind, re: 'les', approval: KEY.sign(approval(S, 'ann', R, kind, 'les', digest(text))) }), plain = (o, kind) => row(o, { kind, re: 'les' });
  const under = (acc, ...r) => items([lesson, ...r], access(acc, S))[0].state, state = (...r) => under([reg()], ...r);
  assert.equal(state(), 'waiting'); assert.equal(state(say('lesson-approve')), 'active'); assert.equal(state(say('lesson-approve', 'other text')), 'waiting');
  assert.equal(state(plain('ann', 'lesson-approve')), 'waiting'); assert.equal(state(plain('bob', 'lesson-approve')), 'waiting'); assert.equal(state(say('decision-approved')), 'waiting');
  assert.equal(state(say('lesson-revoke'), say('lesson-approve')), 'rejected'); assert.equal(state(plain(S, 'lesson-approve')), 'active');
  assert.equal(under([old], plain(S, 'lesson-approve'), plain('ann', 'lesson-revoke')), 'rejected'); // a no from before the second key is kept
  assert.equal(items([row('bob', { kind: 'lesson', id: 'L-$(id)', text: 'x' })], access([], S)).length, 0);
});
