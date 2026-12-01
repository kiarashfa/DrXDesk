/**
 * App icons: favicon.svg, favicon.ico (16, 32, 48), apple-touch-icon (180), icon-192 and
 * icon-512, drawn from the mark and colours in icons.config.mjs.
 *
 *   npm run brand:icons             write every icon
 *   npm run brand:icons -- --check  exit 1 if a committed icon differs from what the
 *                                   current config produces
 *
 * The social image (og-image.jpg) is a separate job: see brand.ts and `npm run brand`.
 * Rendering goes through sharp, the image library the desk already uses; the same config
 * gives the same bytes.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import config from './icons.config.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const check = process.argv.includes('--check');
const { background: bg, ink } = config;

const svg =
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">` +
  `<rect width="512" height="512" fill="${bg}"/>` +
  `<circle cx="256" cy="256" r="197" fill="none" stroke="${ink}" stroke-width="36"/>` +
  config.mark(bg, ink) +
  `</svg>\n`;
const png = (size) =>
  sharp(Buffer.from(svg)).resize(size, size).png({ compressionLevel: 9 }).toBuffer();

/** An ICO holding PNG images (supported by every current browser and Windows). */
function ico(images) {
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach(({ size, data }, i) => {
    const e = 6 + 16 * i;
    head.writeUInt8(size % 256, e);
    head.writeUInt8(size % 256, e + 1);
    head.writeUInt16LE(1, e + 4);
    head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(data.length, e + 8);
    head.writeUInt32LE(offset, e + 12);
    offset += data.length;
  });
  return Buffer.concat([head, ...images.map((x) => x.data)]);
}

const files = {
  'favicon.svg': Buffer.from(svg),
  'favicon.ico': ico(
    await Promise.all([16, 32, 48].map(async (size) => ({ size, data: await png(size) }))),
  ),
  'apple-touch-icon.png': await png(180),
  'icon-192.png': await png(192),
  'icon-512.png': await png(512),
};

let differ = 0;
for (const [name, data] of Object.entries(files)) {
  const path = resolve(root, config.dir, name);
  if (check) {
    if (!existsSync(path) || !readFileSync(path).equals(data)) {
      console.log(`brand:icons: ${config.dir}/${name} differs`);
      differ++;
    }
  } else writeFileSync(path, data);
}
if (check) {
  console.log(differ ? `brand:icons: ${differ} icon(s) differ` : 'brand:icons: all icons match');
  process.exit(differ ? 1 : 0);
}
console.log(`brand:icons: wrote ${Object.keys(files).length} icons to ${config.dir}`);
