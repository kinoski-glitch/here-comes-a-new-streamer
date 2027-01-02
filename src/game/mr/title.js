// 新しい相手との1試合目の前に出る「○○ MATCH」の画面から、試合の種類を見分ける。
// 飾り文字は OCR で読めないので、「MATCH」の字の色と形だけを見る。試合中の読み取りと、録画の読み取りの両方が使う。
import { offset } from './image.js';

// 画面で見分けた、ランクマッチではない種類
export const isNamed = (kind) => ['casual', 'battlehub', 'room'].includes(kind);

// ---- 乱入演出が大きな文字のとき ----
// 字の縦の線が通る所と、線の間。ゲームの画面を 1440×810 にそろえたときの、左上が AREA の位置
export const AREA = { x: 0, y: 611, w: 560, h: 34 };
const STROKES = [[88, 130], [218, 256], [284, 320], [372, 402], [466, 496]];
const GAPS = [[20, 62], [422, 446], [514, 538]];
const ROWS = [5, 11, 17, 23, 29, 33];
// 線の間は、背景の炎が字と同じ赤になることがあるので、字がはっきり合う(sure)ときはゆるめる(loose)
const RULES = { near: 36, stroke: 0.9, gap: 0.9, sure: 0.95, loose: 0.7, bright: 100 };

// ---- 乱入演出が「VS」タイプのとき ----
// 下のまん中の小さな「○○ MATCH」の「MATCH」。左の単語の長さで横にずれるので、SHIFTS だけずらして探す
export const SMALL = { x: 672, y: 700, w: 396, h: 46 };
const STEMS = [[756, 762], [785, 790], [801, 806], [823, 830], [851, 856], [877, 883], [917, 922], [939, 944]];
const SIDES = [[731, 745], [839, 843], [864, 868], [953, 963]];
const SMALL_ROWS = [703, 709, 726, 731, 736, 742];
const SHIFTS = Array.from({ length: 73 }, (_, i) => i * 2 - 50);

const spots = (spans, y) => spans.flatMap(([a, b]) => [0, 1, 2, 3].map((i) => [Math.round(a + ((b - a) * i) / 3), y]));
// toOffset(x, y) で、画像の中の位置に直しておく
const pointsOf = (toOffset) => ROWS.map((y) => ({ strokes: spots(STROKES, y).map(([x, v]) => toOffset(x, v)), gaps: spots(GAPS, y).map(([x, v]) => toOffset(x, v)) }));

const middle = (list) => list.sort((a, b) => a - b)[list.length >> 1];
const far = (f, p, c) => Math.max(Math.abs(f[p] - c[0]), Math.abs(f[p + 1] - c[1]), Math.abs(f[p + 2] - c[2]));

function kindOf([r, g, b]) {
  const max = Math.max(r, g, b);
  if (r === max && g < 0.55 * r && b < 0.6 * r) return 'ranked'; // 赤
  if (b === max && r < 0.65 * b && g > 0.45 * b && g < 0.85 * b) return 'battlehub'; // 青
  if (r === max && g > 0.7 * r && b < 0.68 * r) return 'casual'; // 黄色
  if (b === max && r > 0.65 * b && r < 0.95 * b && g < 0.7 * r) return 'room'; // 紫(カスタムルーム)
  return 'unknown';
}

// ranked・battlehub・casual・room。形は合うが知らない色なら unknown、この画面でなければ null
function read(f, rows, isBgr) {
  let strokes = 0;
  let gaps = 0;
  const sum = [0, 0, 0];
  for (const row of rows) {
    const color = [0, 1, 2].map((c) => middle(row.strokes.map((p) => f[p + c])));
    for (let c = 0; c < 3; c++) sum[c] += color[c] / rows.length;
    for (const p of row.strokes) if (far(f, p, color) < RULES.near) strokes++;
    for (const p of row.gaps) if (far(f, p, color) >= RULES.near) gaps++;
  }
  if (Math.max(...sum) < RULES.bright) return null;
  strokes /= rows.length * rows[0].strokes.length;
  gaps /= rows.length * rows[0].gaps.length;
  if (strokes < RULES.stroke || gaps < (strokes >= RULES.sure ? RULES.loose : RULES.gap)) return null;
  return kindOf(isBgr ? sum.reverse() : sum);
}

