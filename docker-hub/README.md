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

Every decision and every lesson waits for a person. First only the hub can approve: `docker compose exec hub mesh pending`, then `mesh approve <id>` or `mesh reject <id>` in the same way.
Whoever can run commands on the hub can approve, so run no agents on that machine that should not.

To let a person approve from their own machine:

1. That person runs `~/ruflo-mesh/mesh approver-key` there and chooses a passphrase. It prints one line with a key.
2. They give you that line themselves, by call or direct message. A program on their machine could have made another key; asking the person is what rules that out.
3. You run it on the hub: `docker compose exec hub mesh approver <machine> <key>`. To undo: `mesh approver remove <machine>`.

Each `approve`, `reject`, `allow` and `deny` on that machine then asks for the passphrase. A program there cannot approve without it.
This does not stop a hostile program that already runs as that same user: it could change Lore itself or watch the keyboard.

## 4. Projects

Every project is closed until an approver lets a machine in. On each machine that works on it: `~/ruflo-mesh/mesh project <name>`.
That prints a line with the machine's id. The person there gives you that line themselves, because a machine can choose any name. Then an approver runs `mesh allow <id> <name>` (`mesh deny` removes it, `mesh members` lists).
Decisions and lessons inside a project are approved on the hub, or on an approver machine that is itself in that project.

Agents read a folder only after someone links it with `mesh folder <project> <path>`. They get a copy without secret files, and with values that look like secrets blanked.
That filter is a safety net, not a guarantee: it can miss a secret in an unusual form. Keep real secrets out of Git.

## Remove a machine

```
docker compose exec hub mesh remove <machine>
```

It is shut out at once: no messages, no projects, no web screen, no approving. The join line is replaced too, so it cannot come back under a new name. Other machines stay connected.

- What the machine already received stays on it. Its earlier messages stay in the history.
- Lessons and decisions it approved wait for approval again. What it rejected stays rejected. Machines it had let into a project keep that access; the command lists them so you can check.
- The command also lists the machines that are still connected. Remove any you do not know: a machine that had the old join line could have joined twice.
- Undo: `mesh restore <machine>`. It then has no projects and cannot approve until you allow that again.

If only the join line leaked: `docker compose exec hub mesh new-join-line`. The old line stops working; connected machines are not affected.
Machines still on a version from before this change stay connected too, but `mesh status` fails there until they are updated.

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
- Update the hub first, then every machine soon after. Machines installed before 29 December 2026 need the new join line pasted once instead of `mesh update`. Identity, projects and messages are kept.
- After this update every lesson that nobody approved on the hub waits for approval, and approver machines need a key (section 3). Project access they gave before stays; check it with `mesh members`. Until a machine is updated, `mesh web` does not work there and it still uses lessons nobody approved and accepts approvals made without a passphrase.

## Everyday commands (in this folder)

| Do | Command |
|---|---|
| See machines | `docker compose exec hub mesh status` |
| See problems | `docker compose logs --tail 50 hub` |
| Back up | `(umask 077; docker compose exec -T hub tar -czf - -C /data --exclude=./node --exclude=./tooling . > ~/lore-hub-$(date +%F-%H%M%S).tgz)` |
| Update the hub | `git pull`, then `docker compose up -d --build` |
| Update a machine | On that machine: `~/ruflo-mesh/mesh update <commit>` (see below) |
| Stop, keep data | `docker compose down` |

`docker compose down -v` deletes all messages, lessons and the hub's identity. Do not use it unless that is what you want.
The backup contains the hub's private identity, the join password and all messages. Keep it outside any Git folder, encrypted, where only you can read it.
A restored backup also brings back access you took away after it was made. Right after a restore, run `mesh new-join-line` and repeat every `remove`, `deny` and `approver remove` since then.
