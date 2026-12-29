// Rules the hub, the service and the `mesh` command must agree on: who is in, who may approve, and what state an item is in.
// Everything is read from signed messages, so a machine can only speak for itself.
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
const text = (x) => typeof x === 'string', HEX64 = /^[0-9a-f]{64}$/;
export const clean = (s) => (text(s) || Number.isFinite(s) ? String(s) : '').replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' '); // text from other Macs must not drive a terminal or disguise a prompt
export const member = (node, room) => `${node} ${room}`;
// Project names and item ids end up in commands people paste into a terminal, so nothing else is accepted.
export const isProject = (n) => text(n) && /^[a-z0-9][a-z0-9-]{0,30}$/.test(n) && n !== 'company';
export const digest = (t) => createHash('sha256').update(t).digest('hex');
export const roomOf = (project) => `project-${project}-${digest(`agentbbs:room:project-${project}`).slice(0, 8)}`; // Ruflo's room id for that name
export const projectOf = (room) => { const n = text(room) && room.match(/^project-(.+)-[0-9a-f]{8}$/)?.[1]; return isProject(n) && roomOf(n) === room ? n : null; };

// An approver machine signs with a second key that a person unlocks with a passphrase (see `mesh approver-key`); its node key is not enough.
// The hub's own messages need no second key: whoever can run commands on the hub controls it anyway.
export const approval = (server, node, room, kind, re, detail) => JSON.stringify(['lore-approval-1', server, node, room, kind, re, detail]);
// A yes or no about a project also names the decisions before it, so a delayed or copied one never overrules a newer one.
export const step = (acc, on, node, room) => `${on ? 'allow' : 'deny'} ${acc.heads.get(member(node, room)) || '-'} ${acc.heads.get(node) || '-'}`;
const checked = new Map(); // the logs are read again every second; each signature is checked once
function approved(acc, { origin, payload: p }, room, detail, key = acc.approvers.get(origin)) {
  if (!key || !text(p.approval) || !/^[0-9a-f]{128}$/.test(p.approval)) return false;
  const data = approval(acc.server, origin, room, p.kind, p.re, detail), id = key + p.approval + data;
  if (!checked.has(id)) { if (checked.size > 20000) checked.clear(); checked.set(id, verify(null, Buffer.from(data), publicKey(key), Buffer.from(p.approval, 'hex'))); }
  return checked.get(id);
}

// The company room, read in the order the hub received it: machines removed, approvers and their keys, who is in which project, who asks to be.
// A machine's own copy can have another order for its own messages, so the hub's answer (GET /access) decides about projects.
// before: what counted when the hub first ran with second keys ({ rows, members }, see hub.mjs). Until then an approver's word was enough.
export function access(companyRows, server, before = { rows: 0, members: [] }) {
  const acc = { server, approvers: new Map(), keys: new Map(), old: new Set(), wasOld: new Set(), removed: new Map(), members: new Map(), asked: new Map(), heads: new Map(), counted: new Set() }; let at = 0;
  const start = () => {
    for (const e of companyRows.slice(0, before.rows)) if (e.payload?.kind === 'member' && ((server && e.origin === server) || acc.old.has(e.origin))) acc.counted.add(e.envelopeId);
    for (const m of before.members) { acc.members.set(member(m.node, m.room), m); acc.asked.delete(member(m.node, m.room)); }
  };
  if (!before.rows) start();
  for (const { origin, envelopeId, payload: p } of companyRows) {
    if (at && at === before.rows) start(); const early = at++ < before.rows;
    const owner = !!server && origin === server; if (!p || typeof p !== 'object') continue;
    if (owner && text(p.re) && p.re !== server) {
      if (p.kind === 'approver-key' && p.on && HEX64.test(p.key)) acc.keys.set(p.re, [...(acc.keys.get(p.re) || []), p.key]);
      if (p.kind === 'approver' && p.on) acc.wasOld.add(p.re);
      if (p.kind === 'approver-key') p.on && HEX64.test(p.key) ? acc.approvers.set(p.re, p.key) : acc.approvers.delete(p.re);
      if (p.kind === 'approver') p.on ? acc.old.add(p.re) : acc.old.delete(p.re);
      if (p.kind === 'machine') { // a restored machine starts without rights
        p.on ? acc.removed.delete(p.re) : acc.removed.set(p.re, clean(p.id)); acc.approvers.delete(p.re); acc.old.delete(p.re); acc.heads.set(p.re, envelopeId);
        for (const m of [acc.members, acc.asked]) for (const [k, v] of m) if (v.node === p.re) m.delete(k);
      }
    }
    const project = projectOf(p.room); if (!project) continue;
    if (p.kind === 'member' && text(p.re)) {
      const k = member(p.re, p.room), on = p.on === true;
      if (early) { acc.asked.delete(k); continue; }
      const now = step(acc, on, p.re, p.room);
      if (owner ? on && text(p.after) && p.after !== now : !approved(acc, { origin, payload: p }, p.room, now)) continue; // the hub's own yes can be delayed too; its no always counts
      acc.heads.set(k, envelopeId); acc.counted.add(envelopeId); acc.asked.delete(k);
      if (on && !acc.removed.has(p.re)) acc.members.set(k, { node: p.re, room: p.room, project, by: origin }); else acc.members.delete(k);
    }
    if (p.kind === 'member-request' && !acc.removed.has(origin) && !acc.members.has(member(origin, p.room))) acc.asked.set(member(origin, p.room), { node: origin, project });
  }
  if (at === before.rows && at) start();
  return acc;
}
// Project members by the rules from before the second key: the last word of someone who may approve now.
export function membersBefore(companyRows, server) {
  const { old } = access(companyRows, server), m = new Map();
  for (const { origin, payload: p } of companyRows) if (p?.kind === 'member' && text(p.re) && projectOf(p.room) && ((server && origin === server) || old.has(origin))) p.on === true ? m.set(member(p.re, p.room), { node: p.re, room: p.room, project: projectOf(p.room), by: origin }) : m.delete(member(p.re, p.room));
  return [...m.values()];
}
export const isMember = (acc, node, room) => node === acc.server || acc.members.has(member(node, room));
export const mayApprove = (acc, node) => node === acc.server || acc.approvers.has(node);

