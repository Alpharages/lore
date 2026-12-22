// A cleaned copy of a project folder for the agent to read. The agent never gets the real folder: only files git tracks,
// without secret or data files, and with secret-looking values blanked. Self-check: node view.mjs --test
import { execFileSync } from 'node:child_process';
import { lstatSync, realpathSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';

const SKIP = /(^|\/)(\.env[^/]*|[^/]*\.env|\.envrc|\.npmrc|\.netrc|\.pgpass|\.htpasswd|\.git-credentials|id_(rsa|dsa|ecdsa|ed25519)[^/]*|[^/]*\.(pem|key|p8|p12|pfx|jks|keystore|kdbx|ppk|ovpn|mobileprovision|tfstate|tfvars|sqlite3?|db|dump|bak|csv|tsv|xlsx?|parquet)|[^/]*\.(tfstate|sql)\.[^/]+|[^/]*(credential|secret|service[-_]?account)[^/]*\.(json|ya?ml|toml|ini|txt|conf|properties)|\.(ssh|aws|gnupg|kube|docker|private|claude|codex|agents|serena|idea)\/.*)$/i;
const DUMP = /^(-- (PostgreSQL database|MySQL|MariaDB) dump|COPY \S+ .*FROM stdin|PRAGMA foreign_keys=OFF;\s*BEGIN)/mi; // database dumps hold real people's data, whatever the file is called
const SECRETS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(AKIA|ASIA)[A-Z0-9]{16}\b/g, /\bgh[pousr]_\w{20,}/g, /\bgithub_pat_\w{20,}/g, /\bglpat-[\w-]{15,}/g, /\bxox[abeoprs]-[\w-]{10,}/g, /\bAIza[\w-]{30,}/g,
  /\b(sk|pk|rk|whsec)[-_][\w-]{20,}/g, /\bSG\.[\w-]{15,}\.[\w-]{15,}/g, /\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]+/g,
  /(?<=:\/\/[^\s:/@'"]*:)[^\s@/'"]+(?=@)/g, // password inside a URL
  /(?<=(?:password|passwd|pwd|secret|token|api[-_]?key|access[-_]?key|private[-_]?key|credentials?)['"]?\s*[:=]\s*['"`])[^'"`\n]{6,}(?=['"`])/gi, // password = "..."
  /(?<=^\s*(?:export\s+|-\s+)?[A-Z0-9_]*(?:PASSWORD|PASSWD|SECRET|TOKEN|API_?KEY|ACCESS_KEY|PRIVATE_KEY)[A-Z0-9_]*\s*[:=]\s*)(?![$<{])[^\s'"]{6,}/gm, // KEY=value lines
];
export const redact = (s) => SECRETS.reduce((t, r) => t.replace(r, '[SECRET REMOVED]'), s);

export function makeView(src, dst, { maxFiles = 8000, maxFile = 400e3, maxTotal = 80e6 } = {}) {
  const root = realpathSync(src); rmSync(dst, { recursive: true, force: true }); mkdirSync(dst, { recursive: true, mode: 0o700 });
  const list = execFileSync('/usr/bin/git', ['-c', 'core.fsmonitor=false', '-C', root, 'ls-files', '-z', '--cached'], { encoding: 'utf8', maxBuffer: 1 << 27, timeout: 30000 }).split('\0').filter(Boolean);
  let files = 0, total = 0, skipped = 0;
  for (const f of new Set(list)) {
    let b; try {
      const p = join(root, f), s = lstatSync(p);
      if (SKIP.test(f) || !s.isFile() || s.size > maxFile || files >= maxFiles || total + s.size > maxTotal || realpathSync(p) !== root + sep + f) { skipped++; continue; } // no links: they could lead outside
      b = readFileSync(p);
    } catch { skipped++; continue; } // deleted or unreadable
    if (b.includes(0) || DUMP.test(b.toString('utf8'))) { skipped++; continue; } // binary or database dump
    const to = join(dst, f); mkdirSync(dirname(to), { recursive: true }); writeFileSync(to, redact(b.toString('utf8')), { mode: 0o600 }); files++; total += b.length;
  }
  return { files, skipped };
}

if (process.argv[2] === '--test') {
  const { mkdtempSync, symlinkSync, existsSync } = await import('node:fs'), { tmpdir } = await import('node:os'), assert = (await import('node:assert')).strict;
  const t = realpathSync(mkdtempSync(join(tmpdir(), 'mesh-view-'))), S = join(t, 'src'), D = join(t, 'out'), put = (f, c) => { mkdirSync(dirname(join(S, f)), { recursive: true }); writeFileSync(join(S, f), c); };
  const CAN = 'CANARY9f8e7d6c5b4a', bad = ['.env', '.env.local', 'apps/api/.env.production', 'prod.env', 'certs/server.key', 'a.pem', 'config/credentials.json', 'client-secrets.yaml', 'data/users.csv', 'x.sqlite', '.aws/config', '.npmrc', 'terraform.tfstate.backup'];
  for (const f of bad) put(f, CAN);
  put('backup.sql', `--\n-- PostgreSQL database dump\n--\nCOPY public.users (id, name) FROM stdin;\n1\t${CAN}\n`); put('.agents/skills/x.md', CAN);
  put('src/tax.ts', `export const TAX = 0.17;\nconst password = "${CAN}";\nconst url = "postgres://app:${CAN}@db/x";\nconst token = process.env.API_TOKEN;\n`);
  put('docker-compose.yml', `environment:\n  DB_PASSWORD: ${CAN}\n  - STRIPE_SECRET=${CAN}\n  API_TOKEN: \${API_TOKEN}\n`);
  put('src/key.ts', `k = \`-----BEGIN PRIVATE KEY-----\n${CAN}\n-----END PRIVATE KEY-----\`; const a = "ghp_${CAN}${CAN}"`);
  put('logo.png', Buffer.from([1, 0, 2])); put('big.txt', 'x'.repeat(500e3)); writeFileSync(join(t, 'outside.txt'), CAN); mkdirSync(join(t, 'outdir')); writeFileSync(join(t, 'outdir/in.txt'), CAN);
  symlinkSync('../outside.txt', join(S, 'link.txt')); put('dir/in.txt', 'ok');
  const git = (...x) => execFileSync('/usr/bin/git', ['-C', S, ...x], { stdio: 'ignore' }); git('init'); git('add', '-A', '-f'); put('untracked.txt', CAN);
  rmSync(join(S, 'dir'), { recursive: true }); symlinkSync('../outdir', join(S, 'dir')); // tracked folder swapped for a link
  makeView(S, D); const got = execFileSync('/usr/bin/find', [D, '-type', 'f'], { encoding: 'utf8' }).trim().split('\n').map((f) => f.slice(D.length + 1)).sort();
  assert.deepEqual(got, ['docker-compose.yml', 'src/key.ts', 'src/tax.ts']);
  const text = got.map((f) => readFileSync(join(D, f), 'utf8')).join('\n'); assert(!text.includes(CAN), text); assert(text.includes('TAX = 0.17') && text.includes('process.env.API_TOKEN') && text.includes('${API_TOKEN}'));
  assert(!existsSync(join(D, '.git'))); rmSync(t, { recursive: true }); console.log('view self-check passed');
}
