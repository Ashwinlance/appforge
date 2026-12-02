// Builds the desktop icons from public/icons/appforge.svg (the one source of truth), using headless Chrome/Edge:
//   public/icons/appforge-256.png    – Linux launcher, docs
//   deploy/windows/appforge.ico      – Windows shortcut (16, 24, 32, 48, 64, 128, 256 px, PNG-compressed entries)
//   node deploy/icons/build-icons.js   (from source/)
const fs = require('node:fs');
const path = require('node:path');
const { launch } = require('../../tests/browser');

const root = path.join(__dirname, '..', '..');
const svg = fs.readFileSync(path.join(root, 'public', 'icons', 'appforge.svg'), 'utf8');
const SIZES = [16, 24, 32, 48, 64, 128, 256];

async function render(P, size) {
  const html = `<!doctype html><html><head><style>html,body{margin:0;background:transparent}img{display:block;width:${size}px;height:${size}px}</style></head>` +
    `<body><img src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}"></body></html>`;
  await P.goto('data:text/html;base64,' + Buffer.from(html).toString('base64'));
  await P.eval(`new Promise((ok)=>{const i=document.querySelector('img');i.complete?ok():i.onload=ok})`);
  const shot = await P.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: size, height: size, scale: 1 }, captureBeyondViewport: true });
  return Buffer.from(shot.data, 'base64');
}
// ICO with PNG entries (supported since Windows Vista): header, one 16-byte directory entry per image, then the PNGs.
function ico(pngs) {
  const head = Buffer.alloc(6); head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4);
  let offset = 6 + 16 * pngs.length;
  const dir = pngs.map(({ size, png }) => {
    const e = Buffer.alloc(16);
    e.writeUInt8(size >= 256 ? 0 : size, 0); e.writeUInt8(size >= 256 ? 0 : size, 1);   // 0 means 256
    e.writeUInt8(0, 2); e.writeUInt8(0, 3); e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6);
    e.writeUInt32LE(png.length, 8); e.writeUInt32LE(offset, 12); offset += png.length;
    return e;
  });
  return Buffer.concat([head, ...dir, ...pngs.map((p) => p.png)]);
}

(async () => {
  const B = await launch(), P = B.page;
  try {
    await P.viewport(256, 256, false);
    await P.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
    const pngs = [];
    for (const size of SIZES) pngs.push({ size, png: await render(P, size) });
    fs.writeFileSync(path.join(root, 'public', 'icons', 'appforge-256.png'), pngs.find((p) => p.size === 256).png);
    fs.writeFileSync(path.join(root, 'deploy', 'windows', 'appforge.ico'), ico(pngs));
    console.log('icons:', SIZES.join(', '), 'px → public/icons/appforge-256.png, deploy/windows/appforge.ico');
  } finally { await B.close(); }
})().catch((e) => { console.error(e); process.exit(1); });
