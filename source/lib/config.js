// Settings. Precedence: real environment variables > config/local.json > built-in defaults.
// config/local.json is git-ignored, so passwords and keys never end up in source control.
// Example: { "PORT": 443, "TLS_CERT": "config/cert.pem", "TLS_KEY": "config/key.pem", "SMTP_HOST": "smtp.example.com" }
const fs = require('node:fs');
const path = require('node:path');

function load(baseDir) {
  const file = process.env.APPFORGE_CONFIG || path.join(baseDir, 'config', 'local.json');
  let loaded = null;
  if (fs.existsSync(file)) {
    let cfg;
    try { cfg = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new Error(`Settings file ${file} is not valid JSON: ${e.message}`); }
    for (const [k, v] of Object.entries(cfg)) {
      if (!/^[A-Z][A-Z0-9_]*$/.test(k)) continue;              // only setting names, nothing else
      if (process.env[k] === undefined && v !== null && typeof v !== 'object') process.env[k] = String(v);
    }
    loaded = file;
  }
  // Paths in settings are relative to the source folder.
  for (const k of ['DB', 'DATA_DIR', 'TLS_CERT', 'TLS_KEY', 'LOG_DIR', 'BACKUP_DIR'])
    if (process.env[k] && !path.isAbsolute(process.env[k])) process.env[k] = path.join(baseDir, process.env[k]);
  return { file: loaded };
}

// Automatic sign-in on this computer: opening AppForge here lands in the app as the local admin, without a sign-in
// page. Only ever for a local, non-production setup (HOST is this computer, no reverse proxy, NODE_ENV not
// "production"); on by default there. AUTO_LOGIN=false turns it off; AUTO_LOGIN=<email> signs in as that account.
// Returns null (off), 'admin' (the first admin) or an email.
function autoLogin() {
  const v = String(process.env.AUTO_LOGIN || '').trim(), low = v.toLowerCase();
  if (['false', '0', 'off', 'no'].includes(low)) return null;
  const local = ['127.0.0.1', 'localhost', '::1'].includes(process.env.HOST || '127.0.0.1') && process.env.TRUST_PROXY !== 'true' && process.env.NODE_ENV !== 'production';
  if (!local) return null;
  return !v || ['true', 'on', 'yes', '1', 'auto', 'admin'].includes(low) ? 'admin' : v;
}

// Things an admin should know about before going live. Shown on the System page and in /api/admin/system.
function warnings() {
  const w = [], prod = process.env.NODE_ENV === 'production';
  const tls = process.env.TLS_CERT && process.env.TLS_KEY, proxy = process.env.TRUST_PROXY === 'true';
  if (!tls && !proxy) w.push('Not using HTTPS. Set TLS_CERT and TLS_KEY, or run behind an HTTPS proxy and set TRUST_PROXY=true.');
  if ((process.env.HOST || '127.0.0.1') !== '127.0.0.1' && !tls && !proxy) w.push(`Listening on ${process.env.HOST} without HTTPS – passwords would travel unencrypted.`);
  if (!process.env.SMTP_HOST) w.push('Email is not set up (SMTP_HOST), so emails are only logged.');
  if (process.env.ALLOW_PRIVATE_WEBHOOKS === 'true') w.push('ALLOW_PRIVATE_WEBHOOKS is on – webhooks and scripts can reach internal addresses.');
  if (process.env.ALLOW_INSECURE_HTTP === 'true') w.push('ALLOW_INSECURE_HTTP is on – the production HTTPS check is disabled.');
  if (proxy && (process.env.HOST || '127.0.0.1') === '0.0.0.0') w.push('TRUST_PROXY is on while listening on all addresses – anyone who can reach the port directly can fake their IP address. Use HOST=127.0.0.1 behind the proxy.');
  if (!prod) w.push('NODE_ENV is not "production".');
  const auto = autoLogin();
  if (auto) w.push(`Automatic sign-in is on: anyone using this computer opens AppForge as ${auto === 'admin' ? 'the admin' : auto}, without a password (other devices still sign in). Set AUTO_LOGIN=false to require sign-in.`);
  else if (process.env.AUTO_LOGIN && !['false', '0', 'off', 'no'].includes(process.env.AUTO_LOGIN.trim().toLowerCase())) w.push('AUTO_LOGIN is ignored: automatic sign-in only works for a local, non-production setup (HOST on this computer, no TRUST_PROXY, NODE_ENV not "production").');
  return w;
}

module.exports = { load, warnings, autoLogin };
