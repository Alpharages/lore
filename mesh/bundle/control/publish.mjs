// Writes one signed message into this machine's copy of a room; the service sends it to the hub. Same format and signer as Ruflo's own publish tool,
// but the number comes from the whole log: Ruflo looks at the last 64 KB only, and many low-numbered messages there could make a new one look old.
import { appendFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { readEnvelopes, signEnvelope } from '../tooling/node_modules/@claude-flow/cli/dist/src/mcp-tools/agentbbs-federation.js';
let last = Promise.resolve();
// One at a time, also between the service and the `mesh` command: two messages with the same number would mean the second is never sent.
export const publish = (...a) => (last = last.then(() => write(...a), () => write(...a)));
async function write(bbs, room, payload) {
  const lock = new DatabaseSync(`${bbs}/publish-lock.db`, { timeout: 10000 }); // used only as a file lock: the system frees it if the process dies
  try {
    lock.exec('BEGIN IMMEDIATE');
    const base = { envelopeId: randomBytes(12).toString('base64url'), roomId: room, msgType: 'task-result', payload: { rev: 1, ...payload }, timestamp: new Date().toISOString(), hops: 0 };
    const seq = readEnvelopes(bbs, room).reduce((m, e) => (Number.isSafeInteger(e.seq) && e.seq > m ? e.seq : m), 0) + 1;
    appendFileSync(`${bbs}/room-${room}.jsonl`, `${JSON.stringify(await signEnvelope(bbs, { ...base, seq }))}\n`, { mode: 0o600 });
    return base.envelopeId;
  } finally { lock.close(); }
}
