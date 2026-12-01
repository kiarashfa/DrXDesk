// Near-duplicate detection: a 256-bit difference hash. Black borders are trimmed first
// (screenshots often keep letterbox bars), then the image is reduced to 17x16 grey and
// each pixel is compared with its right neighbour. Two frames at a Hamming distance of
// NEAR or less look the same to a viewer.

import sharp from 'sharp';

export const NEAR = 14;

/** 32-byte hash of an image (path or buffer). */
export async function dhash(input) {
  // Raw pixels between the steps: toBuffer() would re-encode in the input's format
  // (slow for AVIF, and lossy).
  let img;
  try {
    const { data, info } = await sharp(input)
      .trim({ background: '#000', threshold: 20 })
      .raw()
      .toBuffer({ resolveWithObject: true });
    img = sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } });
  } catch {
    // nothing to trim (or an all-black frame): hash the image as it is
    img = sharp(input);
  }
  const px = await img
    .greyscale()
    .resize(17, 16, { fit: 'fill', kernel: 'lanczos3' })
    .raw()
    .toBuffer();
  const bits = new Uint8Array(32);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const i = y * 16 + x;
      if (px[y * 17 + x] > px[y * 17 + x + 1]) bits[i >> 3] |= 1 << (i & 7);
    }
  }
  return bits;
}

const POP = new Uint8Array(256).map((_, i) => {
  let c = 0;
  for (let v = i; v; v >>= 1) c += v & 1;
  return c;
});

/** Hamming distance of two hashes (Uint8Array or hex strings). */
export function ham(a, b) {
  const x = typeof a === 'string' ? Buffer.from(a, 'hex') : a;
  const y = typeof b === 'string' ? Buffer.from(b, 'hex') : b;
  let d = 0;
  for (let i = 0; i < 32; i++) d += POP[x[i] ^ y[i]];
  return d;
}

export const toHex = (bits) => Buffer.from(bits).toString('hex');

/**
 * Pairs at or below NEAR. `items` are { name, hash } (hex); `against` are published
 * frames { name, hash }. Each dropped file is compared with the others and with every
 * published frame.
 */
export function nearPairs(items, against = [], limit = NEAR) {
  const out = [];
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const d = ham(items[i].hash, items[j].hash);
      if (d <= limit) out.push({ a: items[i].name, b: items[j].name, distance: d });
    }
    for (const p of against) {
      const d = ham(items[i].hash, p.hash);
      if (d <= limit) out.push({ a: items[i].name, b: p.name, distance: d, published: true });
    }
  }
  return out.sort((x, y) => x.distance - y.distance);
}
