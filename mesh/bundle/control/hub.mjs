// Ruflo mesh hub (ADR-003): relay for signed Ruflo room envelopes. Macs only make OUTBOUND calls to it. It never serves code: machines get that from GitHub.
// Verification/merge is Ruflo's own code; the hub cannot forge a message because it holds no node's private key.
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { access, isMember, mayReject, membersBefore, checkRequest, signRequest } from './shared.mjs';
import { makeUi } from './ui.mjs';
import { MAX_ENVELOPE_BYTES, getNodeIdentity, mergeEnvelopes, addPeer, readPeers, readEnvelopes, parseSinceCursor, validateRoomId, safeEqual }
  from '../tooling/node_modules/@claude-flow/cli/dist/src/mcp-tools/agentbbs-federation.js';

const ROOT = new URL('..', import.meta.url).pathname, STATE = `${ROOT}hub-state`;
const HOST = process.env.HUB_HOST, PORT = +(process.env.HUB_PORT || 47800), PUBLIC = process.env.HUB_URL || `http://${HOST}:${PORT}`; // HUB_URL: the address others use, when it differs (Docker)
const token = () => readFileSync(`${ROOT}join-token`, 'utf8').trim(); // read each time: `mesh new-join-line` changes it. It only lets NEW machines in; joined ones are known by their key.
if (!HOST || token().length < 24) throw new Error('HUB_HOST and a join-token are required');
const MAX_BODY = 8 * 1024 * 1024, MAX_BATCH = 500;
const SERVER = readFileSync(`${ROOT}server-node`, 'utf8').trim(); // the only node whose lesson approvals count
const waiters = new Set(), online = new Map();
let lock = Promise.resolve(); // one merge at a time: two merges could append the same envelope twice
const serial = (fn) => (lock = lock.then(fn, fn));

const refuse = (m) => Object.assign(new Error(m), { status: 422 }); // only this tells the sender to give up on a message; after any other failure it tries again
const marks = (rows) => { const m = {}; for (const e of rows) m[e.origin || ''] = Math.max(m[e.origin || ''] ?? 0, +e.seq || 0); return m; };
const COMPANY = 'company-cce0b9cb'; // Ruflo's id for #company, the same everywhere
// The first start with second keys (see `mesh approver-key`) writes down who was in which project, before any new message can come in.
const BEFORE = `${ROOT}members-before-keys.json`;
if (!existsSync(BEFORE)) { const rows = readEnvelopes(STATE, COMPANY); writeFileSync(`${BEFORE}.new`, JSON.stringify({ rows: rows.length, members: membersBefore(rows, SERVER) }), { mode: 0o600 }); renameSync(`${BEFORE}.new`, BEFORE); }
const before = JSON.parse(readFileSync(BEFORE, 'utf8')), now = () => access(readEnvelopes(STATE, COMPANY), SERVER, before);
// Removed machines stay in the list, marked: their old messages can only be checked with their key.
const roster = () => { const { removed } = now(); return readPeers(STATE).map(({ nodeId, publicKey, label }) => ({ nodeId, publicKey, label, server: nodeId === SERVER, lastSeen: online.get(nodeId) || null, ...(removed.has(nodeId) && { removed: true }) })); };
const body = async (req) => { const c = []; let n = 0; for await (const b of req) { if ((n += b.length) > MAX_BODY) throw new Error('body too large'); c.push(b); } return Buffer.concat(c).toString(); };
const allowed = (node, room) => { const a = now(); return !a.removed.has(node) && (room === COMPANY || isMember(a, node, room)); };
const ui = makeUi({ state: STATE, company: COMPANY, server: SERVER, readPeers, readEnvelopes, online, access: now, address: PUBLIC });

