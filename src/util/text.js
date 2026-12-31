// 文字まわりの道具

// X の文字数の数え方(twitter-text の重み付け)。
// ラテン文字など一部は 1、日本語や絵文字は 2 と数え、上限は 280。URL は 1つ 23。
const LIGHT_RANGES = [
  [0x0000, 0x10ff],
  [0x2000, 0x200d],
  [0x2010, 0x201f],
  [0x2032, 0x2037],
];
const URL_RE = /https?:\/\/[^\s\u3000]+/g;

function charWeight(cp) {
  for (const [a, b] of LIGHT_RANGES) if (cp >= a && cp <= b) return 1;
  return 2;
}

export function xWeightedLength(text) {
  const normalized = String(text).normalize('NFC');
  let total = 0;
  let rest = normalized.replace(URL_RE, () => {
    total += 23;
    return '';
  });
  // 絵文字の組み合わせ(肌の色や家族の絵文字など)は 1文字として 2 と数える
  const seg = new Intl.Segmenter('ja', { granularity: 'grapheme' });
  for (const { segment } of seg.segment(rest)) {
    const cps = [...segment].map((c) => c.codePointAt(0));
    if (cps.length > 1 && /\p{Extended_Pictographic}/u.test(segment)) {
      total += 2;
    } else {
      for (const cp of cps) total += charWeight(cp);
    }
  }
  return total;
}

export const X_MAX_WEIGHT = 280;

// X の上限に収まるよう、後ろを「…」で切る
export function truncateForX(text, max = X_MAX_WEIGHT) {
  const s = String(text).normalize('NFC');
  if (xWeightedLength(s) <= max) return s;
  const seg = [...new Intl.Segmenter('ja', { granularity: 'grapheme' }).segment(s)].map((x) => x.segment);
  let out = '';
  for (const g of seg) {
    if (xWeightedLength(out + g + '…') > max) break;
    out += g;
  }
  return out + '…';
}

export function containsUrl(text) {
  return /https?:\/\//i.test(String(text));
}

// テンプレート「{game} の配信」の {...} を埋める。知らない名前はそのまま残す
export function renderTemplate(template, values) {
  return String(template || '').replace(/\{(\w+)\}/g, (m, key) => (values[key] !== undefined && values[key] !== null ? String(values[key]) : m));
}

export function formatDateJa(d = new Date()) {
  const w = '日月火水木金土'[d.getDay()];
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日(${w})`;
}

export function formatDuration(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(sec).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${m}:${ss}`;
}

// 「1:02:03」「02:03」「123」などを秒に直す
export function parseTimestamp(value) {
  if (typeof value === 'number') return value;
  const parts = String(value || '').trim().split(':').map((x) => Number(x));
  if (!parts.length || parts.some((n) => !Number.isFinite(n))) return null;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

export function randomId(bytes = 12) {
  return Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(bytes))).toString('base64url');
}
