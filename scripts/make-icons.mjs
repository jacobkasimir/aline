// Generates every app icon from the master SVG (design/icon/aline-icon.svg).
// Reproducible: `npm run icons`. Rasterising uses @resvg/resvg-js (no browser needed).
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { Resvg } from '@resvg/resvg-js';

/** Bump when the artwork changes: new file names bust browser, CDN and service-worker caches. */
export const ICON_VERSION = 3;

const root = new URL('..', import.meta.url).pathname;
const master = readFileSync(`${root}design/icon/aline-icon.svg`, 'utf8');

const pick = (re, what) => {
  const m = master.match(re);
  if (!m) throw new Error(`Master-SVG: ${what} nicht gefunden`);
  return m[1];
};
const defs = pick(/<defs>([\s\S]*?)<\/defs>/, '<defs>');
const symbol = pick(/<g id="aline-symbol"[^>]*>([\s\S]*?)<\/g>/, '#aline-symbol');
const symbolMask = pick(/<g id="aline-symbol"([^>]*)>/, '#aline-symbol attributes');
// Optional thicker detail for ≤ 48 px (used by masters that declare data-small-width).
const smallWidth = master.match(/data-small-width="(\d+)"/)?.[1];
const SYMBOL_COLOR = master.match(/<g id="aline-symbol"[\s\S]*?fill="(#[0-9A-Fa-f]{6})"/)?.[1] ?? '#FFFFFF';

/**
 * shape: 'rounded' (transparent corners, for 'any' icons shown as-is),
 *        'full' (opaque full bleed, for platforms that mask themselves),
 *        'none' (symbol only, transparent background).
 * scale: symbol scale around the centre (safe zone for maskable icons).
 * small: thicker cut for ≤ 48 px.
 */
function compose({ shape, scale, small = false, color = SYMBOL_COLOR }) {
  // Tiny renderings (tab, 16–48 px): enlarge the symbol so its shapes stay distinguishable.
  scale ??= small ? 1.18 : 1;
  let d = defs;
  if (small && smallWidth) d = d.replace(/(id="aline-cut-line"[^>]*?)stroke-width="\d+"/, `$1stroke-width="${smallWidth}"`);
  const sym = symbol.replaceAll(SYMBOL_COLOR, color);
  const bg = shape === 'none' ? '' : `<rect width="1024" height="1024" ${shape === 'rounded' ? 'rx="230"' : ''} fill="url(#aline-bg)"/>`;
  const t = scale === 1 ? '' : ` transform="translate(512 512) scale(${scale}) translate(-512 -512)"`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><defs>${d}</defs>${bg}<g${t}><g${symbolMask}>${sym}</g></g></svg>`;
}

const png = (svg, size) => new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng();

function ico(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = 6 + 16 * images.length;
  const entries = images.map(({ size, data }) => {
    const e = Buffer.alloc(16);
    e.writeUInt8(size >= 256 ? 0 : size, 0);
    e.writeUInt8(size >= 256 ? 0 : size, 1);
    e.writeUInt16LE(1, 4); // planes
    e.writeUInt16LE(32, 6); // bits per pixel
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += data.length;
    return e;
  });
  return Buffer.concat([header, ...entries, ...images.map((i) => i.data)]);
}

const out = `${root}public/`;
const v = ICON_VERSION;
const dir = `${out}icons/`;
if (existsSync(dir)) rmSync(dir, { recursive: true });
mkdirSync(dir, { recursive: true });

const files = {
  // Browser tab and 'any' purpose: rounded tile, thicker cut for tiny sizes.
  'icon.svg': compose({ shape: 'rounded', small: true }),
  [`icons/aline-v${v}-192.png`]: png(compose({ shape: 'rounded' }), 192),
  [`icons/aline-v${v}-512.png`]: png(compose({ shape: 'rounded' }), 512),
  // Maskable: full-bleed background, symbol scaled into the 80 % safe circle with margin.
  [`icons/aline-v${v}-maskable-192.png`]: png(compose({ shape: 'full', scale: 0.86 }), 192),
  [`icons/aline-v${v}-maskable-512.png`]: png(compose({ shape: 'full', scale: 0.86 }), 512),
  // iOS masks the tile itself and renders transparency as black: opaque full bleed.
  [`icons/aline-v${v}-apple-touch-180.png`]: png(compose({ shape: 'full', scale: 0.94 }), 180),
  'apple-touch-icon.png': png(compose({ shape: 'full', scale: 0.94 }), 180),
  // Android notification badge: alpha-only silhouette.
  [`icons/aline-v${v}-badge-96.png`]: png(compose({ shape: 'none', color: '#FFFFFF', small: true }), 96),
  'favicon.ico': ico([16, 32, 48].map((size) => ({ size, data: png(compose({ shape: 'rounded', small: true }), size) }))),
};
for (const [name, data] of Object.entries(files)) writeFileSync(out + name, data);
for (const old of ['pwa-192.png', 'pwa-512.png', 'pwa-maskable-512.png']) rmSync(out + old, { force: true });

// Monochrome master for single-colour contexts (documents, print, stamps).
writeFileSync(`${root}design/icon/aline-icon-mono.svg`, compose({ shape: 'none', color: '#000000' }));
// Rendered previews used by design/icon/preview.html (circle / rounded masks, light / dark).
writeFileSync(`${root}design/icon/preview-maskable.svg`, compose({ shape: 'full', scale: 0.86 }));
writeFileSync(`${root}design/icon/preview-any.svg`, compose({ shape: 'rounded' }));
writeFileSync(`${root}design/icon/preview-small.svg`, compose({ shape: 'rounded', small: true }));

console.log(`Icons v${v} erzeugt: ${Object.keys(files).join(', ')}`);
