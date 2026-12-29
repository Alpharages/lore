#!/bin/bash
# Ruflo mesh installer (macOS and Linux, no sudo, everything in ~/ruflo-mesh). Safe to run again.
# Runs from a Git checkout at a fixed commit. The hub never sends code.
#   other machines:  the line from `mesh join-line`, which ends in:  install.sh <hub url> <token>
#   server Mac:      bash install.sh server
set -euo pipefail
R="${RUFLO_MESH_DIR:-$HOME/ruflo-mesh}"; SRC="$(cd "$(dirname "${BASH_SOURCE[0]:-.}")" 2>/dev/null && pwd || true)"
say(){ printf '\n== %s\n' "$*"; }; die(){ printf '\nFAILED: %s\n' "$*" >&2; exit 1; }
command -v shasum >/dev/null || shasum(){ shift 2; sha256sum "$@"; }; OS=$(uname | tr 'A-Z' 'a-z')
linux_service(){ # the node only; a Linux hub runs in Docker (docker-hub/)
  local U=ruflo-mesh-node D=$HOME/.config/systemd/user ME; ME=$(id -un)
  if [ -d /run/systemd/system ]; then # linger starts this user's services at boot, and right now if nobody is logged in (sudo -iu)
    loginctl enable-linger "$ME" 2>/dev/null || true; export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
    for _ in 1 2 3 4 5; do [ -S "$XDG_RUNTIME_DIR/bus" ] && break; sleep 1; done
  fi
  if command -v crontab >/dev/null; then { crontab -l 2>/dev/null || true; } | { grep -v '# ruflo-mesh$' || true; } > "$R/cron.tmp"; fi
  if systemctl --user show-environment >/dev/null 2>&1; then
    mkdir -p "$D"; cat > "$D/$U.service" <<X
[Unit]
Description=Ruflo mesh node
[Service]
ExecStart="$R/node/bin/node" "$R/control/node.mjs"
Environment="PATH=$R/node/bin:$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin" "CLAUDE_BIN=$CLAUDE" "AGENTBBS_BIN=$AGENTBBS_BIN"
Restart=always
RestartSec=5
StandardOutput=append:$R/node.log
StandardError=append:$R/node.log
[Install]
WantedBy=default.target
X
    systemctl --user daemon-reload; systemctl --user disable --now "$U" 2>/dev/null || true
    MESH_SUPERVISED=1 "$R/mesh" _restart # stops a copy an earlier install started without systemd
    systemctl --user enable "$U" 2>/dev/null; systemctl --user restart "$U"
    [ -e "/var/lib/systemd/linger/$ME" ] || BOOT="it stops when you log out and does not start after a reboot. Fix: sudo loginctl enable-linger $ME"
  else
    "$R/mesh" _restart
    if [ -d /run/systemd/system ]; then BOOT="it does not start after a reboot. Fix: sudo loginctl enable-linger $ME   then run this line again"
    elif [ -f "$R/cron.tmp" ] && grep -qsxE 'crond?' /proc/[0-9]*/comm; then echo "* * * * * '$R/mesh' _start # ruflo-mesh" >> "$R/cron.tmp"
    else BOOT="no systemd or cron here, so it does not start after a reboot. Add this to whatever starts this machine, as user $ME: $R/mesh _restart"; fi
  fi
  if [ -f "$R/cron.tmp" ]; then if [ -s "$R/cron.tmp" ] || crontab -l >/dev/null 2>&1; then crontab "$R/cron.tmp" || BOOT="could not write the crontab, so it does not start after a reboot"; fi; rm -f "$R/cron.tmp"; fi
}
service(){ # name, extra env xml, program args...
  local L=com.alpharages.ruflo-mesh.$1 E=$2 A=""; shift 2; local P=$HOME/Library/LaunchAgents/$L.plist; mkdir -p "$HOME/Library/LaunchAgents"
  for a in "$@"; do A="$A<string>$a</string>"; done
  cat > "$P" <<X
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>Label</key><string>$L</string><key>ProgramArguments</key><array>$A</array>
<key>EnvironmentVariables</key><dict><key>HOME</key><string>$HOME</string><key>PATH</key><string>$R/node/bin:$HOME/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string><key>CLAUDE_BIN</key><string>$CLAUDE</string><key>AGENTBBS_BIN</key><string>$AGENTBBS_BIN</string>$E</dict>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>5</integer>
<key>StandardOutPath</key><string>$R/${L##*.}.log</string><key>StandardErrorPath</key><string>$R/${L##*.}.log</string></dict></plist>
X
  plutil -lint "$P" >/dev/null || die "bad service file $P"
  launchctl bootout "gui/$(id -u)/$L" 2>/dev/null || true
  for _ in 1 2 3 4 5; do launchctl bootstrap "gui/$(id -u)" "$P" 2>/dev/null && return 0; sleep 1; done; die "could not start $L"
}
main(){
  case "$OS" in darwin|linux) ;; *) die "macOS or Linux only (on Windows use Docker or WSL)";; esac
  for c in curl tar patch git openssl; do
    [ "$c-${1:-}" = git-server ] || command -v "$c" >/dev/null || die "'$c' is missing. Install it (Ubuntu/Debian: sudo apt install $c) and run this again"
  done
  if [ "${1:-}" != server ]; then
    HUB="${1:-}" TOKEN="${2:-}"; case "$HUB" in http*) ;; *) die "use the line that 'mesh join-line' prints on the hub, or: install.sh server";; esac; [ -n "$TOKEN" ] || die "the join password is missing from the line"
    [ ! -s "$R/server-node" ] || die "this machine is a hub. Update it the way it was installed (Docker: git pull, then docker compose up -d --build)"
  fi
  umask 077; mkdir -p "$R"; chmod 700 "$R"; BOOT=""
  say "1/5 Node 26.11.1 (private copy)"
  case "$OS-$(uname -m)" in darwin-arm64) A=arm64 S=d916511b55965e91be7a88e17f88d895b6793ceaba3e6c9b194aefe51c2c65ac;; darwin-x86_64) A=x64 S=9a8129bd9ab08039793dd1143a7aedee6b5d60ac06592ad938d8bddf36142f3a;;
    linux-aarch64) A=arm64 S=170454fb022f5e9b5f6cc76c25fa32ef5100895be44eb04e92f9780591491bbf;; linux-x86_64) A=x64 S=15fc043a51a5783f2f4b634561091658f5a7f0e3db03f997dca3a8033a33e45b;; *) die "unknown CPU";; esac
  if [ "$("$R/node/bin/node" --version 2>/dev/null || true)" != v26.11.1 ]; then
    curl -fsSL "https://nodejs.org/dist/v26.11.1/node-v26.11.1-$OS-$A.tar.gz" -o "$R/node.tgz" || die "Node download failed"
    [ "$(shasum -a 256 "$R/node.tgz" | cut -c1-64)" = "$S" ] || die "Node checksum mismatch"
    rm -rf "$R/node"; mkdir "$R/node"; tar -xzf "$R/node.tgz" --strip-components 1 -C "$R/node"; rm "$R/node.tgz"
  fi
  E=$("$R/node/bin/node" --version 2>&1) || case "$E" in *libatomic*) die "Node needs libatomic. Install it (Ubuntu/Debian: sudo apt install libatomic1) and run this again";; *) die "Node does not start here: $E";; esac
  export PATH="$R/node/bin:$PATH" AGENTBBS_BIN="$R/tooling/node_modules/.bin/agentbbs"; echo ok

  say "2/5 Files"
  if [ "${1:-}" = server ]; then
    IP="${HUB_IP:-$( (tailscale ip -4 || /Applications/Tailscale.app/Contents/MacOS/Tailscale ip -4) 2>/dev/null | head -1)}"
    [ -n "$IP" ] || die "Tailscale is not connected on this machine (for Headscale: tailscale up --login-server <your server>)"
    HUB="http://$IP:47800"; [ -s "$R/join-token" ] || openssl rand -hex 16 > "$R/join-token"; TOKEN=$(cat "$R/join-token")
  else
    C=$(curl -sS -m 20 -H "Authorization: Bearer $TOKEN" -o /dev/null -w '%{http_code}' "$HUB/roster") || die "server $HUB not reachable. Is this machine on the same Tailscale or Headscale network, and is the server machine awake?"
    case "$C" in 200) ;; 401) grep -qsF "\"$HUB\"" "$R/mesh.json" || die "this join line is no longer valid. Get the current one: 'mesh join-line' on the hub";; # a machine that already joined this hub does not need it
      *) die "$HUB answered $C: this is not a working Lore hub. Nothing changed";; esac
    printf '%s\n' "$TOKEN" > "$R/join-token"
  fi
  V=$(cat "$SRC/version" 2>/dev/null || git -C "$SRC" rev-parse HEAD 2>/dev/null) || die "cannot tell which version this is: install from a git clone"
  tar -cf - -C "$SRC/bundle" . | tar -xf - -C "$R"; printf '%s\n' "$V" > "$R/version"; echo "version $V"
  echo ok

  say "3/5 Ruflo 3.88.0 (first time takes a few minutes)"
  LOCK=$(shasum -a 256 "$R/tooling/package-lock.json" | cut -c1-64)
  if [ "$(cat "$R/tooling/.installed" 2>/dev/null || true)" != "$LOCK" ]; then
    ( cd "$R/tooling" && npm ci --ignore-scripts --no-audit --no-fund && npm rebuild better-sqlite3@12.11.1 ) > "$R/npm.log" 2>&1 || die "npm install failed, see $R/npm.log"
    echo "$LOCK" > "$R/tooling/.installed"
  fi
  bash "$R/lab-patches/apply.sh" "$R/tooling/node_modules/@claude-flow/cli/dist/src/mcp-tools/agentbbs-tools.js"
  [ "$("$AGENTBBS_BIN" --version)" = 0.2.1 ] || die "agentbbs check failed"

  say "4/5 This machine's identity"
  mkdir -p "$R/control/init-sandbox-home" "$R/project"
  CLAUDE="$(command -v claude || echo "$HOME/.local/bin/claude")"; printf %s "$CLAUDE" > "$R/claude-bin"
  LABEL=$( (scutil --get LocalHostName 2>/dev/null || hostname -s 2>/dev/null || cat /etc/hostname) | tr 'A-Z' 'a-z' | tr -c 'a-z0-9\n' '-' | cut -c1-30); LABEL="${MESH_LABEL:-$LABEL}"
  cat > "$R/project/.mcp.json" <<X
{"mcpServers":{"claude-flow":{"command":"$R/tooling/node_modules/.bin/ruflo","args":["mcp","start"],"env":{"PATH":"$R/node/bin:/usr/bin:/bin","AGENTBBS_BIN":"$AGENTBBS_BIN","RUFLO_FUNNEL":"0","CLAUDE_FLOW_MODE":"v3","CLAUDE_FLOW_MEMORY_BACKEND":"hybrid","CLAUDE_FLOW_MAX_AGENTS":"4","npm_config_update_notifier":"false"}}}}
X
  OUT=$(cd "$R/project" && node ../control/mcp-call.mjs '[["federation_bbs_identity",{}],["federation_bbs_register",{"roomLabel":"#company"}]]')
  if [ ! -f "$R/.memory-ready" ]; then echo "preparing shared memory (first time downloads a small model, 1-2 minutes)"
    ( cd "$R/project" && node ../control/mcp-call.mjs '[["memory_store",{"key":"install-check","namespace":"install","value":"memory works","provenance_type":"system_observation"}],["memory_search",{"query":"does memory work","namespace":"install","limit":1}]]' ) | grep -q '"key": "install-check"' && touch "$R/.memory-ready" || echo "NOTE: shared memory check failed; messages still work"
  fi
  ROOM=$(printf '%s' "$OUT" | sed -n 's/.*"roomId": *"\([^"]*\)".*/\1/p' | head -1); [ -n "$ROOM" ] || die "Ruflo mesh tools did not start: $OUT"
  HUB="$HUB" ROOM="$ROOM" LABEL="$LABEL" F="$R/mesh.json" node -e 'const fs=require("fs"),e=process.env;let o={};try{o=JSON.parse(fs.readFileSync(e.F))}catch{}fs.writeFileSync(e.F,JSON.stringify({...o,hub:e.HUB,label:e.LABEL,rooms:{...o.rooms,company:e.ROOM}},null,1))' # re-run keeps joined projects and linked folders
  [ "${1:-}" != server ] || printf '%s' "$OUT" | sed -n 's/.*"nodeId": *"\([0-9a-f]*\)".*/\1/p' | head -1 > "$R/server-node"
  echo "$LABEL"

  say "5/5 Start and connect"
  [ "${NO_SERVICE:-0}" = 1 ] && { echo "files only (NO_SERVICE)"; exit 0; }
  if [ "${1:-}" = server ]; then # caffeinate: keep the server awake while on power
    service hub "<key>HUB_HOST</key><string>$IP</string>" /usr/bin/caffeinate -is "$R/node/bin/node" "$R/control/hub.mjs"
    for _ in $(seq 20); do curl -fsS -m 2 -o /dev/null -H "Authorization: Bearer $TOKEN" "$HUB/roster" 2>/dev/null && break; sleep 1; done
  fi
  : > "$R/node.log"; if [ "$OS" = linux ]; then linux_service; else service node "" "$R/node/bin/node" "$R/control/node.mjs"; fi
  for _ in $(seq 30); do grep -q "connected as" "$R/node.log" && break; sleep 1; done
  grep -q "connected as" "$R/node.log" || die "not connected yet, see $R/node.log"
  if [ ! -x "$CLAUDE" ]; then echo "NOTE: Claude Code not found: messages arrive, but nothing answers automatically. Install it, log in, run this line again."
  elif ! "$CLAUDE" auth status >/dev/null 2>&1; then echo "NOTE: Claude Code is not logged in: messages arrive, but nothing answers automatically. Run 'claude' once and log in."; fi
  printf '\nDONE. Connected machines:\n'; sleep 1; "$R/mesh" status
  printf '\nSend a test:  ~/ruflo-mesh/mesh ask company "salam, sab theek?"\nAll commands: ~/ruflo-mesh/mesh help\n'
  [ -z "$BOOT" ] || printf '\nWARNING: %s\n' "$BOOT"
  [ "${1:-}" = server ] && { printf '\nRun this ONE line on every other machine:\n\n  '; "$R/mesh" join-line; echo; }
  return 0
}
main "$@"
