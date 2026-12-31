// 撮った画面から MR の欄を切り抜いて、OCR が読みやすい白黒の絵にする。
// 撮った画面は、1920×1080 に合わせたうちの「上の帯」と「下の帯」だけをつなげたもの。
export const W = 1920;
const TOP = { y: 20, h: 144 }; // 試合中の画面の帯(時計の下の、回線の印まで)
const BOTTOM = { y: 812, h: 184 }; // リザルト画面と「VS」の画面と、乱入演出の「○○ MATCH」の帯
export const H = TOP.h + BOTTOM.h;
export const FRAME_BYTES = W * H * 3;

// 1920×1080 の画面を、上の帯と下の帯だけにする ffmpeg の書き方
export const BANDS = `format=bgr24,split=2[a][b];[a]crop=${W}:${TOP.h}:0:${TOP.y}[t];[b]crop=${W}:${BOTTOM.h}:0:${BOTTOM.y}[u];[t][u]vstack`;

// 読む場所(1920×1080 での位置)
export const BOX = {
  result: { left: { x: 252, y: 878, w: 93, h: 48 }, right: { x: 1683, y: 878, w: 93, h: 48 } },
  delta: { left: { x: 346, y: 887, w: 37, h: 30 }, right: { x: 1777, y: 887, w: 37, h: 30 } },
  hud: { left: { x: 44, y: 104, w: 97, h: 33 }, right: { x: 1764, y: 104, w: 119, h: 33 } },
  you: { left: { x: 196, y: 67, w: 63, h: 29 }, right: { x: 1661, y: 67, w: 63, h: 29 } },
  band: { left: { x: 380, y: 20, w: 180, h: 28 }, right: { x: 1366, y: 20, w: 180, h: 28 } }, // CPU 戦で、体力の棒の上の帯に出る名前
  bar: { left: { x: 200, y: 66, w: 110, h: 29 }, right: { x: 1610, y: 66, w: 110, h: 29 } }, // 体力の棒の中に出る名前
  fighter: { left: { x: 12, y: 24, w: 150, h: 30 }, right: { x: 1758, y: 24, w: 150, h: 30 } }, // 試合中の画面のキャラの名前
  name: { left: { x: 102, y: 816, w: 260, h: 62 }, right: { x: 1560, y: 816, w: 260, h: 62 } }, // 「VS」の画面のキャラの名前
};

// 画面での位置から、帯だけの絵の中の位置
export function offset(x, y) {
  const row = y < BOTTOM.y ? y - TOP.y : y - BOTTOM.y + TOP.h;
  return (row * W + x) * 3;
}

// 文字は白いので、赤・緑・青のいちばん暗い値を見ると、色のついた背景が消える
export function whiteness(frame, { x, y, w, h }) {
  const out = new Uint8Array(w * h);
  for (let j = 0; j < h; j++) {
    let p = offset(x, y + j);
    for (let i = 0; i < w; i++, p += 3) out[j * w + i] = Math.min(frame[p], frame[p + 1], frame[p + 2]);
  }
  return out;
}

// 重ねた絵。どの1枚でも暗い所は暗くする(動く背景や飾りが消えて、動かない字だけが残る)
export function darkest(list) {
  const out = Uint8Array.from(list[0]);
  for (const v of list.slice(1)) for (let i = 0; i < out.length; i++) if (v[i] < out[i]) out[i] = v[i];
  return out;
}

// 1字ずつに分けて、間を gap にそろえ、times 回くり返して並べる(太くて詰まった字を読めるようにするため)
export function spread(img, { w, h }, { cut, gap, times = 1 }) {
  const letters = [];
  for (let x = 0, inside = false; x < w; x++) {
    let bright = false;
    for (let y = 0; y < h && !bright; y++) bright = img[y * w + x] > cut;
    if (bright && inside) letters.at(-1).end = x + 1;
    else if (bright) letters.push({ begin: x, end: x + 1 });
    inside = bright;
  }
  const one = letters.reduce((sum, l) => sum + l.end - l.begin + gap, gap) + 24;
  const out = new Uint8Array(one * times * h);
  for (let n = 0; n < times; n++) {
    let at = n * one + gap;
    for (const { begin, end } of letters) {
      for (let y = 0; y < h; y++) for (let x = begin; x < end; x++) out[y * one * times + at + x - begin] = img[y * w + x];
      at += end - begin + gap;
    }
  }
  return { img: out, box: { w: one * times, h } };
}

