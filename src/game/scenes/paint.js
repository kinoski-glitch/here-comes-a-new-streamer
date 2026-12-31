// ドライブインパクトを、録画の絵から見つける。計算だけ。
// 出した瞬間に、体の後ろへキャラごとに決まった色の塗りが広がり、ドライブゲージが1本減る。この2つがそろった所を数える。

// 小さくした画面。1440×810 の画面の、体力の棒と下の SA ゲージを除いた所
export const VIEW = { w: 240, h: 92, crop: { w: 1440, h: 552, x: 0, y: 144 } };
export const VIEW_BYTES = VIEW.w * VIEW.h * 3;

// キャラごとの塗りの色(赤・緑・青を 0〜15 の段で)。colors の1つずつに、近い色の点を数える。
// どの組も min 点あればインパクト。2026年12月27日の録画2本から、調べた。ここにないキャラは「読めない」
const PAINT = {
  ザンギエフ: { min: 400, colors: [[[14, 0, 1], [15, 3, 8]]] },
  春麗: { min: 250, colors: [[[9, 11, 15], [10, 10, 15]]] },
  アレックス: { min: 170, colors: [[[10, 10, 0], [7, 8, 1]]] },
  ルーク: { min: 600, colors: [[[15, 14, 0], [15, 9, 0]]] },
  ディージェイ: { min: 1300, colors: [[[13, 13, 0], [15, 15, 1]]] },
  エド: { min: 650, colors: [[[0, 15, 15], [0, 11, 14]]] },
  JP: { min: 450, colors: [[[14, 13, 8], [6, 0, 2]]] },
  豪鬼: { min: 70, colors: [[[12, 2, 0]], [[15, 8, 8], [15, 11, 11]]] },
  'C.ヴァイパー': { min: 80, colors: [[[10, 0, 3]], [[12, 1, 4]]] },
  キャミィ: { min: 200, colors: [[[2, 7, 15], [7, 1, 8]]] },
  イングリッド: { min: 450, colors: [[[9, 11, 15]]] },
  テリー: { min: 290, colors: [[[15, 7, 8], [9, 14, 15]]] },
  舞: { min: 520, colors: [[[15, 5, 4]]] },
  ベガ: { min: 150, colors: [[[9, 13, 15]], [[5, 2, 6]]] },
  ヤスミン: { min: 650, colors: [[[0, 15, 15], [0, 10, 15]]] },
  リリー: { min: 600, colors: [[[0, 5, 3], [1, 7, 3]]] },
  ケン: { min: 2000, colors: [[[13, 2, 0], [15, 10, 0]]] },
};
export const canSee = (fighter) => Object.hasOwn(PAINT, fighter || '');

const tables = new Map();
// 色(0〜4095)→ どの組に入るか
function tableOf(fighter) {
  if (!tables.has(fighter)) {
    const table = new Uint8Array(4096);
    PAINT[fighter].colors.forEach((group, bit) => {
      for (const color of group) for (let n = 0; n < 27; n++) {
        const [r, g, b] = [n % 3, Math.floor(n / 3) % 3, Math.floor(n / 9)].map((d, i) => color[i] + d - 1);
        if (Math.min(r, g, b) >= 0 && Math.max(r, g, b) < 16) table[r * 256 + g * 16 + b] |= 1 << bit;
      }
    });
    tables.set(fighter, table);
  }
  return tables.get(fighter);
}

const CHANGED = 80; // 前の絵と、これだけ色がちがえば、新しく現れたもの
const SPREAD = 6; // 塗りが広がりきるまでのコマ数

// ---- ゲージ ----
const middle = (list) => {
  const seen = list.filter((x) => x != null).sort((x, y) => x - y);
  return seen[Math.floor(seen.length / 2)];
};

