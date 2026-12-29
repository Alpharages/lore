#!/bin/bash
# Builds ruflo-hub-setup.sh: ONE file that turns any Mac into a new, separate hub. It holds no token, key or address of ours.
set -euo pipefail; cd "$(dirname "$0")"
[ -z "$(git status --porcelain -- .)" ] || { echo "FAILED: commit your changes in mesh/ first; the file is marked with the commit" >&2; exit 1; }
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT; git rev-parse HEAD > "$T/version"
{ cat <<'H'
#!/bin/bash
# Ruflo hub setup. On the Mac that will be the hub, with Tailscale (or Headscale) connected:   bash ruflo-hub-setup.sh
# No sudo. Everything goes to ~/ruflo-mesh. Safe to run again (also to update): token, identity and messages are kept.
set -euo pipefail
[ "$(uname)" = Darwin ] || { echo "FAILED: macOS only"; exit 1; }
[ -n "${HUB_IP:-$( (tailscale ip -4 || /Applications/Tailscale.app/Contents/MacOS/Tailscale ip -4) 2>/dev/null | head -1)}" ] || { echo "FAILED: connect Tailscale or Headscale on this Mac first, then run this again"; exit 1; }
R="${RUFLO_MESH_DIR:-$HOME/ruflo-mesh}"; umask 077; mkdir -p "$R"
sed '1,/^__FILES__$/d' "$0" | base64 -D | tar -xzf - -C "$R"
exec bash "$R/install.sh" server
__FILES__
H
tar --no-xattrs -czf - install.sh bundle -C "$T" version | base64; } > ruflo-hub-setup.sh
echo "ruflo-hub-setup.sh $(wc -c < ruflo-hub-setup.sh) bytes  sha256 $(shasum -a 256 ruflo-hub-setup.sh | cut -c1-64)"
