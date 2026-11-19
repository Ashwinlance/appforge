// Feature #44 – production deployment: HTTPS, proxy handling, production safety checks, service scripts.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const tls = require('node:tls');
const crypto = require('node:crypto');
const http = require('node:http');
const { spawnSync, spawn } = require('node:child_process');
const { startServer, pw } = require('./helpers');

const ROOT = path.join(__dirname, '..');
const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'appforge-cert-'));
const CERT = path.join(certDir, 'cert.pem'), KEY = path.join(certDir, 'key.pem');
const ssl = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', KEY, '-out', CERT, '-days', '1', '-subj', '/CN=localhost',
  '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost'], { encoding: 'utf8' });
const noSsl = ssl.status === 0 ? false : 'openssl is not installed, so no test certificate can be made';
after(() => fs.rmSync(certDir, { recursive: true, force: true }));

// Some antivirus products (e.g. Avast "HTTPS scanning") intercept TLS even on localhost and re-sign certificates.
// Detect that: if the certificate we receive isn't the server's, strict checking can't work on this machine.
let strict = true;
function probe(port) {
  return new Promise((resolve, reject) => {
    const c = tls.connect({ host: '127.0.0.1', port, servername: 'localhost', rejectUnauthorized: false }, () => {
      const got = c.getPeerX509Certificate(), mine = new crypto.X509Certificate(fs.readFileSync(CERT));
      c.end(); resolve({ same: got.fingerprint256 === mine.fingerprint256, issuer: got.issuer.split('\n').join(', ') });
    });
    c.on('error', reject);
  });
}
// HTTPS request that trusts only our test certificate (real certificate checking, not "ignore errors").
function req(port, method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const r = https.request({ host: '127.0.0.1', port, method, path: p, ca: fs.readFileSync(CERT), servername: 'localhost', rejectUnauthorized: strict,
      headers: { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), Origin: `https://127.0.0.1:${port}`, ...headers } }, (res) => {
      let t = ''; res.on('data', (d) => (t += d)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: t }));
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
const plain = (port, p, headers = {}) => new Promise((resolve, reject) => { http.get({ host: '127.0.0.1', port, path: p, headers }, (res) => { res.resume(); resolve({ status: res.statusCode, headers: res.headers }); }).on('error', reject); });
// Run the server and expect it to refuse to start.
function startFails(env) {
  return new Promise((resolve) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appforge-fail-'));
    const p = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env: { ...process.env, PORT: '1', DB: path.join(dir, 't.db'), DATA_DIR: path.join(dir, 'd'), APPFORGE_CONFIG: path.join(dir, 'none.json'), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (out += d));
    const t = setTimeout(() => p.kill(), 15000);
    p.on('exit', (code) => { clearTimeout(t); fs.rmSync(dir, { recursive: true, force: true }); resolve({ code, out }); });
  });
}

test('#44 HTTPS: valid certificate, HSTS, Secure session cookie, HTTP→HTTPS redirect', { skip: noSsl }, async (t) => {
  const redirectPort = 20000 + Math.floor(Math.random() * 20000);
  const srv = await startServer({ TLS_CERT: CERT, TLS_KEY: KEY, HTTP_REDIRECT_PORT: String(redirectPort) });
  try {
    const pr = await probe(srv.port);
    if (!pr.same) { strict = false; t.diagnostic(`TLS on this machine is intercepted (certificate re-signed by: ${pr.issuer}); certificate validation skipped, other HTTPS checks still run`); }
    const h = await req(srv.port, 'GET', '/health');
    assert.equal(h.status, 200);
    assert.match(h.headers['strict-transport-security'], /max-age=\d+/);
    const s = await req(srv.port, 'POST', '/api/setup', { name: 'Admin', email: 'a@t.local', password: pw() });
    assert.equal(s.status, 201, s.body);
    assert.match(s.headers['set-cookie'][0], /; Secure/);
    assert.match(s.headers['set-cookie'][0], /HttpOnly/);
    const r = await plain(redirectPort, '/some/page?x=1', { Host: 'example.test' });
    assert.equal(r.status, 301);
    assert.equal(r.headers.location, `https://example.test:${srv.port}/some/page?x=1`);
    // plain HTTP on the HTTPS port does not work
    await assert.rejects(plain(srv.port, '/health').then((x) => { if (x.status) throw new Error('answered'); }));
  } finally { await srv.stop(); }
});

test('#44 a missing certificate stops the server with a clear message', async () => {
  const r = await startFails({ TLS_CERT: path.join(certDir, 'nope.pem'), TLS_KEY: KEY });
  assert.equal(r.code, 1); assert.match(r.out, /certificate or key/);
});

test('#44 production refuses plain HTTP on a public address', async () => {
  const r = await startFails({ NODE_ENV: 'production', HOST: '0.0.0.0', TLS_CERT: '', TLS_KEY: '', TRUST_PROXY: '' });
  assert.equal(r.code, 1);
  assert.match(r.out, /Refusing to start/);
});