// 小さな文字は背景に重なるので、光が当たっても色が変わらない。大きな文字より、こい色もある
function smallKind([r, g, b]) {
  if (b > r && b > g && r < 0.5 * b && g < 0.85 * b) return 'battlehub';
  return kindOf([r, g, b]);
}

// toOffset(x, y) は、SMALL の左上から数えた位置を、画像の中の位置に直す
const smallPoints = (toOffset) => SHIFTS.map((shift) => {
  const at = (spans, inner) => SMALL_ROWS.flatMap((y) => spans.flatMap(([a, b]) => inner.map((k) => toOffset(Math.round(a + (b - a) * k) + shift - SMALL.x, y - SMALL.y))));
  return { stems: at(STEMS, [0.2, 0.8]), sides: at(SIDES, [0.5]) };
});
// ずらす途中で、字のあいだの背景が「字」に見えることがある。知っている色の所を先に選ぶ
function readSmall(f, tries, isBgr) {
  let found = null;
  for (const { stems, sides } of tries) {
    const color = [0, 1, 2].map((c) => f[stems[0] + c]);
    if (Math.max(...color) < RULES.bright) continue;
    let miss = 0;
    for (const p of stems) if (far(f, p, color) >= RULES.near && ++miss > stems.length * (1 - RULES.stroke)) break;
    if (miss > stems.length * (1 - RULES.stroke)) continue;
    if (sides.filter((p) => far(f, p, color) < RULES.near).length > sides.length * (1 - RULES.gap)) continue;
    found = smallKind(isBgr ? color.reverse() : color);
    if (found !== 'unknown') return found;
  }
  return found;
}

// 試合中に撮っている画面(image.js の帯。青・緑・赤の順)
const LIVE = pointsOf((x, y) => offset(Math.round(((AREA.x + x) * 4) / 3), Math.round(((AREA.y + y) * 4) / 3)));
const LIVE_SMALL = smallPoints((x, y) => offset(Math.round(((SMALL.x + x) * 4) / 3), Math.round(((SMALL.y + y) * 4) / 3)));
export const readTitle = (frame) => read(frame, LIVE, true) ?? readSmall(frame, LIVE_SMALL, true);

// 録画の読み取り(scenes/health.js)で、AREA と SMALL を半分に縮めて、横に並べて置いた所。left・top はその左上、width は1行の点の数
export function titleReader({ left, top, width }) {
  const from = (x0) => (x, y) => ((top + (y >> 1)) * width + x0 + (x >> 1)) * 3;
  const rows = pointsOf(from(left));
  const small = smallPoints(from(left + AREA.w / 2));
  return (frame) => read(frame, rows, false) ?? readSmall(frame, small, false);
}

// ---- 種類を覚えておく。時刻は秒 ----
const START = 120; // 種類の画面から、これだけのあいだに始まった試合は、その種類
const AGAIN = 40; // 同じ相手との続きの試合の前には、種類の画面が出ない。前の試合からこれだけのあいだに始まれば、同じ種類

export class KindMemory {
  // same: 続けてこれだけ同じ答えなら信じる
  constructor({ same = 3 } = {}) {
    Object.assign(this, { same, last: null, count: 0, kind: null, until: -Infinity });
  }

  // 1枚ごとの答え。いま決まったときだけ true
  see(kind, t) {
    this.count = kind === this.last ? this.count + 1 : 1;
    this.last = kind;
    if (!kind || this.count !== this.same) return false;
    this.set(kind, t);
    return true;
  }

  set(kind, t) {
    this.kind = kind === 'unknown' ? null : kind;
    this.until = t + START;
  }

  // from に始まった試合の種類。わからなければ null
  of(from) {
    if (from > this.until) this.kind = null;
    return this.kind;
  }

  ended(t) {
    this.until = t + AGAIN;
  }
}

// 録画のコマの並びから、種類の画面が出た所。[{ t, kind }]
export function findTitles(rows) {
  const memory = new KindMemory({ same: 5 }); // 1秒に10枚
  return rows.filter((r) => memory.see(r.title ?? null, r.t)).map((r) => ({ t: r.t, kind: r.title }));
}

// 時刻の順の試合 [{ from, to }] の、それぞれの種類
export function kindsOf(matches, titles) {
  const memory = new KindMemory();
  let next = 0;
  return matches.map((m) => {
    for (; titles[next]?.t < m.from; next++) memory.set(titles[next].kind, titles[next].t);
    const kind = memory.of(m.from);
    memory.ended(m.to);
    return kind;
  });
}