createServer(async (req, res) => {
  const send = (code, v, type = 'application/json') => { if (!res.writableEnded && !res.destroyed) { res.writeHead(code, { 'content-type': type }); res.end(type === 'application/json' ? JSON.stringify(v) : v); } };
  try {
    const u = new URL(req.url, 'http://hub'), p = u.pathname.split('/').filter(Boolean);
    if (p[0] === 'ui') return ui(req, res, u);
    const caller = String(req.headers['x-mesh-node'] || ''), peer = () => readPeers(STATE).find((x) => x.nodeId === caller), key = peer()?.publicKey;
    const invited = () => safeEqual((req.headers.authorization || '').replace(/^Bearer /, ''), token());
    const refused = () => (peer() && now().removed.has(caller) ? [403, { error: 'this machine was removed from the hub' }] : !invited() && !peer() ? [401, { error: 'bad token' }] : null);
    let no = refused(); if (no) return send(...no);
    if (req.method === 'GET' && p[0] === 'roster') return invited() || checkRequest(key, req.headers, 'GET', req.url, '') ? send(200, roster()) : send(403, { error: 'not signed by a joined machine' });
    if (req.method === 'GET' && p[0] === 'access') { // the hub's own reading of who may do what; the commands use it
      if (!checkRequest(key, req.headers, 'GET', req.url, '')) return send(403, { error: 'not signed by a joined machine' });
      return send(200, Object.fromEntries(Object.entries(now()).filter(([k]) => !['counted', 'keys', 'wasOld'].includes(k)).map(([k, v]) => [k, typeof v === 'string' ? v : [...v]])));
    }
    if (req.method === 'POST' && p[0] === 'join') {
      const raw = await body(req), { nodeId, publicKey, label } = JSON.parse(raw);
      if (nodeId !== caller) return send(403, { error: 'a machine joins only as itself' });
      if (createHash('sha256').update(`agentbbs:node:${publicKey}`).digest('hex').slice(0, 16) !== nodeId) return send(400, { error: 'nodeId does not match publicKey' });
      if (!checkRequest(publicKey, req.headers, 'POST', req.url, raw)) return send(403, { error: 'not signed by this machine: update Lore there, or correct its clock' });
      if ((no = refused())) return send(...no); // again: the owner may have changed the password or removed this machine while the body arrived
      const known = peer(), name = String(label || 'mac').toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 30).replace(/^[0-9a-f]{6,16}$/, 'm-$&'); // a name that looks like an id would be confusing
      // ponytail: Ruflo keeps at most 256 machines, removed ones included; prune the list if a hub ever gets there
      if (known?.label !== name) try { addPeer(STATE, { nodeId, publicKey, url: PUBLIC, label: name }); } catch (e) { if (!known) throw e; }
      const proof = signRequest(await getNodeIdentity(`${ROOT}project/.agentbbs`), 'HUB', String(req.headers['x-mesh-sig']), PUBLIC); // shows a machine that this is the hub it knows, and at which address
      for (const [k, v] of Object.entries({ 'x-mesh-time': proof['x-mesh-time'], 'x-mesh-sig': proof['x-mesh-sig'], 'x-mesh-hub': PUBLIC })) res.setHeader(k, v);
      return send(200, roster());
    }
    if (p[0] === 'rooms' && p[2]) {
      const room = validateRoomId(p[1]), raw = req.method === 'POST' ? await body(req) : '';
      if (!checkRequest(key, req.headers, req.method, req.url, raw)) return send(403, { error: 'not signed by a joined machine: update Lore there, or correct its clock' });
      if (!allowed(caller, room)) return send(403, { error: 'no access to this project' });
      if (req.method === 'POST' && p[2] === 'push') {
        const { envelopes } = JSON.parse(raw);
        if (!Array.isArray(envelopes) || envelopes.length > MAX_BATCH) return send(400, { error: 'bad batch' });
        if (envelopes.some((e) => e?.origin !== caller)) return send(403, { error: 'a machine sends only its own messages' });
        const r = await serial(() => {
          if (!allowed(caller, room)) return null; // removed while waiting in line
          const stored = readEnvelopes(STATE, room), acc = now(); let top = Math.max(0, ...Object.values(marks(stored))); // a huge number here would break the numbering of everyone after it
          for (const e of envelopes) {
            if (e.hops !== 0 || JSON.stringify(e).length > MAX_ENVELOPE_BYTES - 100 || typeof e.timestamp !== 'string' || !(Date.parse(e.timestamp) > 0) || !/^[\w:.-]{8,100}$/.test(e.envelopeId) || !e.payload || typeof e.payload !== 'object' || (e.payload.text !== undefined && typeof e.payload.text !== 'string') || ['id', 're', 'src', 'from', 'kind'].some((k) => e.payload[k] !== undefined && !(typeof e.payload[k] === 'string' && e.payload[k].length <= 100))) throw refuse('bad message');
            if (!Number.isSafeInteger(e.seq) || e.seq < 0 || e.seq > top + 10000) throw refuse('bad message number'); top = Math.max(top, e.seq);
          }
          // A stored no counts for ever (see items), so one from a machine that may not decide now is not stored at all.
          const targets = new Map([...envelopes, ...stored].map((e) => [e.envelopeId, e])), good = envelopes.filter((e) => mayReject(acc, e, targets.get(e.payload.re)));
          return mergeEnvelopes(STATE, room, good, '', { peerNodeId: '', pinned: new Map(readPeers(STATE).map((x) => [x.nodeId, x.publicKey])) });
        });
        if (!r) return send(403, { error: 'no access to this project' });
        if (r.merged) for (const w of [...waiters]) w();
        const { merged, skippedDuplicate, skippedForeignOrigin } = r, skippedUnverified = envelopes.length - merged - skippedDuplicate - skippedForeignOrigin;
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
  } catch (e) { send(e.status || (e.syscall ? 500 : 400), { error: String(e.message).slice(0, 200) }); }
}).listen(PORT, HOST, () => console.log(`${new Date().toISOString()} hub on ${HOST}:${PORT}`));
