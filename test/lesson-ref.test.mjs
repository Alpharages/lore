import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digest, roomOf, member } from '../mesh/bundle/control/shared.mjs';
import { lessonRef } from '../mesh/bundle/control/lesson-ref.mjs';

const project = 'shop', roomId = roomOf(project), self = 'reviewer', id = 'L-1234abcd';
const access = { server: 'hub', members: new Map([[member(self, roomId), true]]), removed: new Map() };
const entry = { roomId, envelopeId: 'e1', origin: 'writer', payload: { kind: 'lesson', id, text: 'Check existing paths first.', from: 'private' } };
const ref = (rows, name = project, caller = self) => lessonRef(rows, access, caller, name, id);

test('one project candidate: fingerprint only, no message or author', () => {
  assert.deepEqual(ref([entry]), { format: 'lore.candidate.v1', project, id, sha256: digest(entry.payload.text) });
});
test('refuse non-members, company, other projects, decisions, duplicates and missing items', () => {
  assert.throws(() => ref([entry], project, 'outsider'));
  assert.throws(() => ref([entry], 'company', 'hub'));
  assert.throws(() => ref([entry], 'other', 'hub'));
  assert.throws(() => ref([{ ...entry, payload: { ...entry.payload, kind: 'decision-proposal' } }]));
  assert.throws(() => ref([entry, { ...entry, envelopeId: 'e2' }]));
  assert.throws(() => ref([]));
});
test('no reference after a local verdict', () => {
  for (const kind of ['lesson-approve', 'lesson-revoke']) {
    assert.throws(() => ref([entry, { roomId, origin: 'hub', payload: { kind, re: 'e1' } }]));
  }
});
