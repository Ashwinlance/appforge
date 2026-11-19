// Outgoing HTTP with SSRF protection – used by webhooks (server.js) and by script HTTP calls (script-worker.js).
// Requests may not reach this machine or private networks (127/8, 10/8, 172.16/12, 192.168/16, 169.254/16 incl.
// cloud metadata, CGNAT, IPv6 loopback/local…). The check runs on the address actually connected to (via
// `lookup`), so DNS tricks can't get around it, and redirects are never followed.
// ALLOW_PRIVATE_WEBHOOKS=true turns the check off (local testing only).
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const dns = require('node:dns');

const allowPrivate = () => process.env.ALLOW_PRIVATE_WEBHOOKS === 'true';
const privateNets = new net.BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]]) privateNets.addSubnet(a, p, 'ipv4');
for (const [a, p] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) privateNets.addSubnet(a, p, 'ipv6');

function isPrivateIp(ip) {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip); if (mapped) ip = mapped[1];
  const fam = net.isIP(ip);
  return !fam || privateNets.check(ip, fam === 4 ? 'ipv4' : 'ipv6');
}
const blockedError = (host, ip) => Object.assign(new Error(`blocked: ${host} is a private or local address${ip && ip !== host ? ` (${ip})` : ''}`), { code: 'EBLOCKED' });
function guardedLookup(hostname, opts, cb) {
  dns.lookup(hostname, { all: true }, (err, addrs) => {
    if (err) return cb(err);
    const bad = !allowPrivate() && addrs.find((x) => isPrivateIp(x.address));
    if (bad) return cb(blockedError(hostname, bad.address));
    if (opts && opts.all) return cb(null, addrs);
    cb(null, addrs[0].address, addrs[0].family);
  });
}
// request(method, url, { body, headers, timeoutMs = 10000, maxBytes = 1 MB }) → { status, body (parsed JSON or text) }
function request(method, url, { body, headers = {}, timeoutMs = 10000, maxBytes = 1048576 } = {}) {
  return new Promise((resolve, reject) => {
    let u; try { u = new URL(url); } catch { return reject(new Error('invalid URL')); }
    if (!/^https?:$/.test(u.protocol)) return reject(new Error('only http and https URLs are allowed'));
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) && !allowPrivate() && isPrivateIp(host)) return reject(blockedError(host)); // IP literals skip `lookup`
    const h = { 'User-Agent': 'AppForge/1', ...Object.fromEntries(Object.entries(headers).filter(([k]) => /^[\w-]+$/.test(k)).map(([k, v]) => [k, String(v)])) };
    if (body != null && body !== '') { h['Content-Length'] = Buffer.byteLength(body); if (!Object.keys(h).some((k) => k.toLowerCase() === 'content-type')) h['Content-Type'] = 'application/json'; }
    const req = (u.protocol === 'https:' ? https : http).request(u, { method, headers: h, lookup: guardedLookup, timeout: timeoutMs }, (res) => {
      const chunks = []; let size = 0;
      res.on('data', (c) => { size += c.length; if (size > maxBytes) req.destroy(new Error(`response larger than ${Math.round(maxBytes / 1024)} KB`)); else chunks.push(c); });
      res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); let parsed = text; try { parsed = JSON.parse(text); } catch {} resolve({ status: res.statusCode, body: parsed, headers: res.headers }); });
    });
    req.on('timeout', () => req.destroy(new Error(`timed out after ${Math.round(timeoutMs / 1000)} seconds`)));
    req.on('error', reject);
    req.end(body == null || body === '' ? undefined : body);
  });
}
// Webhooks: POST JSON, resolve with the status code.
const postWebhook = (url, body) => request('POST', url, { body, headers: { 'Content-Type': 'application/json', 'User-Agent': 'AppForge-Webhook/1' }, timeoutMs: 5000, maxBytes: 65536 }).then((r) => r.status);

module.exports = { isPrivateIp, guardedLookup, request, postWebhook };
