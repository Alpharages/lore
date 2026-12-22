// Rules both the service and the `mesh` command must agree on: who may approve, and what state an item is in.
// Approvals are read from signed messages, so a Mac can only speak for itself.
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
export function approvers(companyRows, server) {
  const s = new Set(server ? [server] : []);
  for (const e of companyRows) if (e.origin === server && e.payload?.kind === 'approver') e.payload.on ? s.add(e.payload.re) : s.delete(e.payload.re);
  s.add(server); s.delete(undefined); return s; // the server can always approve
}
const YES = new Set(['lesson-approve', 'decision-approved']), NO = new Set(['lesson-revoke', 'decision-rejected']);
// A lesson an agent suggested (auto) always waits for a human, in every room.
// Items that end up in memory: lessons, and proposals made with `mesh propose` (id D-xxxxxxxx).
export function items(rows, scope, who) {
  const yes = new Set(), no = new Set();
  for (const e of rows) if (who.has(e.origin)) { if (YES.has(e.payload?.kind)) yes.add(e.payload.re); else if (NO.has(e.payload?.kind)) no.add(e.payload.re); }
  return rows.filter((e) => typeof e.payload?.text === 'string' && (e.payload.kind === 'lesson' || (e.payload.kind === 'decision-proposal' && /^D-[0-9a-f]{8}$/.test(e.payload.id))))
    .map((e) => ({ e, decision: e.payload.kind !== 'lesson', state: no.has(e.envelopeId) ? 'rejected' : yes.has(e.envelopeId) || (e.payload.kind === 'lesson' && scope !== 'company' && !e.payload.auto) ? 'active' : 'waiting' }));
}
export const verdictKind = (item, ok) => (item.decision ? (ok ? 'decision-approved' : 'decision-rejected') : ok ? 'lesson-approve' : 'lesson-revoke');
export const clean = (s) => String(s ?? '').replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' '); // text from other Macs must not drive a terminal or disguise a popup

// Who may use a project: the last member message about that machine and room, from someone who may approve. The hub enforces it.
export function isMember(companyRows, server, node, room) {
  if (node === server) return true;
  const who = approvers(companyRows, server); let on = false;
  for (const e of companyRows) if (e.payload?.kind === 'member' && e.payload.re === node && e.payload.room === room && who.has(e.origin)) on = e.payload.on === true;
  return on;
}
// Machines that asked for a project and got no yes or no yet.
export function joinRequests(companyRows, server) {
  const who = approvers(companyRows, server), open = new Map(), done = new Set();
  for (const { origin, payload: p } of companyRows) {
    if (p?.kind === 'member' && who.has(origin)) done.add(p.re + p.room);
    if (p?.kind === 'member-request') open.set(origin + p.room, { node: origin, project: clean(p.project).slice(0, 31) });
  }
  return [...open].filter(([k]) => !done.has(k)).map(([, v]) => v);
}
// Requests to the hub are signed with the machine's own Ruflo key, so the join line alone opens no project.
const der = (prefix, hex) => Buffer.concat([Buffer.from(prefix, 'hex'), Buffer.from(hex, 'hex')]);
const what = (time, method, path, body) => Buffer.from(['ruflo-mesh', time, method, path, createHash('sha256').update(body || '').digest('hex')].join('\n'));
export function signRequest(id, method, path, body) {
  const time = String(Date.now()), key = createPrivateKey({ key: der('302e020100300506032b657004220420', id.privateKey), format: 'der', type: 'pkcs8' });
  return { 'x-mesh-node': id.nodeId, 'x-mesh-time': time, 'x-mesh-sig': sign(null, what(time, method, path, body), key).toString('hex') };
}
export function checkRequest(publicKey, headers, method, path, body) {
  const time = String(headers['x-mesh-time'] || ''), sig = String(headers['x-mesh-sig'] || '');
  if (!/^\d{13}$/.test(time) || !/^[0-9a-f]{128}$/.test(sig) || !/^[0-9a-f]{64}$/.test(publicKey || '')) return false;
  if (Math.abs(Date.now() - time) > 10 * 60000) return false; // also fails when a machine's clock is more than 10 minutes off
  return verify(null, what(time, method, path, body), createPublicKey({ key: der('302a300506032b6570032100', publicKey), format: 'der', type: 'spki' }), Buffer.from(sig, 'hex'));
}
