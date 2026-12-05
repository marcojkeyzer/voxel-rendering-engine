#!/usr/bin/env node
// Quick image metrics to compare rendering variants objectively:
//  mean (brightness) and mean |Laplacian| (crispness of per-pixel detail).
// Usage: node tools/pixstats.mjs <a.png> [b.png ...]
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

const BE = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;

const PNG = (b) => {
  const w = BE(b, 16), h = BE(b, 20);
  let idat = Buffer.alloc(0);
  for (let o = 8; o < b.length;) {
    const len = BE(b, o), type = b.subarray(o + 4, o + 8).toString();
    if (type === 'IDAT') idat = Buffer.concat([idat, b.subarray(o + 8, o + 8 + len)]);
    o += 12 + len;
  }
  const raw = inflateSync(idat);
  const stride = w * 4;
  const pix = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    const src = y * (stride + 1), f = raw[src];
    const line = pix.subarray(y * stride, (y + 1) * stride);
    for (let i = 0; i < stride; i++) {
      let v = raw[src + 1 + i];
      const a = i >= 4 ? line[i - 4] : 0;
      const bv = y ? pix[(y - 1) * stride + i] : 0;
      const c = i >= 4 ? pix[(y - 1) * stride + i - 4] : 0;
      const p = f === 1 ? a : f === 2 ? bv : f === 3 ? ((a + bv) >> 1) : f === 4 ? (a + bv - c) : 0;
      line[i] = (v + p) & 0xff;
    }
  }
  return { w, h, pix };
};

for (const file of process.argv.slice(2)) {
  const { w, h, pix } = PNG(readFileSync(file));
  let sum = 0, lap = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = (y * w + x) * 4;
    const c = (p) => (pix[p] + pix[p + 1] + pix[p + 2]) / 3;
    let l = -4 * c(i);
    l += c(i - 4) + c(i + 4) + c(i - w * 4) + c(i + w * 4);
    sum += c(i);
    lap += Math.abs(l);
  }
  const n = (w - 2) * (h - 2);
  console.log(`${file}: mean=${(sum / n).toFixed(1)} lap=${(lap / n).toFixed(2)}`);
}