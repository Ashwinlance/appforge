// Secrets at rest (connections #33, two-factor secrets #37): AES-256-GCM with a server key from SECRETS_KEY
// (32 bytes, base64) or DATA_DIR/secret.key (created on first use, readable only by the server's account).
// Backups of the database don't contain the key, so a stolen backup can't be decrypted.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

module.exports = function secrets(dataDir, log) {
  let KEY;
  function key() {
    if (KEY) return KEY;
    if (process.env.SECRETS_KEY) { KEY = Buffer.from(process.env.SECRETS_KEY, 'base64'); if (KEY.length !== 32) throw new Error('SECRETS_KEY must be 32 bytes, base64-encoded'); return KEY; }
    const file = path.join(dataDir, 'secret.key');
    if (!fs.existsSync(file)) {
      fs.mkdirSync(dataDir, { recursive: true });
      try { fs.writeFileSync(file, crypto.randomBytes(32).toString('base64'), { mode: 0o600, flag: 'wx' }); log?.info('created the secrets key', { file }); }
      catch (e) { if (e.code !== 'EEXIST') throw e; }
    }
    KEY = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'base64');
    return KEY;
  }
  const seal = (text) => {
    if (text == null || text === '') return null;
    const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key(), iv);
    const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
    return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), enc.toString('base64')].join(':');
  };
  const open = (s) => {
    if (!s) return null;
    const [v, iv, tag, enc] = s.split(':'); if (v !== 'v1') throw new Error('Unknown secret format');
    const d = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64')); d.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(enc, 'base64')), d.final()]).toString('utf8');
  };
  return { seal, open };
};
