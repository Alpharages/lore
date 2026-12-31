import { digest, isMember, isProject, items, roomOf } from './shared.mjs';

// Live membership gates the lookup. Verdicts use the same local history as `mesh pending`.
// The fingerprint is a correlation hint, not a signed receipt or permission to share text.
export function lessonRef(rows, live, self, project, id, history = live) {
  if (!isProject(project) || !/^L-[0-9a-f]{8}$/.test(id)) throw new Error('expected a project and L-xxxxxxxx');
  const room = roomOf(project);
  if (live.removed.has(self) || !isMember(live, self, room)) throw new Error('project membership required');
  const local = rows.filter(e => e.roomId === room);
  const matches = local.filter(e => e.payload?.kind === 'lesson' && e.payload.id === id);
  if (matches.length !== 1 || !items(local, history).some(x => x.e === matches[0] && x.state === 'waiting')) {
    throw new Error('expected one locally pending lesson in this project');
  }
  return { format: 'lore.candidate.v1', project, id, sha256: digest(matches[0].payload.text) };
}