// 文字がありそうか。真っ黒・真っ白のときに、むだに OCR を呼ばないため
export function looksLikeText(frame, box) {
  return hasText(whiteness(frame, box));
}

export function hasText(v, level = 140) {
  let bright = 0;
  for (const p of v) if (p > level) bright++;
  const rate = bright / v.length;
  return rate > 0.03 && rate < 0.6;
}

// 下ごしらえの種類。数字の並びによって得意なものがちがうので、読めなければ次を試す(使う人の動画で比べて決めた)。
// scale: 何倍にするか / cut: これより暗いところは背景とみなす / gain: 濃さの強め方
export const LOOKS = [
  { scale: 3, cut: 130, gain: 3 },
  { scale: 3, cut: 83, gain: 2 },
  { scale: 4, cut: 83, gain: 2 },
];

// 大きくし、文字を黒・背景を白にして、まわりに余白をつける
export function prepare(frame, box, look, pad) {
  return enlarge(whiteness(frame, box), box, look, pad);
}

export function enlarge(src, box, { scale, cut, gain } = LOOKS[1], pad = 40) {
  const w = box.w * scale + pad * 2;
  const h = box.h * scale + pad * 2;
  const data = new Uint8Array(w * h).fill(255);
  for (let y = 0; y < box.h * scale; y++) {
    const fy = Math.min(Math.max((y + 0.5) / scale - 0.5, 0), box.h - 1);
    const y0 = Math.floor(fy);
    const y1 = Math.min(y0 + 1, box.h - 1);
    for (let x = 0; x < box.w * scale; x++) {
      const fx = Math.min(Math.max((x + 0.5) / scale - 0.5, 0), box.w - 1);
      const x0 = Math.floor(fx);
      const x1 = Math.min(x0 + 1, box.w - 1);
      const a = src[y0 * box.w + x0] * (1 - fx + x0) + src[y0 * box.w + x1] * (fx - x0);
      const b = src[y1 * box.w + x0] * (1 - fx + x0) + src[y1 * box.w + x1] * (fx - x0);
      const v = a * (1 - fy + y0) + b * (fy - y0);
      data[(y + pad) * w + x + pad] = 255 - Math.min(Math.max((v - cut) * gain, 0), 255);
    }
  }
  return { w, h, data };
}

// 増減の色。増えたら青(1)、減ったら赤(-1)、出ていなければ null。
// 背景にも色がつくので、まわりより明るい点だけを見る
export function deltaSign(frame, { x, y, w, h }) {
  const px = [];
  for (let j = 0; j < h; j++) {
    let p = offset(x, y + j);
    for (let i = 0; i < w; i++, p += 3) px.push([frame[p + 2], frame[p]]); // [赤, 青]
  }
  const level = px.map(([r, b]) => Math.max(r, b)).sort((a, b) => a - b);
  const base = level[Math.floor(level.length * 0.4)];
  let blue = 0;
  let red = 0;
  for (const [r, b] of px) {
    if (Math.max(r, b) < Math.max(base + 45, 130)) continue;
    if (b - r > 40) blue++;
    else if (r - b > 40) red++;
  }
  const need = px.length * 0.03;
  if (blue >= need && blue > red * 2) return 1;
  if (red >= need && red > blue * 2) return -1;
  return null;
}

const plain = (text) => String(text || '').normalize('NFKC').replace(/\s/g, '');

// 「1484 MR」の形のときだけ数にする。先頭の 1 は M に読まれやすいので直す。
// bare: ほかの手がかり(増減の色)で MR の欄だとわかっているときは、4 桁の数字だけでもよい
export function parseMr(text, { bare = false } = {}) {
  const t = plain(text);
  const m = t.match(/(?:^|\D)(\d{4})MR/i) || t.match(/^M(\d{3})MR/i) || (bare && t.match(/^\D?(\d{4})(?:\D|$)/));
  if (!m) return null;
  const n = Number(m[1].length === 3 ? `1${m[1]}` : m[1]);
  return n >= 500 && n <= 3500 ? n : null;
}

// 「YOU」は短くて読みまちがえやすいので、似た形も認める
export function isYou(text) {
  return /YO|Y0|0U|OU/i.test(plain(text));
}
