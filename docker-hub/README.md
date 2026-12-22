# Ruflo hub in Docker

The hub passes signed messages between machines and keeps the shared history. It runs no AI and needs no Claude login.

## 1. Start the hub (on the Windows machine)

Needed: Docker Desktop (Linux containers) running, Tailscale connected, about 5 GB free disk.

1. Open PowerShell in this folder. It must contain `bundle.tgz` and `install.sh`: in a git checkout, make them first with `bash mesh/make-hub-file.sh` from the repository root.
2. Copy `.env.example` to `.env` if there is no `.env`. Check that it holds this machine's own Tailscale address (`tailscale ip -4`):
   `TAILSCALE_IP=100.x.y.z`
3. Run:

```
docker compose up -d --build
docker compose exec hub mesh join-line
```

The first command takes several minutes the first time. The second prints ONE line that connects other machines.
If it says the server is not ready, wait a minute and repeat it. **Treat that line like a password.**

## 2. Connect each Linux machine or Mac

Needed: the same Tailscale network, Claude Code installed and logged in. On Ubuntu/Debian also:
`sudo apt install curl patch git openssl libatomic1`

Paste the line as the normal user, not root. It ends with `DONE` and the list of connected machines. Test:

```
~/ruflo-mesh/mesh ask company "hello, all good?"
```

## 3. Who approves

Decisions and suggested lessons wait for a person. First only the hub can approve. To let a person's machine do it:

```
docker compose exec hub mesh approver <machine-name>
```

On that machine: `~/ruflo-mesh/mesh pending`, then `mesh approve <id>` or `mesh reject <id>`.

## 4. Projects

Every project is closed until an approver lets a machine in. On each machine that works on it: `~/ruflo-mesh/mesh project <name>`.
Then an approver runs `mesh allow <machine> <name>` (`mesh deny` removes it, `mesh members` lists).
Decisions inside a project are approved on an approver machine that is itself in that project.

## 5. Web screen (read only)

On any connected machine run `~/ruflo-mesh/mesh web` and open the link it prints. It works once, within 10 minutes, and keeps you signed in for 12 hours.
You see only the projects that machine may use. From the hub (sees everything): `docker compose exec hub mesh web`.

## Keep it running

- Docker Desktop: Settings > General > "Start Docker Desktop when you sign in". It normally starts only after someone signs in to Windows.
- Turn off sleep on this machine.
- If other machines say "server not reachable": check Tailscale on both sides, run `docker compose up -d` again (needed if Docker started before Tailscale), and allow TCP port 47800 in Windows Firewall on the Tailscale network only.

## Everyday commands (in this folder)

| Do | Command |
|---|---|
| See machines | `docker compose exec hub mesh status` |
| See problems | `docker compose logs --tail 50 hub` |
| Back up | `docker compose exec hub tar -czf /tmp/backup.tgz -C /data --exclude=./node --exclude=./tooling .` then `docker compose cp hub:/tmp/backup.tgz .` |
| Update | replace the files (keep `.env`), then `docker compose up -d --build` |
| Stop, keep data | `docker compose down` |

`docker compose down -v` deletes all messages, lessons and the hub's identity. Do not use it unless that is what you want.
The backup contains the hub's private identity and the join password: store it safely.
