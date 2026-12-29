// Starts a real hub on loopback with throwaway keys and checks who may read, write, join and sign in.
// Needs the pinned Ruflo tooling: TOOLING=/path/to/tooling (default: ~/ruflo-mesh/tooling).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

const ROOT = mkdtempSync(join(tmpdir(), 'hub-test-')), PORT = 47000 + (process.pid % 700), H = `http://127.0.0.1:${PORT}`;
cpSync(new URL('../mesh/bundle/control', import.meta.url), join(ROOT, 'control'), { recursive: true });
symlinkSync(process.env.TOOLING || join(homedir(), 'ruflo-mesh/tooling'), join(ROOT, 'tooling'));
const { getNodeIdentity, signEnvelope } = await import(join(ROOT, 'tooling/node_modules/@claude-flow/cli/dist/src/mcp-tools/agentbbs-federation.js'));
const { signRequest } = await import(join(ROOT, 'control/shared.mjs'));
const TOKEN = randomBytes(16).toString('hex'), COMPANY = 'company-cce0b9cb', ROOM = 'project-shop-1d332279', id = {}, seq = {};
let hub;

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
const signIn = async (as) => {
  const h = signRequest(id[as], 'GET', '/ui/login'), link = `/ui/login?node=${h['x-mesh-node']}&time=${h['x-mesh-time']}&sig=${h['x-mesh-sig']}`, r = await call(link);
  return { link, status: r.status, cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
};

before(async () => {
  for (const n of ['server', 'ali', 'eve']) id[n] = await getNodeIdentity(join(ROOT, n));
  writeFileSync(join(ROOT, 'join-token'), TOKEN); writeFileSync(join(ROOT, 'server-node'), id.server.nodeId);
  hub = spawn(process.execPath, [join(ROOT, 'control/hub.mjs')], { env: { PATH: process.env.PATH, HUB_HOST: '127.0.0.1', HUB_PORT: String(PORT) }, stdio: ['ignore', 'ignore', 'inherit'] });
  for (let i = 0; i < 100; i++) { if (await fetch(H).then(() => 1, () => 0)) break; await new Promise((r) => setTimeout(r, 50)); }
  for (const n of Object.keys(id)) assert.equal((await call('/join', { as: n, body: { nodeId: id[n].nodeId, publicKey: id[n].publicKey, label: n } })).status, 200);
  assert.equal((await push('server', COMPANY, member('ali', true))).status, 200);
  assert.equal((await push('ali', ROOM, { kind: 'question', id: 'Q-1', text: 'SECRET <script>' })).status, 200);
});
after(() => { hub?.kill(); rmSync(ROOT, { recursive: true, force: true }); });

test('a machine that was let in can read', async () => { const r = await call(POLL, { as: 'ali' }); assert.equal(r.status, 200); assert.match(r.text, /SECRET/); });
test('a wrong join password opens nothing', async () => assert.equal((await call('/roster', { headers: { authorization: 'Bearer no' } })).status, 401));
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
  const ali = await signIn('ali'), eve = await signIn('eve'), room = `/ui/api/room?room=${ROOM}`;
  assert.equal(ali.status, 302); assert.equal((await call(ali.link)).status, 403);
  assert.equal((await call('/ui')).status, 401);
  assert.match((await call(room, { headers: { cookie: ali.cookie } })).text, /SECRET/);
  assert.equal((await call(room, { headers: { cookie: eve.cookie } })).status, 403);
  assert.doesNotMatch((await call('/ui/api/overview', { headers: { cookie: eve.cookie } })).text, new RegExp(ROOM));
  assert.equal((await call('/ui', { headers: { cookie: ali.cookie }, body: {} })).status, 405);
});
test('a removed machine is out at once, on the web screen too', async () => {
  const { cookie } = await signIn('ali');
  assert.equal((await push('server', COMPANY, member('ali', false))).status, 200);
  assert.equal((await call(POLL, { as: 'ali' })).status, 403);
  assert.equal((await call(`/ui/api/room?room=${ROOM}`, { headers: { cookie } })).status, 403);
});
