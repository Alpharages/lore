// Read-only web screen of the hub (ADR-004). There is no password: `mesh web` on a joined machine makes a link signed with that
// machine's key, and the browser then sees exactly the projects that machine may use. Nothing here can change anything.
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { projectOf, items, isMember, mayApprove, verdictApplies, checkRequest, clean } from './shared.mjs';

const HOURS = 12, SHOWN = 300, NAME = /^project-(.+)-[0-9a-f]{8}$/, own = (p) => clean(projectOf(p.room) || 'unknown');
const multi = (s) => (typeof s === 'string' ? s : '').split('\n').map(clean).join('\n');
export function makeUi({ state, company, server, readPeers, readEnvelopes, online, access, address }) {
  const sessions = new Map(), used = new Map(), html = readFileSync(new URL('./ui.html', import.meta.url), 'utf8');
  const rooms = () => readdirSync(`${state}/`).map((f) => f.match(/^room-(.+)\.jsonl$/)?.[1]).filter(Boolean);
  const roomName = (r) => (r === company ? 'company' : r.match(NAME)?.[1] || r);
  const may = (node, room) => room === company || isMember(access(), node, room);

  return (req, res, u) => {
    const now = Date.now(), reply = (code, body, headers = {}) => { res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', ...headers }); res.end(body); };
    const json = (v) => reply(200, JSON.stringify(v), { 'content-type': 'application/json' });
    if (req.method !== 'GET') return reply(405, 'read only');
    const acc = access(), gone = acc.removed, peers = readPeers(state), label = Object.fromEntries(peers.map((p) => [p.nodeId, p.label])), name = (o) => label[o] || `unknown ${String(o).slice(0, 6)}`;

    if (u.pathname === '/ui/login') {
      const q = (k) => u.searchParams.get(k) || '', node = q('node'), sig = q('sig');
      for (const [k, t] of used) if (t < now) used.delete(k);
      const ok = checkRequest(peers.find((p) => p.nodeId === node)?.publicKey, { 'x-mesh-time': q('time'), 'x-mesh-sig': sig }, 'GET', '/ui/login', address);
      if (!ok || used.has(sig) || gone.has(node)) return reply(403, 'This link is no longer valid. Run `mesh web` again.');
      used.set(sig, now + 21 * 60000); // one use; longer than a link can stay valid
      for (const [k, s] of sessions) if (s.until < now) sessions.delete(k);
      const id = randomBytes(32).toString('hex'); sessions.set(id, { node, until: now + HOURS * 3600e3 });
      return reply(302, '', { location: '/ui', 'set-cookie': `mesh=${id}; HttpOnly; SameSite=Strict; Path=/ui; Max-Age=${HOURS * 3600}` });
    }
    const s = sessions.get((req.headers.cookie || '').match(/(?:^|; )mesh=([0-9a-f]{64})/)?.[1]);
    if (!s || s.until < now || gone.has(s.node)) return reply(401, 'Signed out. Run `mesh web` on a connected machine to open this page.');

    if (u.pathname === '/ui') {
      const nonce = randomBytes(16).toString('base64');
      return reply(200, html.replaceAll('__NONCE__', nonce), { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` });
    }
    if (u.pathname === '/ui/api/overview') {
      const mine = [company, ...rooms().filter((r) => r !== company && may(s.node, r)).sort()], pending = [];
      for (const r of mine) for (const { e, state: st, decision } of items(readEnvelopes(state, r), acc)) if (st === 'waiting') pending.push({ title: `${decision ? 'Decision' : 'Lesson'} from ${name(e.origin)}`, room: roomName(r), text: multi(e.payload.text).slice(0, 1500), cmd: `mesh approve ${e.payload.id}` });
      for (const x of acc.asked.values()) pending.push({ title: `${name(x.node)} wants to join`, room: x.project, text: '', cmd: `mesh allow ${x.node} ${x.project}` });
      return json({ me: name(s.node), pending, rooms: mine.map((r) => ({ room: r, name: roomName(r), count: readEnvelopes(state, r).length })),
        machines: peers.filter((p) => !gone.has(p.nodeId)).map((p) => ({ label: p.label, server: p.nodeId === server, approver: mayApprove(acc, p.nodeId), online: now - Date.parse(online.get(p.nodeId) || 0) < 45000 })) });
    }
    if (u.pathname === '/ui/api/room') {
      const room = u.searchParams.get('room') || '', q = (u.searchParams.get('q') || '').toLowerCase().slice(0, 200);
      if (!rooms().includes(room) || !may(s.node, room)) return reply(403, 'no access to this project');
      const rows = readEnvelopes(state, room), item = new Map(items(rows, acc).map((x) => [x.e.envelopeId, x])), st = { get: (k) => item.get(k)?.state }, byId = new Map(rows.map((e) => [e.envelopeId, e]));
      const all = rows.map((e) => {
        const p = e.payload || {}, from = name(e.origin), m = { env: e.envelopeId, re: p.re, id: clean(p.id), kind: clean(p.kind), from, time: e.timestamp, text: multi(p.text), state: st.get(e.envelopeId), auto: !!p.auto };
        const verdict = { 'lesson-approve': 'approved', 'decision-approved': 'approved', 'lesson-revoke': 'rejected', 'decision-rejected': 'rejected' }[p.kind];
        if (verdict) m.note = `${from} ${verdict} ${clean(byId.get(p.re)?.payload?.id || p.id)}${item.has(p.re) && verdictApplies(acc, e, item.get(p.re)) ? '' : ' (ignored: not approved by a person who may)'}`;
        else if (p.kind === 'approver' || p.kind === 'approver-key') m.note = `${from} ${p.on ? 'made' : 'removed'} ${name(p.re)} ${p.on ? 'an approver' : 'as approver'}${e.origin === server ? '' : ' (ignored: not the hub)'}`;
        else if (p.kind === 'member') m.note = `${from} ${p.on ? 'let' : 'removed'} ${name(p.re)} ${p.on ? 'into' : 'from'} ${own(p)}${room === company && acc.counted.has(e.envelopeId) ? '' : ' (ignored)'}`;
        else if (p.kind === 'machine') m.note = `${from} ${p.on ? 'restored' : 'removed'} ${name(p.re)}${e.origin === server ? '' : ' (ignored: not the hub)'}`;
        else if (p.kind === 'member-request') m.note = `${from} asked to join ${own(p)}`;
        return m;
      });
      const hit = (m) => [m.text, m.from, m.id, m.note].some((t) => String(t || '').toLowerCase().includes(q));
      const keep = q ? new Set(all.filter(hit).flatMap((m) => [m.env, m.re]).filter(Boolean)) : null, found = keep ? all.filter((m) => keep.has(m.env) || keep.has(m.re)) : all; // a hit brings its whole thread
      return json({ messages: found.slice(-SHOWN), more: found.length > SHOWN });
    }
    reply(404, 'not found');
  };
}
