// アイコンを描く。光る「！」。下の点は、配信中の赤いランプ。public/shared/logo.svg と同じ形(形を変えたら両方直す)
import zlib from 'node:zlib';

const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const clamp = (v) => Math.min(1, Math.max(0, v));
// 下の色に、色 c を濃さ t で重ねる
const over = (base, c, t) => mix(base, c, clamp(t));

const STEM = { x1: 0.565, y1: 0.215, r1: 0.108, x2: 0.505, y2: 0.575, r2: 0.066 };
const DOT = { x: 0.472, y: 0.785, r: 0.084 };

// 棒までの近さ(0 より小さければ中)と、上から下への位置
function stem(x, y) {
  const { x1, y1, r1, x2, y2, r2 } = STEM;
  const t = clamp(((x - x1) * (x2 - x1) + (y - y1) * (y2 - y1)) / ((x2 - x1) ** 2 + (y2 - y1) ** 2));
  return { d: Math.hypot(x - x1 - (x2 - x1) * t, y - y1 - (y2 - y1) * t) - (r1 + (r2 - r1) * t), t };
}

// 1点の色 [赤, 緑, 青, 濃さ(0〜1)]。x・y は 0〜1。small は、小さく出すとき(飾りを省いて、印を大きくする)
function sample(x, y, small) {
  const r = 0.235;
  const dx = Math.max(Math.abs(x - 0.5) - (0.5 - r), 0);
  const dy = Math.max(Math.abs(y - 0.5) - (0.5 - r), 0);
  const edge = r - Math.hypot(dx, dy);
  if (edge < 0) return [0, 0, 0, 0];
  if (small) {
    x = 0.51 + (x - 0.5) / 1.16;
    y = 0.5 + (y - 0.5) / 1.12;
  }
  let c = mix([38, 52, 112], [9, 12, 26], clamp((x + y) / 1.7));
  const s = stem(x, y);
  const dot = Math.hypot(x - DOT.x, y - DOT.y);
  c = over(c, [70, 190, 255], 0.5 * Math.exp(-Math.max(s.d, 0) / 0.075));
  c = over(c, [255, 80, 130], 0.55 * Math.exp(-Math.max(dot - DOT.r, 0) / 0.06));
  if (!small) {
    // 点から左右へ広がる電波
    const side = Math.abs(Math.atan2(y - DOT.y, Math.abs(x - DOT.x)));
    for (const [ring, a] of [[0.17, 0.95], [0.255, 0.55]]) if (Math.abs(dot - ring) < 0.015 && side < 0.62) c = over(c, [255, 122, 150], a);
    if (edge < 0.012) c = over(c, [140, 170, 255], 0.35);
  }
  if (s.d < 0) c = mix([255, 255, 255], [84, 208, 255], s.t ** 1.4);
  if (dot < DOT.r) c = mix([255, 116, 128], [255, 62, 92], clamp((y - DOT.y + DOT.r) / (2 * DOT.r)));
  return [...c, 1];
}

export function png(size) {
  const N = 4; // 1点を 4×4 に分けて、ふちをなめらかにする
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const sum = [0, 0, 0, 0];
      for (let k = 0; k < N * N; k++) {
        const [r, g, b, a] = sample((x + ((k % N) + 0.5) / N) / size, (y + (Math.floor(k / N) + 0.5) / N) / size, size <= 32);
        sum[0] += r * a;
        sum[1] += g * a;
        sum[2] += b * a;
        sum[3] += a;
      }
      const at = y * (size * 4 + 1) + 1 + x * 4;
      for (let c = 0; c < 3; c++) raw[at + c] = sum[3] ? Math.round(sum[c] / sum[3]) : 0;
      raw[at + 3] = Math.round((sum[3] / (N * N)) * 255);
    }
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

export function makeIcon(sizes = [16, 20, 24, 32, 48, 256]) {
  const images = sizes.map(png);
  const head = Buffer.alloc(6 + 16 * sizes.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(sizes.length, 4);
  let at = head.length;
  sizes.forEach((s, i) => {
    head.set([s % 256, s % 256, 0, 0], 6 + i * 16);
    head.writeUInt16LE(1, 10 + i * 16);
    head.writeUInt16LE(32, 12 + i * 16);
    head.writeUInt32LE(images[i].length, 14 + i * 16);
    head.writeUInt32LE(at, 18 + i * 16);
    at += images[i].length;
  });
  return Buffer.concat([head, ...images]);
}