// i コマ目で、インパクト1本分減ったか。減った本数か 0。levels は1秒に10回の本数(見えなければ null)
export function spent(levels, i) {
  const [now, was, old] = [levels[i], levels[i - 1], levels[i - 2] ?? levels[i - 3]];
  if (now == null || was == null || old == null || Math.abs(old - was) > 0.35) return 0;
  if (levels.slice(Math.max(0, i - 5), i + 4).includes(null)) return 0; // 超必殺技の演出
  const size = Math.round((was - now) * 10) / 10;
  const next = levels.slice(i + 1, i + 7);
  if (now <= 0.05) {
    const before = levels.slice(Math.max(0, i - 6), i - 1);
    if (before.some((x) => x <= 0.05)) return 0; // バーンアウトの始まりの光で、2回減ったように見える
    if (was <= 1.35) { // 1本ないときは、残り全部
      const back = next.length > 1 && next.slice(0, 2).every((x) => Math.abs(x - was) <= 0.1);
      return size < 0.2 || back || middle(before) > 1.4 ? 0 : size; // 1.4 より多ければ、1本より多く使っている
    }
  }
  // すぐもどるのは見えなかっただけ、もっと減るのは別のこと
  if (size < 0.7 || size > 1.5 || Math.abs(middle(next) - was) < 0.5 || middle(next.slice(0, 3)) < now - 0.7) return 0;
  return size;
}

// ---- 1ラウンド ----
const APART = 1.2; // 1回のインパクトより短い間には、2回出ない

// 1コマずつ渡すと、インパクトの時刻を返す
export class PaintFinder {
  constructor(fighter) {
    this.need = PAINT[fighter];
    this.table = tableOf(fighter);
    this.times = [];
    this.levels = [];
    this.scores = []; // そのコマから塗りが広がり始めたとみたときの、点の数
    this.last = []; // 直前の絵(0 が1つ前)
  }

  push(frame, t, level) {
    const k = this.times.push(t) - 1;
    this.levels.push(level);
    this.scores.push(0);
    const { last, table } = this;
    const groups = this.need.colors.length;
    const counts = new Uint32Array(SPREAD * groups);
    for (let p = 0; last.length > 2 && p < VIEW_BYTES; p += 3) {
      const m = table[(frame[p] >> 4) * 256 + (frame[p + 1] >> 4) * 16 + (frame[p + 2] >> 4)];
      if (!m) continue;
      let before = false;
      for (let j = 1; j < last.length; j++) {
        const f = last[j];
        const fresh = Math.abs(frame[p] - f[p]) + Math.abs(frame[p + 1] - f[p + 1]) + Math.abs(frame[p + 2] - f[p + 2]) >= CHANGED;
        // 広がり始めの2コマ前と3コマ前の、どちらにもなかった色だけ
        if (fresh && before) for (let g = 0; g < groups; g++) if (m & (1 << g)) counts[(j - 2) * groups + g]++;
        before = fresh;
      }
    }
    for (let j = 0; j < SPREAD && j <= k; j++) this.scores[k - j] = Math.max(this.scores[k - j], Math.min(...counts.subarray(j * groups, (j + 1) * groups)));
    last.unshift(Buffer.from(frame));
    last.length = Math.min(last.length, SPREAD + 2);
  }

  // 塗りが広がり始めた時刻の並び(ゲージは見ない)。自分のインパクトは、ボタンとゲージで決めたあと、これで確かめる
  painted() {
    return this.times.filter((_, i) => this.scores[i] >= this.need.min);
  }

  // 相手がインパクトを出した時刻の並び。同じころに2つあれば、塗りの多いほう
  done() {
    const found = [];
    for (let i = 1; i < this.levels.length; i++) {
      const size = spent(this.levels, i);
      if (!size) continue;
      const late = this.levels[i] <= 0.05 ? 9 : 4; // 使いきると、画面が光る間だけ、塗りが遅れて見える
      const score = Math.max(...this.scores.slice(Math.max(0, i - 2), i + late));
      if (score >= this.need.min) found.push({ t: this.times[i], score });
    }
    const kept = [];
    for (const f of found.sort((a, b) => b.score - a.score)) if (!kept.some((o) => Math.abs(o.t - f.t) <= APART)) kept.push(f);
    return kept.map((f) => f.t).sort((a, b) => a - b);
  }
}
