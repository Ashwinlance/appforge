// Structured logging: one JSON object per line in LOG_DIR/appforge-YYYY-MM-DD.log, kept for LOG_RETENTION_DAYS
// (default 14), plus the last 1,000 entries in memory for the admin System page.
// Never log passwords, tokens or record contents – callers pass only ids and short messages.
const fs = require('node:fs');
const path = require('node:path');

let dir = null, retention = 14, stream = null, streamDay = '';
const recent = [];
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
let minLevel = LEVELS.info;

function init(logDir) {
  dir = logDir;
  retention = Math.max(1, +process.env.LOG_RETENTION_DAYS || 14);
  minLevel = LEVELS[process.env.LOG_LEVEL] || LEVELS.info;
  fs.mkdirSync(dir, { recursive: true });
  prune();
}
function day() { return new Date().toISOString().slice(0, 10); }
function file() {
  const d = day();
  if (!stream || streamDay !== d) {
    stream?.end();
    streamDay = d;
    stream = fs.createWriteStream(path.join(dir, `appforge-${d}.log`), { flags: 'a' });
    prune();
  }
  return stream;
}
function prune() {
  if (!dir) return;
  const cutoff = Date.now() - retention * 864e5;
  for (const f of fs.readdirSync(dir)) {
    const m = /^appforge-(\d{4}-\d{2}-\d{2})\.log$/.exec(f);
    if (m && Date.parse(m[1]) < cutoff) fs.rmSync(path.join(dir, f), { force: true });
  }
}
function write(level, msg, fields = {}) {
  if (LEVELS[level] < minLevel) return;
  const entry = { t: new Date().toISOString(), level, msg: String(msg).slice(0, 2000), ...fields };
  if (fields.err instanceof Error) entry.err = { message: fields.err.message, stack: String(fields.err.stack || '').split('\n').slice(0, 6).join('\n') };
  recent.push(entry); if (recent.length > 1000) recent.shift();
  const line = JSON.stringify(entry);
  if (dir) file().write(line + '\n');
  if (level === 'error' || level === 'warn' || process.env.LOG_CONSOLE === 'true') (level === 'error' ? console.error : console.log)(line);
}
const log = {
  init, debug: (m, f) => write('debug', m, f), info: (m, f) => write('info', m, f),
  warn: (m, f) => write('warn', m, f), error: (m, f) => write('error', m, f),
  recent: (n = 200, level) => recent.filter((e) => !level || LEVELS[e.level] >= LEVELS[level]).slice(-n).reverse(),
  close: () => stream?.end(),
};
module.exports = log;
