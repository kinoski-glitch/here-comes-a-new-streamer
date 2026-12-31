// 1枚の画面から、リザルトの MR と、試合中の自分の MR を読む。
import { BOX, LOOKS, looksLikeText, prepare, deltaSign, parseMr, isYou } from './image.js';

const SIDES = ['left', 'right'];

// 下ごしらえを変えながら、読めるまで試す
async function readMr(frame, box, ocr, looks, opts) {
  for (const look of looks) {
    const mr = parseMr(await ocr.read(prepare(frame, box, look)), opts);
    if (mr !== null) return mr;
  }
  return null;
}

// リザルト画面。MR が出るのは自分の側だけ
export async function readResult(frame, ocr) {
  for (const side of SIDES) {
    if (!looksLikeText(frame, BOX.result[side])) continue;
    // 増減が出ているときだけ念入りに読む(ほかの場面で、むだに何度も読まないように)
    const sign = deltaSign(frame, BOX.delta[side]);
    const mr = await readMr(frame, BOX.result[side], ocr, sign === null ? LOOKS.slice(1, 2) : LOOKS, { bare: sign !== null });
    if (mr !== null) return { side, mr, sign };
  }
  return null;
}

// 試合中の画面。両側に MR が出るので、「YOU」のある側だけを読む
export async function readHud(frame, ocr) {
  const you = [];
  for (const side of SIDES) if (looksLikeText(frame, BOX.you[side]) && isYou(await ocr.read(prepare(frame, BOX.you[side])))) you.push(side);
  if (you.length !== 1) return null;
  // 増減の色のような手がかりがないので、2通りの下ごしらえで同じ値になったときだけ信じる
  // (1通りだと、1517 を続けて 1511 と読んで、なかった試合を数えることがあった)
  const seen = [];
  for (const look of LOOKS) {
    const mr = parseMr(await ocr.read(prepare(frame, BOX.hud[you[0]], look)));
    if (mr === null) continue;
    if (seen.includes(mr)) return { side: you[0], mr };
    seen.push(mr);
  }
  return null;
}
