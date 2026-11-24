// Starts AppForge for hands-on QA with a throwaway database and data folder (never the real appforge.db).
//   node tests/qa/serve.js   → http://localhost:3199  (QA_PORT to change)
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appforge-qa-'));
Object.assign(process.env, { PORT: process.env.QA_PORT || '3199', HOST: '127.0.0.1', DB: path.join(dir, 'qa.db'), DATA_DIR: path.join(dir, 'data'),
  APPFORGE_CONFIG: path.join(dir, 'none.json'), SMTP_HOST: '', APP_URL: `http://localhost:${process.env.QA_PORT || '3199'}` });
console.log('QA data folder:', dir);
require('../../server.js');
