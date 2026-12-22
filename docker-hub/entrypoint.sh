#!/bin/bash
# State lives in /data (the volume); programs come from the image, so a new image updates the hub and keeps its data.
set -euo pipefail
R=/data
[ -n "${HUB_URL:-}" ] || { echo "FAILED: set TAILSCALE_IP in .env"; exit 1; }
ln -sfn /usr/local "$R/node"
ln -sfn /opt/app/tooling "$R/tooling"
TAR_OPTIONS=--keep-directory-symlink HUB_IP=127.0.0.1 NO_SERVICE=1 MESH_LABEL="${MESH_LABEL:-hub}" bash /opt/app/install.sh server
touch "$R/no-agent" # the hub only passes messages on; Claude runs on the other machines
export AGENTBBS_BIN="$R/tooling/node_modules/.bin/agentbbs"

HUB_HOST=0.0.0.0 node "$R/control/hub.mjs" &
sleep 1
node_loop() {
  while true; do
    node "$R/control/node.mjs" &
    echo $! > "$R/node.pid"
    wait $! || true
    sleep 1
  done
}
node_loop &
wait -n
echo "a part stopped; Docker restarts the container"
exit 1
