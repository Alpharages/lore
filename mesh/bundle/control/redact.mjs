// Blanks secret-looking values in text an agent reads (a project's files) and in what it answers. It is a safety net, not a guarantee.
// Every pattern starts at a fixed place (a word start, "://", ...), so a huge or hostile file cannot make it slow.
const GONE = '[SECRET_REMOVED]'; // one word, so a second pass sees it as a value that is already gone
const BLOCKS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /(?<![\w-])(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, /(?<![\w-])(?:gh[pousr]_|github_pat_|npm_|hf_|dop_v1_|shp(?:at|ss|ca|pa)_)\w{20,}/g,
  /(?<![\w-])(?:glpat-|pypi-|xapp-|xox[abeoprs]-|(?:sk|pk|rk|whsec)[-_])[\w-]{10,}/g, /(?<![\w-])(?:AIza[\w-]{30,}|ya29\.[\w-]{20,}|AGE-SECRET-KEY-\w{20,})/g,
  /(?<![\w-])SG\.[\w-]{15,}\.[\w-]{15,}/g, /(?<![\w-])eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]*/g,
  /(?<=hooks\.slack\.com\/services\/)[\w/]{10,200}/g,
];
const CODE = /\.([cm]?[jt]sx?|vue|svelte|py|rb|go|rs|java|kts?|scala|swift|dart|c|cc|cpp|h|hpp|cs|php|sql|graphql|prisma|proto|html?|s?css|less|ex|exs|lua|r)$/i;
const CONFIG = /(^|\/)[^/]*(\.(ya?ml|toml|ini|cfg|cnf|conf|config|properties|env|tf|hcl)|env[^/.]*|dockerfile[^/]*)$/i;

// Does a name like DB_PASSWORD, authToken or "api-key" hold a secret? tokenType, max_tokens and password_length do not.
const ONE = new Set(['password', 'passwords', 'passwd', 'pwd', 'passphrase', 'passcode', 'secret', 'secrets', 'token', 'credential', 'credentials', 'apikey', 'accesskey', 'privatekey', 'secretkey', 'authkey', 'authtoken', 'accesstoken', 'dbpassword', 'dbpass', 'pgpassword']);
const KEYS = new Set(['api', 'access', 'private', 'secret', 'auth', 'account', 'encryption', 'signing', 'master', 'service']);
const HARMLESS = new Set(['type', 'types', 'url', 'uri', 'endpoint', 'length', 'count', 'limit', 'ttl', 'expiry', 'expires', 'expiration', 'label', 'placeholder', 'regex', 'pattern', 'field', 'header', 'min', 'max', 'policy', 'enabled', 'required', 'status', 'state', 'kind', 'name', 'path', 'file', 'dir']);
const PASS_OF = new Set(['db', 'user', 'admin', 'root', 'smtp', 'mail', 'mysql', 'pg', 'ftp', 'redis', 'login', 'my']); // "pass" alone is mostly a test result
const secretName = (name) => {
  const w = name.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2').toLowerCase().split(/[^a-z\d]+/).filter(Boolean).map((x) => x.replace(/\d+$/, ''));
  return !HARMLESS.has(w.at(-1)) && w.some((x, i) => ONE.has(x) || /(password|passwd|secret|apikey)$/.test(x) || (x === 'key' && KEYS.has(w[i - 1])) || (x === 'pass' && PASS_OF.has(w[i - 1])));
};
// A value that only points to a secret, or is no value at all.
const POINTER = /^(?:\$\{\{[^}]*\}\}|\$\{[\w.$()[\]]+(?::?\?[^}]*)?\}|\$\w+|\$\([^)]*\)|\{\{[^}]*\}\}|%\w+%|<[\w .-]+>|null|~|none|nil|undefined|true|false|inherit|\*+|\.{3}|\[SECRET_REMOVED\])$/i;
const TYPE = /^(?:string|str|number|int|bool|boolean|bytes|buffer|any|unknown|never|void|object|optional|required|text|varchar|char)\b[\s\[\]|?;,)(\w<>]*$/i;
const mask = (v) => (!v || POINTER.test(v) ? v : GONE);

