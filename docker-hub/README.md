# Ruflo hub in Docker

The hub passes signed messages between machines and keeps the shared history. It runs no AI and needs no Claude login.

## 1. Start the hub (Windows, Linux or Mac)

Needed: Git, Docker running (on Windows: Docker Desktop with Linux containers), Tailscale or Headscale connected ([which one?](#tailscale-or-headscale)), about 5 GB free disk.

1. In PowerShell or a terminal:

```
git clone https://github.com/Alpharages/lore.git
cd lore/docker-hub
cp .env.example .env
```

2. Open `.env` and write this machine's own address from `tailscale ip -4`: `TAILSCALE_IP=100.x.y.z` (same setting for Headscale)
3. Run:

```
docker compose up -d --build
docker compose exec hub mesh join-line
```

The first command takes several minutes the first time. The second prints ONE line that connects other machines.
If it says the server is not ready, wait a minute and repeat it. **Treat that line like a password.**

## 2. Connect each Linux machine or Mac

Needed: the same Tailscale or Headscale network as the hub, Claude Code installed and logged in. On Ubuntu/Debian also:
`sudo apt install curl patch git openssl libatomic1`

Paste the line as the normal user, not root. It ends with `DONE` and the list of connected machines.
If it also prints a `WARNING`, do what it says: otherwise the machine does not come back after a reboot. Test:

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

## Tailscale or Headscale

Use either one. Headscale is a control server you host yourself; the machines still run the normal Tailscale app, so everything else in this guide stays the same.
The hub and all its machines must be on the same network: one Tailscale account or one Headscale server.

**Tailscale:** install the app on each machine and sign in.

**Headscale:** you need a running [Headscale server](https://headscale.net/stable/setup/requirements/) that all machines can reach over HTTPS. Lore does not install it.

1. On the Headscale server, make a user, look up its ID, and make a key (works once, for one hour) for each machine:

```
headscale users create lore
headscale users list
headscale preauthkeys create --user <ID>
```

2. Install the Tailscale app on each machine and connect it to your server (on Linux with `sudo`):

```
tailscale up --login-server https://headscale.example.com --auth-key <KEY>
```

Without a key, leave out `--auth-key` and follow the link it prints. More: [Windows](https://headscale.net/stable/usage/connect/windows/), [Mac](https://headscale.net/stable/usage/connect/apple/).

With no policy set, Headscale lets every machine reach every other one. If you use a policy, allow TCP port 47800 to the hub.

## Keep it running

- Docker Desktop: Settings > General > "Start Docker Desktop when you sign in". It normally starts only after someone signs in to Windows.
- Turn off sleep on this machine.
- If other machines say "server not reachable": check `tailscale status` on both sides, run `docker compose up -d` again (needed if Docker started before Tailscale), and allow TCP port 47800 in Windows Firewall on the Tailscale network only.

## Updates

The hub never sends code. Each machine takes Lore from GitHub at one exact commit and stays on it until a person changes it there.

- The join line contains the commit the hub was built from. Check it against [the merged commits](https://github.com/Alpharages/lore/commits/main) before you paste it.
- `~/ruflo-mesh/mesh update` shows the version of a machine. `mesh update <full commit id>` installs another one; it refuses anything that is not merged into `main`.
- Machines installed before this change: update the hub, then paste the new join line once on each machine. Identity, projects and messages are kept.

## Everyday commands (in this folder)

| Do | Command |
|---|---|
| See machines | `docker compose exec hub mesh status` |
| See problems | `docker compose logs --tail 50 hub` |
| Back up | `docker compose exec hub tar -czf /tmp/backup.tgz -C /data --exclude=./node --exclude=./tooling .` then `docker compose cp hub:/tmp/backup.tgz .` |
| Update the hub | `git pull`, then `docker compose up -d --build` |
| Update a machine | On that machine: `~/ruflo-mesh/mesh update <commit>` (see below) |
| Stop, keep data | `docker compose down` |

`docker compose down -v` deletes all messages, lessons and the hub's identity. Do not use it unless that is what you want.
The backup contains the hub's private identity and the join password: store it safely.
