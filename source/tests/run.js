// npm run test:quick – the whole suite without the real-AI tests (npm run test:ai):
//   1. every test file, 4 at a time;
//   2. then the timing-sensitive files on their own (100,000-record speed, 40 concurrent people, crash recovery), so
//      their timings measure AppForge rather than the other test files competing for the same machine.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const dir = __dirname, ALONE = ['large.test.js', 'resilience.test.js'], SEPARATE = ['ai.test.js'];
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.test.js')).sort();
const run = (args) => spawnSync(process.execPath, ['--test', ...args], { stdio: 'inherit', env: { ...process.env, SKIP_AI: '1' }, cwd: path.join(dir, '..') }).status;
const a = run(['--test-concurrency=4', ...files.filter((f) => !ALONE.includes(f) && !SEPARATE.includes(f)).map((f) => path.join('tests', f))]);
console.log('\n--- timing-sensitive tests, run on their own ---');
const b = run(['--test-concurrency=1', ...ALONE.map((f) => path.join('tests', f))]);
process.exit(a || b ? 1 : 0);
