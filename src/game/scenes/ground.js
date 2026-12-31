// 録画の、地面に近い所の縦の動きから、だれかが跳んだ所を見つける。
// ゲームのカメラは、跳んだ人を追って上に動く。遠くの背景はあまり動かないので、地面の帯で見る。

// 1440×810 のゲーム画面の y から、横 w×縦 h に縮めて(1/scale)読む
export const GROUND = { y: 520, scale: 4, w: 360, h: 52, fps: 20 };
const MOVE = { x: 14, y: 10 }; // 1コマで動く、いちばん大きい量
const LIMIT = 20; // 人や技が通った所の、大きすぎるちがいに引っぱられないように

// 近い動きから順に試す(早く見切りをつけられる)
const SHIFTS = [];
for (let dy = -MOVE.y; dy <= MOVE.y; dy++) for (let dx = -MOVE.x; dx <= MOVE.x; dx++) SHIFTS.push([dx, dy, Math.abs(dx) + Math.abs(dy)]);
SHIFTS.sort((a, b) => a[2] - b[2]);

const POINTS = Math.ceil((GROUND.h - 2 * MOVE.y) / 3) * Math.ceil((GROUND.w - 2 * MOVE.x - 4) / 4);

// 前のコマから次のコマへの、縦のずれ dy と、重ねてもちがう度合い err(0〜20)。a・b は1行 stride 点の灰色の絵
export function shiftY(a, b, stride = GROUND.w) {
  let best = Infinity;
  let found = 0;
  for (const [dx, dy, far] of SHIFTS) {
    let sum = far;
    for (let y = MOVE.y; y < GROUND.h - MOVE.y && sum < best; y += 3) {
      for (let x = MOVE.x + 2, p = y * stride + x, q = p + dy * stride + dx; x < GROUND.w - MOVE.x - 2; x += 4, p += 4, q += 4) {
        const e = a[p] > b[q] ? a[p] - b[q] : b[q] - a[p];
        sum += e < LIMIT ? e : LIMIT;
      }
    }
    if (sum < best) [best, found] = [sum, dy];
  }
  return { dy: found, err: best / POINTS };
}

// コマを順に渡すと、縦の動きをつないでいく
export class Ground {
  path = [];
  add(t, frame, stride) {
    const y = this.path.at(-1)?.y ?? 0;
    const { dy, err } = this.last ? shiftY(this.last, frame, stride) : { dy: 0, err: 0 };
    this.path.push({ t, y: y + dy, err });
    this.last = Buffer.from(frame);
  }
}

const RISE = 14; // 山の高さ。ジャンプは 25〜45 くらい
const UP_SEC = 0.65; // 上がりきるまで
const DOWN_SEC = 1.25; // もどるまで

// 上がってもどる山 [{ t, end, rise, err }]。err が大きいのは、画面が飛んでいる所(投げや超必殺技の演出)。途中で次のジャンプが始まることもあるので、半分もどれば1つとする
export function findHumps(path) {
  const out = [];
  for (let i = 0; i < path.length - 1; ) {
    const start = path[i];
    if (path[i + 1].y - start.y < 2) {
      i++;
      continue;
    }
    let top = i;
    for (let k = i; k < path.length && path[k].t - start.t <= UP_SEC; k++) if (path[k].y > path[top].y) top = k;
    const rise = path[top].y - start.y;
    let low = top;
    for (let k = top; k < path.length && path[k].t - start.t <= DOWN_SEC; k++) {
      if (path[k].y < path[low].y) low = k;
      else if (path[k].y > path[low].y + 3) break; // また上がり始めた
    }
    if (rise >= RISE && path[top].y - path[low].y >= rise * 0.5) {
      out.push({ t: Math.round(start.t * 100) / 100, end: Math.round(path[low].t * 100) / 100, rise, err: Math.round(Math.max(...path.slice(i, low + 1).map((p) => p.err ?? 0)) * 10) / 10 });
      i = low;
    } else i++;
  }
  return out;
}
