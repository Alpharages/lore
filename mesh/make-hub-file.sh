#!/bin/bash
# Builds ruflo-hub-setup.sh: ONE file that turns any Mac into a new, separate hub. It holds no token, key or address of ours.
set -euo pipefail; cd "$(dirname "$0")"; tar --no-xattrs -czf bundle.tgz -C bundle .
{ cat <<'H'
#!/bin/bash
# Ruflo hub setup. On the Mac that will be the hub, with Tailscale connected:   bash ruflo-hub-setup.sh
# No sudo. Everything goes to ~/ruflo-mesh. Safe to run again (also to update): token, identity and messages are kept.
set -euo pipefail
[ "$(uname)" = Darwin ] || { echo "FAILED: macOS only"; exit 1; }
[ -n "${HUB_IP:-$( (tailscale ip -4 || /Applications/Tailscale.app/Contents/MacOS/Tailscale ip -4) 2>/dev/null | head -1)}" ] || { echo "FAILED: connect Tailscale on this Mac first, then run this again"; exit 1; }
R="${RUFLO_MESH_DIR:-$HOME/ruflo-mesh}"; umask 077; mkdir -p "$R"
sed '1,/^__FILES__$/d' "$0" | base64 -D | tar -xzf - -C "$R"
exec bash "$R/install.sh" server
__FILES__
H
tar --no-xattrs -czf - install.sh bundle.tgz | base64; } > ruflo-hub-setup.sh
echo "ruflo-hub-setup.sh $(wc -c < ruflo-hub-setup.sh) bytes  sha256 $(shasum -a 256 ruflo-hub-setup.sh | cut -c1-64)"
cp install.sh bundle.tgz ../docker-hub/ # the Docker hub is built from the same two files
