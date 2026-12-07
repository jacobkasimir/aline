// Verifies the built icon set: `npm run build && npm run icons:check`.
// Checks manifest validity, file existence, raster sizes, purposes, apple-touch link,
// favicon.ico entries, service-worker precaching, PWA identity, and the maskable safe zone.
import { readFileSync, existsSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

const dist = new URL('../dist/', import.meta.url).pathname;
const fail = [];
const ok = (cond, msg) => (cond ? console.log(`✓ ${msg}`) : fail.push(msg));

function pngInfo(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/** Decodes an 8-bit RGBA, non-interlaced PNG (what resvg writes) to check pixels. */
function decodeRgba(buf) {
  const { width, height } = pngInfo(buf);
  const chunks = [];
  for (let p = 8; p < buf.length; ) {
    const len = buf.readUInt32BE(p);
    const type = buf.toString('ascii', p + 4, p + 8);
    if (type === 'IDAT') chunks.push(buf.subarray(p + 8, p + 8 + len));
    p += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(chunks));
  const stride = width * 4;
  const out = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const i = y * (stride + 1) + 1 + x;
      const a = x >= 4 ? out[y * stride + x - 4] : 0;
      const b = y > 0 ? out[(y - 1) * stride + x] : 0;
      const c = x >= 4 && y > 0 ? out[(y - 1) * stride + x - 4] : 0;
      const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
      const pred = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f];
      out[y * stride + x] = (raw[i] + pred) & 0xff;
    }
  }
  return { width, height, px: (x, y) => out.subarray((y * width + x) * 4, (y * width + x) * 4 + 4) };
}

const manifest = JSON.parse(readFileSync(`${dist}manifest.webmanifest`, 'utf8'));
ok(manifest.name === 'Aline' && manifest.short_name === 'Aline', 'Manifest name unchanged (Aline)');
// `id: '/'` resolves to the same identity as the default (start_url "/"), so installs keep their identity.
ok(manifest.start_url === '/' && manifest.scope === '/' && (manifest.id === undefined || manifest.id === '/'), 'PWA identity unchanged (start_url/scope/id "/")');
ok(manifest.display === 'standalone', 'display: standalone');

for (const icon of manifest.icons) {
  const path = dist + icon.src;
  if (!existsSync(path)) { fail.push(`missing ${icon.src}`); continue; }
  const { width, height } = pngInfo(readFileSync(path));
  ok(`${width}x${height}` === icon.sizes, `${icon.src}: ${icon.sizes} (${icon.purpose})`);
}
const purposes = new Set(manifest.icons.map((i) => i.purpose));
ok(purposes.has('any') && purposes.has('maskable'), 'separate any + maskable icons');
for (const s of ['192x192', '512x512']) ok(manifest.icons.some((i) => i.sizes === s && i.purpose === 'maskable'), `maskable ${s}`);

const html = readFileSync(`${dist}index.html`, 'utf8');
const apple = html.match(/rel="apple-touch-icon"[^>]*href="([^"]+)"/)?.[1];
ok(!!apple && existsSync(dist + apple.replace(/^\//, '')) && pngInfo(readFileSync(dist + apple.replace(/^\//, ''))).width === 180, 'apple-touch-icon 180×180 linked');
ok(/rel="icon"[^>]*favicon\.ico/.test(html) && /rel="icon"[^>]*icon\.svg/.test(html), 'favicon.ico and SVG favicon linked');

const ico = readFileSync(`${dist}favicon.ico`);
const n = ico.readUInt16LE(4);
const sizes = [...Array(n)].map((_, i) => ico.readUInt8(6 + i * 16) || 256);
ok(ico.readUInt16LE(2) === 1 && sizes.join() === '16,32,48', `favicon.ico contains ${sizes.join('/')}`);

// Apple touch icon must be opaque (iOS renders transparency as black).
const at = decodeRgba(readFileSync(dist + apple.replace(/^\//, '')));
ok(at.px(0, 0)[3] === 255 && at.px(179, 179)[3] === 255, 'apple-touch-icon is opaque to the corners');

// Maskable: full-bleed background, and no symbol pixels outside the 80 % safe circle.
const m = decodeRgba(readFileSync(`${dist}icons/aline-v3-maskable-512.png`));
ok(m.px(0, 0)[3] === 255 && m.px(511, 0)[3] === 255, 'maskable background bleeds to the edges');
let outside = 0;
let inside = 0;
const r = 0.4 * 512;
for (let y = 0; y < 512; y++) for (let x = 0; x < 512; x++) {
  const [R, G, B] = m.px(x, y);
  const light = R < 90 && G < 90 && B < 90; // symbol: dark ink; background: warm cream
  if (light && Math.hypot(x - 255.5, y - 255.5) > r) outside++;
  else if (light) inside++;
}
ok(inside > 20_000, `maskable symbol detected (${inside} pixels)`);
ok(outside === 0, `maskable symbol inside the safe zone (${outside} pixels outside)`);

const sw = readFileSync(`${dist}sw.js`, 'utf8');
for (const f of ['favicon.ico', 'icon.svg', ...manifest.icons.map((i) => i.src)]) ok(sw.includes(`"${f}"`), `precached: ${f}`);
ok(sw.includes('sw-notifications.js'), 'service worker imports the Web Push handler');
ok(existsSync(dist + '_headers') && readFileSync(dist + '_headers', 'utf8').includes('/sw.js\n  Cache-Control: no-cache'), 'Cloudflare _headers keep sw.js uncached');

if (fail.length) {
  console.error(`\n✗ ${fail.length} Prüfung(en) fehlgeschlagen:\n  - ${fail.join('\n  - ')}`);
  process.exit(1);
}
console.log('\nAlle Icon-Prüfungen bestanden.');
