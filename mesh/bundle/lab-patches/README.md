# Lab patches for @claude-flow/cli 3.88.0

`agentbbs-nextseq.diff` + `apply.sh`: the nextSeq fix (TypeScript change in commit 524c0f7) as a hash-checked patch for the published compiled file
`dist/src/mcp-tools/agentbbs-tools.js`. Original sha256 `f452499a...e128` -> patched `934b445f...2ac75` (full hashes in apply.sh).
Why not a source build: the upstream `v3/package-lock.json` at v3.88.0 is out of sync with package.json (`npm ci` fails: missing @claude-flow/memory, watermark, zod, codex; agent-browser and mcp versions mismatch). Regenerating it would change the dependency tree away from the released 3.88.0, so the lab patches the released artifact instead.
Usage: `lab-patches/apply.sh <install>/node_modules/@claude-flow/cli/dist/src/mcp-tools/agentbbs-tools.js` (refuses any other file, keeps `.orig-3.88.0`, verifies result hash).
