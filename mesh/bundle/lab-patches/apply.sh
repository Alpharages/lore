#!/bin/bash
# Applies the agentbbs nextSeq fix to the COMPILED file of an installed @claude-flow/cli 3.88.0 (same change as TypeScript commit 524c0f7).
# Usage: apply.sh <path to .../@claude-flow/cli/dist/src/mcp-tools/agentbbs-tools.js>   No network, no sudo. Refuses any file that is not the exact 3.88.0 original.
set -euo pipefail
command -v shasum >/dev/null || shasum(){ shift 2; sha256sum "$@"; }
F=${1:?path to agentbbs-tools.js}; D=$(cd "$(dirname "$0")" && pwd)
ORIG=f452499a031662d8e907ff9e7adf22c0c4f346b9199bd207d27bc7fa1e78e128; PATCHED=934b445fa063ef585c11b7c600f1a8d6f27078f8a4e08321a6619e1a622fac75
H=$(shasum -a 256 "$F" | cut -c1-64)
[ "$H" = "$PATCHED" ] && { echo "already patched"; exit 0; }
[ "$H" = "$ORIG" ] || { echo "FAILED: not the 3.88.0 original (sha256 $H), not touching it" >&2; exit 1; }
cp "$F" "$F.orig-3.88.0"; patch -s "$F" < "$D/agentbbs-nextseq.diff"
[ "$(shasum -a 256 "$F" | cut -c1-64)" = "$PATCHED" ] || { cp "$F.orig-3.88.0" "$F"; echo "FAILED: result hash mismatch, restored original" >&2; exit 1; }
echo patched
