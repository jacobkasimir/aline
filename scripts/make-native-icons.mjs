// Generates the Android and iOS app icons, the Android notification icon and the splash
// images from the master SVG (design/icon/aline-icon.svg). Reproducible:
//   npm run icons:native
// Run after `npx cap add android|ios` (re-creating a platform restores Capacitor's
// placeholder artwork). Rasterising uses @resvg/resvg-js, as `npm run icons` does.
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { Resvg } from '@resvg/resvg-js';

const root = new URL('..', import.meta.url).pathname;
const master = readFileSync(`${root}design/icon/aline-icon.svg`, 'utf8');
const pick = (re, what) => {
  const m = master.match(re);
  if (!m) throw new Error(`Master-SVG: ${what} nicht gefunden`);
  return m[1];
};
const defs = pick(/<defs>([\s\S]*?)<\/defs>/, '<defs>');
const symbol = pick(/<g id="aline-symbol"[^>]*>([\s\S]*?)<\/g>/, '#aline-symbol');
const symbolAttrs = pick(/<g id="aline-symbol"([^>]*)>/, '#aline-symbol attributes');
const smallWidth = master.match(/data-small-width="(\d+)"/)?.[1];
const SYMBOL_COLOR = master.match(/<g id="aline-symbol"[\s\S]*?fill="(#[0-9A-Fa-f]{6})"/)?.[1] ?? '#FFFFFF';
const BG_TOP = master.match(/<stop offset="0" stop-color="(#[0-9A-Fa-f]{6})"/)?.[1] ?? '#F6EEE2';

/**
 * shape: 'full' (opaque square), 'circle' (round legacy launcher icon), 'none' (symbol only),
 *        'bg' (background only). w/h allow non-square canvases (splash screens).
 */
function compose({ shape, scale = 1, small = false, color = SYMBOL_COLOR, w = 1024, h = 1024, solid = false }) {
  let d = defs;
  if (small && smallWidth) d = d.replace(/(id="aline-cut-line"[^>]*?)stroke-width="\d+"/, `$1stroke-width="${smallWidth}"`);
  const fill = solid ? BG_TOP : 'url(#aline-bg)';
  const bg = shape === 'none' ? '' : shape === 'circle' ? `<circle cx="${w / 2}" cy="${h / 2}" r="${Math.min(w, h) / 2}" fill="${fill}"/>` : `<rect width="${w}" height="${h}" fill="${fill}"/>`;
  if (shape === 'bg') return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}"><defs>${d}</defs>${bg}</svg>`;
  const sym = symbol.replaceAll(SYMBOL_COLOR, color);
  // The symbol is drawn in a 1024 box; centre it on the canvas and scale relative to the short side.
  const k = (Math.min(w, h) / 1024) * scale;
  const t = `translate(${w / 2} ${h / 2}) scale(${k}) translate(-512 -512)`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}"><defs>${d}</defs>${bg}<g transform="${t}"><g${symbolAttrs}>${sym}</g></g></svg>`;
}

const render = (svg, width) => new Resvg(svg, { fitTo: { mode: 'width', value: width } }).render();
const png = (svg, width) => render(svg, width).asPng();

// Minimal PNG encoder for opaque RGB images (the App Store rejects app icons with alpha).
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};
function opaquePng(svg, width) {
  const img = render(svg, width);
  const { width: w, height: h, pixels } = img;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const s = (y * w + x) * 4;
      const o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = pixels[s];
      raw[o + 1] = pixels[s + 1];
      raw[o + 2] = pixels[s + 2];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type RGB
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
const pngSize = (file) => {
  const b = readFileSync(file);
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
};

const written = [];
const write = (file, data) => {
  mkdirSync(file.slice(0, file.lastIndexOf('/')), { recursive: true });
  writeFileSync(file, data);
  written.push(file.replace(root, ''));
};

// ---------------------------------------------------------------- Android
const res = `${root}android/app/src/main/res/`;
if (existsSync(res)) {
  const densities = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
  // Adaptive icon (API 26+): 108 dp layers; the symbol stays inside the 66 dp safe circle.
  const ADAPTIVE_SCALE = 0.66;
  for (const [name, f] of Object.entries(densities)) {
    const dir = `${res}mipmap-${name}/`;
    write(`${dir}ic_launcher.png`, png(compose({ shape: 'full', scale: 0.86 }), 48 * f));
    write(`${dir}ic_launcher_round.png`, png(compose({ shape: 'circle', scale: 0.86 }), 48 * f));
    write(`${dir}ic_launcher_foreground.png`, png(compose({ shape: 'none', scale: ADAPTIVE_SCALE }), 108 * f));
    write(`${dir}ic_launcher_background.png`, png(compose({ shape: 'bg' }), 108 * f));
    write(`${dir}ic_launcher_monochrome.png`, png(compose({ shape: 'none', scale: ADAPTIVE_SCALE, color: '#000000' }), 108 * f));
    // Status-bar notification icon: white silhouette on transparent, 24 dp.
    write(`${res}drawable-${name}/ic_stat_aline.png`, png(compose({ shape: 'none', scale: 1.12, small: true, color: '#FFFFFF' }), 24 * f));
  }
  const adaptive = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@mipmap/ic_launcher_background"/>
    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>
    <monochrome android:drawable="@mipmap/ic_launcher_monochrome"/>
</adaptive-icon>
`;
  write(`${res}mipmap-anydpi-v26/ic_launcher.xml`, adaptive);
  write(`${res}mipmap-anydpi-v26/ic_launcher_round.xml`, adaptive);
  // Capacitor's placeholder vector layers are superseded by the PNG layers above.
  rmSync(`${res}drawable-v24/ic_launcher_foreground.xml`, { force: true });
  rmSync(`${res}drawable/ic_launcher_background.xml`, { force: true });
  // Pre-Android-12 launch screen: keep each file's size, draw the symbol centred.
  for (const dir of readdirSync(res).filter((d) => d.startsWith('drawable'))) {
    const file = `${res}${dir}/splash.png`;
    if (!existsSync(file)) continue;
    const { w, h } = pngSize(file);
    write(file, png(compose({ shape: 'full', solid: true, scale: 0.32, w, h }), w));
  }
}

// ---------------------------------------------------------------- iOS
const assets = `${root}ios/App/App/Assets.xcassets/`;
if (existsSync(assets)) {
  // iOS masks the tile itself; the 1024 px marketing icon must be opaque.
  write(`${assets}AppIcon.appiconset/AppIcon-512@2x.png`, opaquePng(compose({ shape: 'full', scale: 0.94 }), 1024));
  for (const f of readdirSync(`${assets}Splash.imageset`).filter((f) => f.endsWith('.png'))) {
    const file = `${assets}Splash.imageset/${f}`;
    const { w, h } = pngSize(file);
    write(file, opaquePng(compose({ shape: 'full', solid: true, scale: 0.22, w, h }), w));
  }
}

console.log(`Native Icons erzeugt (${written.length} Dateien):\n  ${written.join('\n  ')}`);
