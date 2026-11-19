// Feature #34 – more field types: file, image, subform, rich text, signature, address.
//   POST /api/apps/:app/files?name=report.pdf   raw body (the file), any Content-Type   → { id, name, size, type, kind }
//   GET  /api/files/:id                          download (inline for images, attachment for everything else)
// Uploads are stored under DATA_DIR/uploads/<random id> – never under a name the user chose. The real type is taken
// from the file's first bytes, not from what the browser claims. A file can only be put into a record by the person
// who uploaded it (or copied from a record that already has it), and only within the same app. Unused uploads are
// removed after a day. Downloads need access to the app; the 128-bit random id works as the key, and ids are only
// shown to people who can see the record and field.
// Values: file/image → {id, name, size, type}; subform → [{_id, …sub-fields}]; richtext → sanitized HTML;
//         signature → "data:image/png;base64,…"; address → {street, city, state, postal, country}.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');
const Rich = require('../public/richtext.js');

const MAX_BYTES = Math.max(0.01, +process.env.UPLOAD_MAX_MB || 10) * 1024 * 1024;
const KEEP_UNUSED_MS = +process.env.UPLOAD_KEEP_UNUSED_MS || 864e5;      // unused uploads are deleted after this (default 1 day)
const PURGE_EVERY_MS = +process.env.UPLOAD_PURGE_INTERVAL_MS || 3600e3;
const TYPES = new Set(['file', 'image', 'subform', 'richtext', 'signature', 'address']);
const SUB_TYPES = new Set(['text', 'textarea', 'number', 'decimal', 'currency', 'date', 'email', 'dropdown', 'checkbox', 'formula']);
const ADDRESS = ['street', 'city', 'state', 'postal', 'country'];
// Magic numbers of the types we recognise. Anything else is stored as application/octet-stream.
const SNIFF = [
  [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'image/png', 'image'],
  [[0xff, 0xd8, 0xff], 'image/jpeg', 'image'],
  [[0x47, 0x49, 0x46, 0x38], 'image/gif', 'image'],
  [[0x25, 0x50, 0x44, 0x46, 0x2d], 'application/pdf', 'file'],
  [[0x50, 0x4b, 0x03, 0x04], 'application/zip', 'file'],          // also docx/xlsx/pptx
];
function sniff(buf) {
  for (const [sig, type, kind] of SNIFF) if (sig.every((b, i) => buf[i] === b)) return { type, kind };
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return { type: 'image/webp', kind: 'image' };
  // plain text / CSV: valid UTF-8 without control characters (other than tab/newline)
  const s = buf.toString('utf8'); if (!s.includes('�') && !/[\u0000-\u0008\u000e-\u001f]/.test(s)) return { type: 'text/plain', kind: 'file' };
  return { type: 'application/octet-stream', kind: 'file' };
}
const cleanName = (n) => String(n || 'file').replace(/[\u0000-\u001f\u007f"\\/<>:|?*]/g, '_').replace(/^\.+/, '').trim().slice(0, 150) || 'file';

module.exports = function fields(ctx) {
  const { db, send, HttpError, need, canBuild, rateLimit, log, als } = ctx;
  const dir = ctx.uploadDir;
  fs.mkdirSync(dir, { recursive: true });
  db.exec(`CREATE TABLE IF NOT EXISTS uploads (
    id TEXT PRIMARY KEY, app_id TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL, kind TEXT NOT NULL,
    size INTEGER NOT NULL, sha256 TEXT NOT NULL, uploaded_by TEXT, created_at INTEGER NOT NULL, attached INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS uploads_unattached ON uploads(attached, created_at);`);
  const getUp = db.prepare('SELECT * FROM uploads WHERE id = ?');
  const attach = db.prepare('UPDATE uploads SET attached = 1 WHERE id = ?');
  const hasAccess = db.prepare('SELECT 1 FROM app_access WHERE user_id = ? AND app_id = ?');
  const mayUseApp = (me, appId) => canBuild(me) || !!hasAccess.get(me.id, appId);

  // Uploads are the one place a non-JSON body is accepted.
  const prevRaw = ctx.allowsRawBody;
  ctx.allowsRawBody = (parts, ct) => (parts[0] === 'api' && parts[1] === 'apps' && parts[3] === 'files' && parts.length === 4) || !!prevRaw?.(parts, ct);

  // ---------- value checks, called from the server's cleanValue for these field types ----------
  ctx.fieldTypes = TYPES;
  ctx.cleanFieldValue = function cleanFieldValue(f, v) {
    if (v == null || v === '') return '';
    const bad = (msg) => { throw new HttpError(400, `${f.label}: ${msg}`); };
    switch (f.type) {
      case 'file': case 'image': {
        if (typeof v !== 'object' || Array.isArray(v) || typeof v.id !== 'string') bad('not a file');
        const up = getUp.get(v.id); if (!up) bad('the file was not found – upload it again');
        const store = als.getStore() || {};
        if (store.appId && up.app_id !== store.appId) bad('that file belongs to another app');
        if (!up.attached) { if (!store.me || up.uploaded_by !== store.me.id) bad('that file was uploaded by someone else'); attach.run(up.id); }
        if (f.type === 'image' && up.kind !== 'image') bad('must be a PNG, JPEG, GIF or WebP image');
        return { id: up.id, name: up.name, size: up.size, type: up.type };
      }
      case 'richtext': { const h = Rich.sanitize(String(v)); return Rich.toText(h) || /<(ul|ol|li)/.test(h) ? h : ''; }
      case 'signature': {
        const s = String(v), m = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(s);
        if (!m || s.length > 400000) bad('not a valid signature image');
        const b = Buffer.from(m[1], 'base64'); if (b.length < 8 || b.readUInt32BE(0) !== 0x89504e47) bad('not a valid signature image');
        return s;
      }
      case 'address': {
        if (typeof v === 'string') v = { street: v };
        if (typeof v !== 'object' || Array.isArray(v)) bad('not an address');
        const out = {}; for (const k of ADDRESS) { const s = String(v[k] ?? '').trim().slice(0, 200); if (s) out[k] = s; }
        return Object.keys(out).length ? out : '';
      }
      case 'subform': {
        if (!Array.isArray(v)) bad('must be a list of rows');
        if (v.length > 500) bad('at most 500 rows');
        const subs = (f.subFields || []).filter((s) => SUB_TYPES.has(s.type));
        return v.map((row, i) => {
          if (!row || typeof row !== 'object' || Array.isArray(row)) bad(`row ${i + 1} is not a row`);
          const out = { _id: typeof row._id === 'string' && /^[\w-]{1,24}$/.test(row._id) ? row._id : crypto.randomBytes(5).toString('hex') };
          for (const s of subs) {
            if (s.type === 'formula') continue;
            let x = row[s.name];
            try { x = ctx.cleanValue(s, x === undefined ? '' : x); } catch (e) { bad(`row ${i + 1}: ${e.message}`); }
            if (s.required && ctx.isEmpty(x)) bad(`row ${i + 1}: ${s.label} is mandatory`);
            if (!ctx.isEmpty(x)) out[s.name] = x;
          }
          ctx.computeFormulas({ fields: subs }, out);
          return out;
        }).filter((r) => Object.keys(r).length > 1);
      }
    }
    return v;
  };

  // ---------- upload / download ----------
  async function upload(req, res, appId, me, url) {
    need(mayUseApp(me, appId), 'You do not have access to this app');
    rateLimit('upload|' + me.id, 300, 3600e3, 'Too many uploads. Try again later.');
    const declared = +req.headers['content-length'];
    if (declared > MAX_BYTES) throw new HttpError(413, `Files can be at most ${+(MAX_BYTES / 1048576).toFixed(2)} MB`);
    const id = crypto.randomBytes(16).toString('hex'), file = path.join(dir, id);
    const hash = crypto.createHash('sha256'); let size = 0, head = Buffer.alloc(0);
    const meter = new Transform({ transform(chunk, _e, cb) {
      size += chunk.length; if (size > MAX_BYTES) return cb(new HttpError(413, `Files can be at most ${MAX_BYTES / 1048576} MB`));
      if (head.length < 4096) head = Buffer.concat([head, chunk.subarray(0, 4096 - head.length)]);
      hash.update(chunk); cb(null, chunk);
    } });
    try { await pipeline(req, meter, fs.createWriteStream(file, { flags: 'wx' })); }
    catch (e) { fs.rmSync(file, { force: true }); if (e instanceof HttpError) { req.resume(); throw e; } throw new HttpError(400, 'Upload failed'); }
    if (!size) { fs.rmSync(file, { force: true }); throw new HttpError(400, 'The file is empty'); }
    const { type, kind } = sniff(head), name = cleanName(url.searchParams.get('name') || req.headers['x-file-name']);
    db.prepare('INSERT INTO uploads (id, app_id, name, type, kind, size, sha256, uploaded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, appId, name, type, kind, size, hash.digest('hex'), me.id, Date.now());
    return send(res, 201, { id, name, size, type, kind });
  }
  function download(req, res, id, me) {
    if (!/^[0-9a-f]{32}$/.test(id)) throw new HttpError(404, 'File not found');
    const up = getUp.get(id);
    if (!up || !mayUseApp(me, up.app_id) || (!up.attached && up.uploaded_by !== me.id && !canBuild(me))) throw new HttpError(404, 'File not found');
    const file = path.join(dir, id);
    if (!fs.existsSync(file)) throw new HttpError(404, 'File not found');
    const inline = up.kind === 'image';
    res.writeHead(200, {
      'Content-Type': inline ? up.type : 'application/octet-stream',
      'Content-Length': up.size,
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${up.name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(up.name)}`,
      'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
      'Cache-Control': 'private, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
    });
    fs.createReadStream(file).pipe(res);
    return true;
  }
  // Unused uploads (never put in a record) are removed after a day.
  const purge = () => {
    try {
      const old = db.prepare('SELECT id FROM uploads WHERE attached = 0 AND created_at < ?').all(Date.now() - KEEP_UNUSED_MS);
      for (const { id } of old) { fs.rmSync(path.join(dir, id), { force: true }); db.prepare('DELETE FROM uploads WHERE id = ?').run(id); }
      if (old.length) log.info('removed unused uploads', { count: old.length });
    } catch (e) { log.warn('upload cleanup failed', { err: e }); }
  };
  setInterval(purge, PURGE_EVERY_MS).unref(); setTimeout(purge, Math.min(60e3, PURGE_EVERY_MS)).unref();

  async function handle(req, res, parts, url, me) {
    if (parts[0] !== 'api') return false;
    if (parts[1] === 'apps' && parts[3] === 'files' && parts.length === 4 && req.method === 'POST') {
      if (!me) throw new HttpError(401, 'Not signed in');
      if (!db.prepare('SELECT 1 FROM apps WHERE id = ?').get(parts[2])) throw new HttpError(404, 'App not found');
      await upload(req, res, parts[2], me, url); return true;
    }
    if (parts[1] === 'files' && parts.length === 3 && req.method === 'GET') {
      if (!me) throw new HttpError(401, 'Not signed in');
      return download(req, res, parts[2], me);
    }
    return false;
  }
  return { handle, purge, MAX_BYTES };
};
