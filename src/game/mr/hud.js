// 試合中の画面の上に出ている、両方のキャラの名前・MR・取ったラウンドの印を、続けて撮った何枚かから読む。
import { BOX, LOOKS, darkest, enlarge, hasText, offset, parseMr, spread, whiteness } from './image.js';
import { matchCharacter } from './vs.js';

const SIDES = ['left', 'right'];

// 名前。重ねた絵を、そのまま → 字の間を広げて → 3つ並べて(JP のような短い名前は、1つだけだと文字とみなされない)
export async function readFighter(layers, side, ocr) {
  const box = BOX.fighter[side];
  const img = darkest(layers);
  if (!hasText(img, 150)) return null;
  const wide = spread(img, box, { cut: 170, gap: 12 });
  const triple = spread(img, box, { cut: 190, gap: 1, times: 3 });
  const looks = [
    [img, box, { scale: 3, cut: 130, gain: 3 }],
    [wide.img, wide.box, { scale: 2, cut: 190, gain: 6 }],
    [triple.img, triple.box, { scale: 2, cut: 190, gain: 4 }],
  ];
  for (const look of looks) {
    const text = (await ocr.read(enlarge(...look))).replace(/\s/g, '');
    const name = matchCharacter(text) || matchCharacter(text.slice(0, Math.round(text.length / 3)));
    if (name) return name;
  }
  return null;
}

// 1つの側の MR の候補と、そう読めた回数
async function readMrVotes(frames, side, ocr) {
  const box = BOX.hud[side];
  const votes = {};
  const vote = async (img) => {
    if (!hasText(img)) return;
    for (const look of LOOKS) {
      const mr = parseMr(await ocr.read(enlarge(img, box, look)));
      if (mr !== null) votes[mr] = (votes[mr] || 0) + 1;
    }
  };
  const layers = frames.map((f) => whiteness(f, box));
  await vote(darkest(layers));
  if (Math.max(0, ...Object.values(votes)) < 2) for (const img of layers) await vote(img); // 重ねて読めなければ、1枚ずつ
  return votes;
}

// 時計の横の、取ったラウンドの印(V・OD・CA など)。色のついたひし形に白い字。1つ目が入る所だけを見る(1920×1080 での中心)
const MARK = { left: 816, right: 1103, y: 41, x: 12, h: 6 };
const middle = (list) => list.toSorted((a, b) => a - b)[list.length >> 1];
// 1枚の、印の所の [白, あざやかさ, 青, 緑, 赤]。何枚か集めて isMark に渡す
export function markLook(f, side) {
  const cx = MARK[side];
  let white = 0;
  let vivid = 0;
  let n = 0;
  const sum = [0, 0, 0];
  for (let y = MARK.y - MARK.h; y <= MARK.y + MARK.h; y++) {
    for (let p = offset(cx - MARK.x, y), end = offset(cx + MARK.x, y); p <= end; p += 3, n++) {
      const max = Math.max(f[p], f[p + 1], f[p + 2]);
      const min = Math.min(f[p], f[p + 1], f[p + 2]);
      if (max - min > 50) vivid++;
      if (min > 170) white++;
      else for (let c = 0; c < 3; c++) sum[c] += f[p + c];
    }
  }
  return [white / n, vivid / n, ...sum.map((v) => v / (n - white || 1))];
}
// 印の色は種類ごとに決まっている(青, 緑, 赤)。画質を落とした録画では白い字が細くなるので、この色なら白が少なくても印とみなす
const MARK_COLORS = [[121, 37, 97], [41, 114, 118], [85, 154, 102], [134, 74, 174]];
export function isMark(looks) {
  const [white, vivid, b, g, r] = [0, 1, 2, 3, 4].map((k) => middle(looks.map((v) => v[k])));
  const sky = b > g && g > r && r > 60; // 青空と雲も、色と白がまじる。青緑の印は、赤がもっと低い
  const known = MARK_COLORS.some((c) => Math.max(Math.abs(b - c[0]), Math.abs(g - c[1]), Math.abs(r - c[2])) <= 16);
  return white > (known ? 0.02 : 0.08) && white < 0.3 && vivid > 0.7 && !sky;
}

// 相手がコンピューターなら、その側と種類。cpu は CPU 戦(棒の上の帯に「CPU Level 4」)、manemon はバトルハブの「まねもん」(棒の中に「Manemon」)
export async function readMachine(frames, ocr) {
  // キャラや演出が字にかぶったコマがあると、重ねた絵の字が欠けるので、前半だけ・後半だけでも読む
  for (const [side, list] of [frames, frames.slice(0, 3), frames.slice(3)].flatMap((f) => SIDES.map((s) => [s, f]))) {
    if (!list.length) continue;
    for (const [kind, box, word] of [['manemon', BOX.bar[side], /man.?mon/i], ['cpu', BOX.band[side], /CPU/i]]) {
      const img = darkest(list.map((f) => whiteness(f, box)));
      if (hasText(img) && word.test((await ocr.read(enlarge(img, box, LOOKS[0]))).replace(/\s/g, ''))) return { side, kind };
    }
  }
  return null;
}

export async function readMarks(frames, ocr) {
  // later: どちらかがもうラウンドを取っている = 試合の2ラウンド目から後
  const out = { later: SIDES.some((side) => isMark(frames.map((f) => markLook(f, side)))) };
  for (const side of SIDES) {
    out[side] = {
      name: await readFighter(frames.map((f) => whiteness(f, BOX.fighter[side])), side, ocr),
      mr: await readMrVotes(frames, side, ocr),
    };
  }
  return out;
}
