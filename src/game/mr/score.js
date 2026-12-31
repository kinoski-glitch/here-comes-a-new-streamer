// リザルト画面の真ん中に出る「WIN 2-0 LOSE」と、ランクマッチのときだけ横に出る LP・MR を読む。
// 1枚の画面(image.js の帯だけの絵)を見る。
import { LOOKS, offset, prepare } from './image.js';

const SIDES = ['left', 'right'];
// 左右の言葉の場所。勝った側は白い WIN、負けた側は灰色の LOSE
const WORD = { left: { x: 826, y: 842, w: 62, h: 28 }, right: { x: 1034, y: 842, w: 62, h: 28 } };
// 自分の側に出る「209622 LP +50  1416 MR +9」。左の側のときは、鏡に写した場所
const POINTS = { left: { x: 90, y: 884, w: 300, h: 30 }, right: { x: 1510, y: 884, w: 300, h: 30 } };

// 白い点と、灰色の点の割合
function shades(frame, { x, y, w, h }) {
  let white = 0;
  let gray = 0;
  for (let j = 0; j < h; j++) {
    let p = offset(x, y + j);
    for (let i = 0; i < w; i++, p += 3) {
      const max = Math.max(frame[p], frame[p + 1], frame[p + 2]);
      const min = Math.min(frame[p], frame[p + 1], frame[p + 2]);
      if (min > 215) white++;
      else if (min > 115 && max - min < 40) gray++;
    }
  }
  return { white: white / (w * h), gray: gray / (w * h) };
}

// 勝った側('left' か 'right')。リザルト画面でなければ null。
// 文字を読むのは重いので、先に明るさで、ありそうな画面だけにしぼる
export async function readWinner(frame, ocr) {
  const [l, r] = SIDES.map((s) => shades(frame, WORD[s]));
  const side = l.white > r.white ? 'left' : 'right';
  const [win, lose] = side === 'left' ? [l, r] : [r, l];
  if (win.white < 0.3 || win.white > 0.7 || lose.white > 0.03 || lose.gray < 0.15 || lose.gray > 0.8) return null;
  return /W[I1L|]N/i.test((await ocr.read(prepare(frame, WORD[side], LOOKS[0]))).normalize('NFKC').replace(/\s/g, '')) ? side : null;
}

// ランクマッチの LP か MR が出ているか
export async function hasPoints(frame, ocr) {
  for (const side of SIDES) {
    for (const look of LOOKS) if (/\d(LP|MR)/i.test((await ocr.read(prepare(frame, POINTS[side], look))).normalize('NFKC').replace(/\s/g, ''))) return true;
  }
  return false;
}