// Items that end up in memory: lessons, and proposals made with `mesh propose` (id D-xxxxxxxx). Each one waits for a person; a no is final.
const isItem = (p) => text(p?.text) && text(p.id) && ((p.kind === 'lesson' && /^L-[0-9a-f]{8}$/.test(p.id)) || (p.kind === 'decision-proposal' && /^D-[0-9a-f]{8}$/.test(p.id)));
export const verdictKind = (item, ok) => (item.decision ? (ok ? 'decision-approved' : 'decision-rejected') : ok ? 'lesson-approve' : 'lesson-revoke');
const verdictCounts = (acc, e, target) => !!target && ((acc.server && e.origin === acc.server) || approved(acc, e, e.roomId, digest(target.payload.text)));
const REJECTS = new Set(['lesson-revoke', 'decision-rejected']);
// The hub asks this before it stores a message: is it something else than a no, or a no from someone who may decide now?
export const mayReject = (acc, e, target) => !REJECTS.has(e.payload.kind) || (isItem(target?.payload) && verdictCounts(acc, e, target));
// Does this yes or no count? A yes only while its author may approve. A no also after that, so removing an approver never brings back what they rejected.
export const verdictApplies = (acc, e, x) => {
  if (e.payload.kind === verdictKind(x, true)) return verdictCounts(acc, e, x.e);
  if (e.payload.kind !== verdictKind(x, false)) return false;
  return verdictCounts(acc, e, x.e) || acc.wasOld.has(e.origin) || (acc.keys.get(e.origin) || []).some((key) => approved(acc, e, e.roomId, digest(x.e.payload.text), key));
};
export function items(rows, acc) {
  const all = new Map(rows.filter((e) => isItem(e.payload)).map((e) => [e.envelopeId, { e, decision: e.payload.kind !== 'lesson', state: 'waiting' }]));
  for (const e of rows) {
    const x = all.get(e.payload?.re), yes = x && e.payload.kind === verdictKind(x, true), no = x && e.payload.kind === verdictKind(x, false);
    if ((yes || no) && x.state !== 'rejected' && verdictApplies(acc, e, x)) x.state = no ? 'rejected' : 'active';
  }
  return [...all.values()];
}
// Requests to the hub are signed with the machine's own Ruflo key, so the join line alone opens no project.
const der = (prefix, hex) => Buffer.concat([Buffer.from(prefix, 'hex'), Buffer.from(hex, 'hex')]);
const publicKey = (hex) => createPublicKey({ key: der('302a300506032b6570032100', hex), format: 'der', type: 'spki' });
const what = (time, method, path, body) => Buffer.from(['ruflo-mesh', time, method, path, createHash('sha256').update(body || '').digest('hex')].join('\n'));
export function signRequest(id, method, path, body) {
  const time = String(Date.now()), key = createPrivateKey({ key: der('302e020100300506032b657004220420', id.privateKey), format: 'der', type: 'pkcs8' });
  return { 'x-mesh-node': id.nodeId, 'x-mesh-time': time, 'x-mesh-sig': sign(null, what(time, method, path, body), key).toString('hex') };
}
export function checkRequest(key, headers, method, path, body) {
  const time = String(headers['x-mesh-time'] || ''), sig = String(headers['x-mesh-sig'] || '');
  if (!/^\d{13}$/.test(time) || !/^[0-9a-f]{128}$/.test(sig) || !/^[0-9a-f]{64}$/.test(key || '')) return false;
  if (Math.abs(Date.now() - time) > 10 * 60000) return false; // also fails when a machine's clock is more than 10 minutes off
  return verify(null, what(time, method, path, body), publicKey(key), Buffer.from(sig, 'hex'));
}