const QUOTED = /(?<![\w.$-])([\w.$-]{2,100})(\\?["'`]?\]?[ \t]{0,20}(?::[ \t]{0,5}[\w<>[\]| ]{1,40}=(?!=)|=>|:=|[:=](?![:=>]))[ \t]{0,20}[a-zA-Z]{0,2})("(?:[^"\\\n]|\\.){0,4000}"?|'(?:[^'\\\n]|\\.){0,4000}'?|`(?![\s.,)])(?:[^`\\\n]|\\.){0,4000}`)/g;
const BARE = /(?<![\w.$-])([\w.$-]{2,100})(["'`]?[ \t]{0,20}[:=](?![:=>])[ \t]{0,20})(\$\{\{[^}\n]{0,200}\}\}|[^\s"'`][^\s]{0,1000})/g;
// Like replace, but where the name is harmless it goes on right after the "=", so a secret inside the value is still found.
function each(re, s, fn) {
  let out = '', from = 0; re.lastIndex = 0;
  for (let m; (m = re.exec(s)); ) { const x = fn(...m); if (x == null) { re.lastIndex = m.index + m[1].length + m[2].length; continue; } out += s.slice(from, m.index) + x; from = re.lastIndex; }
  return out + s.slice(from);
}
const PARAM = /(?<=[;?&])([ \t]{0,5}[\w][\w .-]{1,40}=(?!=))(\{[^}\n]{0,500}\}?|"[^"\n]{0,500}"?|'[^'\n]{0,500}'?|[^;&\s"'`]{1,500})/g;
const looksCode = (v) => /^(?:await|new|typeof)$|^[\w$.!]+[([]/.test(v) || /^(?:[A-Za-z_$][\w$]*\??\.)+[A-Za-z_$][\w$]*[!;,)]*$/.test(v) || /^[{([]/.test(v);

function config(text) { // name: value and NAME=value, the whole rest of the line; also YAML blocks and Kubernetes' name/value pairs
  let block = -1, named = false;
  return text.split('\n').map((line) => {
    const indent = line.search(/\S/); if (indent < 0) return line;
    if (block >= 0) { if (indent > block) return line.slice(0, indent) + GONE; block = -1; }
    const m = /^([ \t]*(?:-[ \t]+)?(?:export[ \t]+|set[ \t]+|ENV[ \t]+|ARG[ \t]+)?["']?)([\w.$/-]{1,200})(["']?[ \t]*[:=][ \t]*)(.*)$/i.exec(line); if (!m) return line;
    const [, before, name, sep, rest] = m, value = rest.replace(/\r$/, ''), hit = secretName(name) || (named && /^value$/i.test(name));
    named = /^name$/i.test(name) && secretName(value.replace(/["']/g, ''));
    if (!hit) return line;
    if (/^[|>][+-]?\d?[ \t]*(#.*)?$/.test(value)) { block = indent; return line; }
    const q = /^(["'])(.*)\1[ \t]*,?$/.exec(value), v = (q ? q[2] : (value.search(/[ \t]#/) < 0 ? value : value.slice(0, value.search(/[ \t]#/)))).trim();
    if (!v || POINTER.test(v) || /^\d{1,3}$/.test(v) && /[:=]/.test(sep) && !/pass|pwd|pin/i.test(name) || /^[{[]/.test(v)) return line; // {...} and [...]: the general rules look inside
    return before + name + sep + (q ? q[1] + GONE + q[1] : GONE);
  }).join('\n');
}
function url(all) { // user:password@host, up to the last @ of the host part; database addresses often hold raw / # ? in the password
  const db = /^(?:postgres|postgresql|mysql|mariadb|mongodb|redis|rediss|amqp|amqps|mssql|sqlserver|clickhouse|[\w]+\+\w+)/i.test(all), start = all.indexOf('://') + 3;
  const host = db ? all.length : start + (all.slice(start).search(/[/?#]/) + 1 || Infinity) - 1, at = all.slice(0, host).lastIndexOf('@'); if (at < start) return all;
  const user = all.slice(start, at), c = user.indexOf(':');
  return c < 0 ? (user.length >= 20 && !POINTER.test(user) ? all.slice(0, start) + GONE + all.slice(at) : all) : all.slice(0, start + c + 1) + mask(user.slice(c + 1)) + all.slice(at);
}
// A random-looking run of 32+ characters: upper case, lower case and digits, changing kind all the time, as names and paths do not.
function random(run) {
  run = run.replace(/[0-9a-f]{32,}/g, ''); // hashes inside a path
  if (run.length < 32 || !/[a-z]/.test(run) || !/[A-Z]/.test(run) || run.replace(/\D/g, '').length < 3) return false;
  const kind = (c) => (c >= 'a' && c <= 'z' ? 0 : c >= 'A' && c <= 'Z' ? 1 : c >= '0' && c <= '9' ? 2 : 3); let n = 0;
  for (let i = 1; i < run.length; i++) if (kind(run[i]) !== kind(run[i - 1])) n++;
  return n >= run.length * 0.4;
}

// file: the path of the text, when it is a file. It decides how a name with an unquoted value is read.
export function redact(input, file = '') {
  let s = String(input); for (const r of BLOCKS) s = s.replace(r, GONE);
  s = s.replace(/(?<![\w+.-])[a-z][\w+.-]{1,30}:\/\/[^\s"'`<>]{1,2000}/gi, url);
  s = s.replace(/(?<!\w)((?:proxy-)?authorization\\?["'`]?\]?[ \t]{0,5}[:=,]?[ \t]{0,5}(\\?["'`])?((?:bearer|basic|token|digest)[ \t]{1,5})?)([^\s"'`\\]+)/gi, (m, a, quote, scheme, v) => (/^(?:\$|\{|\[SECRET_)/.test(v) || (scheme ? /^(?:header|auth|scheme|token)/i.test(v) : !/[:=,]/.test(a) || !/\d/.test(v) || (!quote && looksCode(v))) ? m : a + GONE));
  s = s.replace(/((?<!\w)bearer[ \t]{1,5})([\w.~+/=-]{12,})/gi, (m, a, v) => (/\d/.test(v) ? a + GONE : m));
  s = s.replace(PARAM, (m, a, v) => (secretName(a.slice(0, -1)) ? a + mask(v) : m));
  if (CONFIG.test(file)) s = config(s);
  // <password>x</password>, name="password" value="x", getenv("PASSWORD", "x"), env.PASSWORD || "x", SQL, and passwords given to commands
  s = s.replace(/(<([\w:.-]{2,60})(?:[ \t][^<>\n]{0,200})?>)([^<\n]{1,500})(?=<\/)/g, (m, a, name, v) => (secretName(name) && !looksCode(v) ? a + mask(v.trim()) : m));
  s = s.replace(/(\b(?:key|name)=["']([\w:.-]{2,100})["'][ \t]{1,5}value=["'])([^"'\n]{1,500})/gi, (m, a, name, v) => (secretName(name) ? a + mask(v) : m));
  s = s.replace(/((?:getenv|environ\.get|env\.get|env\.fetch|env|config)\([ \t]{0,5}["']([\w.-]{2,100})["'][ \t]{0,5},[ \t]{0,5}["'])([^"'\n]{1,500})/gi, (m, a, name, v) => (secretName(name) ? a + mask(v) : m));
  s = s.replace(/(\benv(?:\.|\[["'])([\w]{2,100})(?:["']\])?[ \t]{0,5}(?:\|\||\?\?|or)[ \t]{0,5}["'`])([^"'`\n]{1,500})/gi, (m, a, name, v) => (secretName(name) ? a + mask(v) : m));
  s = s.replace(/(\b(?:password|identified[ \t]+(?:with[ \t]+\w{1,40}[ \t]+)?by)[ \t]{1,5}[eE]?')((?:[^'\\\n]|''|\\.){1,500})/gi, (m, a, v) => a + mask(v));
  s = s.replace(/([ \t](?:-u|--user|--proxy-user)[ \t=]{0,3}["']?[^\s:"'$]{1,100}:)([^\s"']{1,500})/g, (m, a, v, at) => { const line = s.slice(Math.max(0, at - 1000), at); return /\b(?:curl|wget|http)\b/i.test(line.slice(line.lastIndexOf('\n') + 1)) ? a + mask(v) : m; });
  s = s.replace(/(\bsshpass[ \t]{1,5}-p[ \t]{0,5}["']?|\bmysql(?:dump|admin)?\b[^\n|;&]{0,200}?[ \t]-p)([^\s"']{1,500})/g, (m, a, v) => a + mask(v));
  s = s.replace(/([ \t]--?([a-z][\w-]{1,60})[ \t]{1,5}["']?)([^\s"'-][^\s"']{0,500})/gi, (m, a, name, v) => (secretName(name) && !CODE.test(file) ? a + mask(v) : m)); // --password x
  s = s.replace(/((?<!\w)(?:set-)?cookie["']?[ \t]{0,5}[:=][ \t]{0,5}["']?)([^\s"'][^\n"']{0,4000})/gi, (m, a, v) => a + v.replace(/=([^;\s]{16,})/g, (x, y) => (/\d/.test(y) && !looksCode(y) ? `=${GONE}` : x)));
  s = s.replace(/(\bauth[ \t]{0,3}=[ \t]{0,3}\([ \t]{0,5}["'][^"'\n]{0,200}["'][ \t]{0,5},[ \t]{0,5}["'])([^"'\n]{1,500})/g, (m, a, v) => a + mask(v)); // auth=("user", "x")
  s = s.replace(/("_?auth"[ \t]{0,5}:[ \t]{0,5}")([\w+/=]{8,4000})(?=")/g, (m, a) => a + GONE); // Docker's config.json
  s = s.replace(/^([ \t]{0,20}(?:requirepass|masterauth)[ \t]{1,5}["']?)([^\s"']{1,500})/gim, (m, a, v) => a + mask(v)); // Redis
  s = each(QUOTED, s, (m, name, sep, v) => {
    const inner = v.slice(1, v.length > 1 && v.at(-1) === v[0] ? -1 : undefined); if (!secretName(name)) return null;
    if (!inner.trim() || POINTER.test(inner) || (CODE.test(file) && /^['"]?token$/i.test(name) && /^(?:[a-z]{1,8}|\W{1,3})$/i.test(inner))) return m; // a parser's token: "return"
    return name + sep + v[0] + GONE + v[0];
  });
  s = each(BARE, s, (m, name, sep, v) => {
    if (!secretName(name)) return null;
    const bare = v.replace(/[;,)\]}]+$/, ''); if (!bare || POINTER.test(bare) || POINTER.test(v.replace(/[;,)'"`]+$/, '')) || TYPE.test(bare) || looksCode(v)) return null;
    if (CODE.test(file) && !(/^[:=]$/.test(sep) && /\d/.test(bare) && /[a-z]/i.test(bare))) return null; // in code a bare word is a variable, unless it is written like password=hunter2
    return name + sep + GONE + v.slice(bare.length);
  });
  return s.replace(/(?<![\w+/=-])[\w+/=-]{32,}/g, (m, at) => (/(?:sha\d+-|h1:|sha\d+:)$/.test(s.slice(Math.max(0, at - 8), at)) || /^sha\d+-/.test(m) ? m : random(m) ? GONE : m));
}
