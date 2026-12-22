// Ruflo mesh hub (ADR-003): relay for signed Ruflo room envelopes. Macs only make OUTBOUND calls to it.
// Verification/merge is Ruflo's own code; the hub cannot forge a message because it holds no node's private key.
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isMember, checkRequest } from './shared.mjs';
import { makeUi } from './ui.mjs';
import { mergeEnvelopes, addPeer, readPeers, readEnvelopes, parseSinceCursor, validateRoomId, safeEqual }
  from '../tooling/node_modules/@claude-flow/cli/dist/src/mcp-tools/agentbbs-federation.js';

const ROOT = new URL('..', import.meta.url).pathname, STATE = `${ROOT}hub-state`;
const HOST = process.env.HUB_HOST, PORT = +(process.env.HUB_PORT || 47800), PUBLIC = process.env.HUB_URL || `http://${HOST}:${PORT}`; // HUB_URL: the address others use, when it differs (Docker)
const TOKEN = readFileSync(`${ROOT}join-token`, 'utf8').trim();
if (!HOST || TOKEN.length < 24) throw new Error('HUB_HOST and a join-token are required');
const MAX_BODY = 8 * 1024 * 1024, MAX_BATCH = 500;
const SERVER = readFileSync(`${ROOT}server-node`, 'utf8').trim(); // the only node whose lesson approvals count
const waiters = new Set(), online = new Map();
let lock = Promise.resolve(); // one merge at a time: two merges could append the same envelope twice
const serial = (fn) => (lock = lock.then(fn, fn));

const marks = (rows) => { const m = {}; for (const e of rows) m[e.origin || ''] = Math.max(m[e.origin || ''] ?? 0, +e.seq || 0); return m; };
const roster = () => readPeers(STATE).map(({ nodeId, publicKey, label }) => ({ nodeId, publicKey, label, server: nodeId === SERVER, lastSeen: online.get(nodeId) || null }));
const body = async (req) => { const c = []; let n = 0; for await (const b of req) { if ((n += b.length) > MAX_BODY) throw new Error('body too large'); c.push(b); } return Buffer.concat(c).toString(); };
const COMPANY = 'company-cce0b9cb'; // Ruflo's id for #company, the same everywhere
const allowed = (node, room) => room === COMPANY || isMember(readEnvelopes(STATE, COMPANY), SERVER, node, room);
const ui = makeUi({ state: STATE, company: COMPANY, server: SERVER, readPeers, readEnvelopes, online });

createServer(async (req, res) => {
  const send = (code, v, type = 'application/json') => { if (!res.writableEnded && !res.destroyed) { res.writeHead(code, { 'content-type': type }); res.end(type === 'application/json' ? JSON.stringify(v) : v); } };
  try {
    const u = new URL(req.url, 'http://hub'), p = u.pathname.split('/').filter(Boolean);
    if (p[0] === 'ui') return ui(req, res, u);
    const auth = (req.headers.authorization || '').replace(/^Bearer /, '');
    if (!safeEqual(p[0] === 'i' ? p[1] || '' : auth, TOKEN)) return send(401, { error: 'bad token' });
    if (req.method === 'GET' && p[0] === 'i') return send(200, readFileSync(`${ROOT}install.sh`, 'utf8').replace('__HUB__', PUBLIC).replace('__TOKEN__', TOKEN), 'text/plain');
    if (req.method === 'GET' && p[0] === 'bundle.tgz') return send(200, readFileSync(`${ROOT}bundle.tgz`), 'application/gzip');
    if (req.method === 'GET' && p[0] === 'roster') return send(200, roster());
    if (req.method === 'POST' && p[0] === 'join') {
      const raw = await body(req), { nodeId, publicKey, label } = JSON.parse(raw);
      if (createHash('sha256').update(`agentbbs:node:${publicKey}`).digest('hex').slice(0, 16) !== nodeId) return send(400, { error: 'nodeId does not match publicKey' });
      if (!checkRequest(publicKey, req.headers, 'POST', req.url, raw)) return send(403, { error: 'not signed by this machine: run `mesh update` there, or correct its clock' });
      addPeer(STATE, { nodeId, publicKey, url: PUBLIC, label: String(label || 'mac').toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 30) });
      return send(200, roster());
    }
    if (p[0] === 'rooms' && p[2]) {
      const room = validateRoomId(p[1]), raw = req.method === 'POST' ? await body(req) : '', caller = String(req.headers['x-mesh-node'] || '');
      if (!checkRequest(readPeers(STATE).find((x) => x.nodeId === caller)?.publicKey, req.headers, req.method, req.url, raw)) return send(403, { error: 'not signed by a joined machine: run `mesh update` there, or correct its clock' });
      if (!allowed(caller, room)) return send(403, { error: 'no access to this project' });
      if (req.method === 'POST' && p[2] === 'push') {
        const { envelopes } = JSON.parse(raw);
        if (!Array.isArray(envelopes) || envelopes.length > MAX_BATCH) return send(400, { error: 'bad batch' });
        if (envelopes.some((e) => e?.origin !== caller)) return send(403, { error: 'a machine sends only its own messages' });
        const r = await serial(() => mergeEnvelopes(STATE, room, envelopes, '', { peerNodeId: '', pinned: new Map(readPeers(STATE).map((x) => [x.nodeId, x.publicKey])) }));
        if (r.merged) for (const w of [...waiters]) w();
        const { merged, skippedDuplicate, skippedUnverified, skippedForeignOrigin } = r;
        return send(200, { merged, skippedDuplicate, skippedUnverified, skippedForeignOrigin });
      }
      if (req.method === 'GET' && p[2] === 'marks') return send(200, marks(readEnvelopes(STATE, room)));
      if (req.method === 'GET' && p[2] === 'poll') {
        const since = parseSinceCursor(u.searchParams.get('since') || '{}')?.cursor;
        if (!since) return send(400, { error: 'bad since' });
        online.set(caller, new Date().toISOString());
        // ponytail: re-reads the whole room log per wake-up; index in memory if rooms grow past ~10k messages
        const fresh = () => readEnvelopes(STATE, room).filter((e) => (+e.seq || 0) > (since[e.origin || ''] ?? -1)).slice(0, MAX_BATCH);
        let out = fresh();
        if (!out.length) {
          await new Promise((done) => { const w = () => { out = fresh(); if (out.length) end(); }; const end = () => { clearTimeout(t); waiters.delete(w); done(); }; const t = setTimeout(end, Math.min(+u.searchParams.get('wait') || 0, 25) * 1000); waiters.add(w); res.on('close', end); });
        }
        if (!allowed(caller, room)) return send(403, { error: 'no access to this project' }); // removed while waiting
        return send(200, { envelopes: out });
      }
    }
    send(404, { error: 'not found' });
  } catch (e) { send(400, { error: String(e.message).slice(0, 200) }); }
}).listen(PORT, HOST, () => console.log(`${new Date().toISOString()} hub on ${HOST}:${PORT}`));