test('#44 without TRUST_PROXY, forwarded headers are ignored (no IP spoofing past the login lockout, no fake HTTPS)', async () => {
  const srv = await startServer({ TRUST_PROXY: '' });
  try {
    const c = srv.client(), P = pw();
    await c('POST', '/api/setup', { name: 'Admin', email: 'a@t.local', password: P });
    for (let i = 0; i < 10; i++) await c('POST', '/api/login', { email: 'a@t.local', password: 'wrong' }, { 'X-Forwarded-For': `10.0.0.${i}` });
    const r = await c('POST', '/api/login', { email: 'a@t.local', password: P }, { 'X-Forwarded-For': '10.9.9.9' });
    assert.equal(r.status, 429, 'a new X-Forwarded-For does not reset the lockout');
    const c2 = srv.client();
    const s = await c2('POST', '/api/login', { email: 'nobody@t.local', password: 'x' }, { 'X-Forwarded-Proto': 'https' });
    assert.equal(s.status, 401);
    const h = await c2('GET', '/health', undefined, { 'X-Forwarded-Proto': 'https' });
    assert.equal(h.headers.get('strict-transport-security'), null);
  } finally { await srv.stop(); }
});

test('#44 with TRUST_PROXY, each visitor is told apart by X-Forwarded-For and HTTPS is recognised', async () => {
  const srv = await startServer({ TRUST_PROXY: 'true' });
  try {
    const c = srv.client(), P = pw();
    await c('POST', '/api/setup', { name: 'Admin', email: 'a@t.local', password: P });
    for (let i = 0; i < 10; i++) await c('POST', '/api/login', { email: 'a@t.local', password: 'wrong' }, { 'X-Forwarded-For': '203.0.113.5' });
    assert.equal((await c('POST', '/api/login', { email: 'a@t.local', password: P }, { 'X-Forwarded-For': '203.0.113.5' })).status, 429, 'the attacker is locked out');
    const ok = await c('POST', '/api/login', { email: 'a@t.local', password: P }, { 'X-Forwarded-For': '198.51.100.7', 'X-Forwarded-Proto': 'https' });
    assert.equal(ok.status, 200, 'another visitor behind the same proxy can still sign in');
    assert.match(ok.headers.get('set-cookie'), /; Secure/);
    // the client can't pick its own address: the proxy appends the real one last, and that is what counts
    const spoof = await c('POST', '/api/login', { email: 'a@t.local', password: P }, { 'X-Forwarded-For': '198.51.100.7, 203.0.113.5' });
    assert.equal(spoof.status, 429);
    const audit = (await c('GET', '/api/admin/audit?action=auth.login')).body.entries;
    assert.equal(audit[0].ip, '198.51.100.7', 'audit log records the visitor, not the proxy');
  } finally { await srv.stop(); }
});

test('#44 service files: Windows scripts parse, systemd unit is hardened, example settings hold no secrets', () => {
  const dep = path.join(ROOT, 'deploy');
  for (const f of ['windows/install-service.ps1', 'windows/uninstall-service.ps1', 'linux/appforge.service', 'linux/install.sh', 'nginx/appforge.conf']) assert.ok(fs.existsSync(path.join(dep, f)), f);
  if (process.platform === 'win32') {
    for (const f of ['install-service.ps1', 'uninstall-service.ps1']) {
      const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        `$e=$null;[void][System.Management.Automation.Language.Parser]::ParseFile('${path.join(dep, 'windows', f)}',[ref]$null,[ref]$e);if($e){$e|%{$_.Message};exit 1}`], { encoding: 'utf8' });
      assert.equal(r.status, 0, `${f}: ${r.stdout}${r.stderr}`);
    }
    // dry run prints what it would register, without changing anything
    const dry = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(dep, 'windows', 'install-service.ps1'), '-WhatIf'], { encoding: 'utf8' });
    assert.equal(dry.status, 0, dry.stdout + dry.stderr);
    assert.match(dry.stdout, /server\.js/); assert.match(dry.stdout, /would register/i);
  }
  const sh = spawnSync('bash', ['-n', path.join(dep, 'linux', 'install.sh')], { encoding: 'utf8' });
  if (!sh.error) assert.equal(sh.status, 0, 'install.sh syntax: ' + sh.stderr);
  const unit = fs.readFileSync(path.join(dep, 'linux', 'appforge.service'), 'utf8');
  for (const d of ['User=appforge', 'NoNewPrivileges=true', 'ProtectSystem=strict', 'PrivateTmp=true', 'Restart=on-failure', 'Environment=NODE_ENV=production', 'ReadWritePaths='])
    assert.ok(unit.includes(d), 'systemd unit has ' + d);
  const ex = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'local.example.json'), 'utf8'));
  for (const [k, v] of Object.entries(ex)) if (/PASS|KEY|SECRET|TOKEN/.test(k) && !/^(TLS_KEY)$/.test(k)) assert.equal(v, '', `${k} must be empty in the example`);
});
