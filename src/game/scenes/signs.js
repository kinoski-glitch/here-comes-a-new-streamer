// 録画から、画面の端に出る文字(REVERSAL・PUNISH COUNTER など)と、バーンアウト・相手のドライブインパクトを読む。
// 文字は Windows の文字認識で読む。画像はこの PC の外に出さない。
import { FAST, FPS, GAME, SAFE, colorOf, placeRect, pool, runFfmpeg } from './health.js';
import { Ocr } from '../mr/ocr.js';
import { enlarge } from '../mr/image.js';
import { PaintFinder, VIEW, VIEW_BYTES, canSee } from './paint.js';
import { createLogger } from '../../util/log.js';

const log = createLogger('画面の文字');
const READERS = 4;

// 1コマは、上に左右の端(文字の出る所)、中に体力の棒のまん中寄りとドライブゲージ、下に小さくした画面をつなげたもの(1440×810 での位置)
const W = 608;
const EDGE = { w: W / 2, h: 190, y: 345 };
const BARS = { x: 416, y: 46, h: 56 };
const VIEW_AT = EDGE.h + BARS.h;
const FRAME = W * (VIEW_AT + VIEW.h) * 3;
const HEALTH = [{ from: 234, dir: -1 }, { from: 375, dir: 1 }]; // 体力の棒の、まん中寄りの端
const DRIVE = [{ from: 253, dir: -1 }, { from: 355, dir: 1 }]; // ドライブゲージの、まん中寄りの端
const DRIVE_LENGTH = 246;

// ---- 文字 ----
const TEXT = { from: 44, to: 96, margin: 18, height: 17 }; // 端から何ドット目に字が始まるか
const CROP = { w: 300, h: 34 };

const dark = (f, x, y) => {
  const o = (y * W + x) * 3;
  return Math.min(f[o], f[o + 1], f[o + 2]);
};

// 文字がありそうな高さ。端の余白に白いものがなく、字の始まる所に、字の高さだけ白い点が続いている
export function findText(f, side) {
  const X = (i) => (side ? W - 1 - i : i);
  const count = (y, a, b) => {
    let n = 0;
    for (let i = a; i < b; i++) if (dark(f, X(i), y) > 185) n++;
    return n;
  };
  const text = Array.from({ length: EDGE.h }, (_, y) => count(y, TEXT.from, TEXT.to));
  const margin = text.map((n, y) => (n ? count(y, TEXT.margin, TEXT.from - 2) : 0));
  const out = [];
  for (let y = 1; y + TEXT.height < EDGE.h; y++) {
    if (text[y - 1] > 3) continue;
    const rows = text.slice(y, y + TEXT.height);
    if (rows.filter((n) => n >= 5 && n <= 40).length < TEXT.height - 2) continue;
    if (margin.slice(y, y + TEXT.height).reduce((a, b) => a + b, 0) > 3) continue;
    out.push(y);
    y += CROP.h - 8;
  }
  return out;
}

function cutText(f, side, y) {
  const x0 = side ? W - CROP.w : 0;
  const y0 = Math.max(0, Math.min(EDGE.h - CROP.h, y - 8));
  const img = new Uint8Array(CROP.w * CROP.h);
  for (let j = 0; j < CROP.h; j++) for (let i = 0; i < CROP.w; i++) img[j * CROP.w + i] = dark(f, x0 + i, y0 + j);
  return img;
}

// 読んだ文字が、どの知らせか。少し読みまちがえていても、特徴のある所で決める
export function signName(text) {
  const t = String(text || '').toUpperCase().replace(/[^A-Z]/g, '');
  if (/KNOCK|DOWN/.test(t)) return 'down';
  if (/PUNI|UNISH|ISHC|HCOUN/.test(t)) return 'punish';
  if (/REVER|VERSA/.test(t)) return 'reversal';
  if (/THROW|ESCAP/.test(t)) return 'escape';
  if (/^.?STUN.?$/.test(t)) return 'stun';
  if (/COUNT|OUNTER/.test(t)) return 'counter';
  return null;
}

// 1コマずつの読み取り [{ t, side, kind }] を、「いつ出たか」にまとめる。1コマだけのものは信じない
const SAME_SIGN = 0.5;
export function groupSigns(list) {
  const open = [];
  const line = (kind) => (kind === 'punish' ? 'counter' : kind); // 薄くなると、PUNISH の字だけ読めないことがある
  for (const { t, side, kind } of list.toSorted((a, b) => a.t - b.t)) {
    const s = open.findLast((o) => o.side === side && line(o.kind) === line(kind));
    if (s && t - s.end <= SAME_SIGN) {
      s.end = t;
      s.count++;
      if (kind === 'punish') s.kind = kind;
    } else open.push({ t, end: t, side, kind, count: 1 });
  }
  return open.filter((s) => s.count >= 2).map(({ t, side, kind }) => ({ t, side, kind }));
}

// ---- バーンアウト ----
const NO_COLOR = 3; // これ以下の列しか色がなければ、ゲージは空
const BURN_SEC = 2;
const SAME_BURN = 3; // 回復したゲージが、これより早くまた空になることはない(前を何かが通って、切れて見えただけ)
const BLINK = 0.4; // ゲージの前を通るものなどで、これより短く色が見えても、続いているとみなす

const driveColor = (r, g, b) => b <= r && b <= g && Math.max(r, g) > 120 && Math.max(r, g) - b > 90; // 緑・黄・だいだい

// ゲージに色のついた列の数。体力の棒も見えない(演出で隠れている)ときは null
export function readDrive(f) {
  const at = (x, y) => ((EDGE.h + y) * W + x) * 3;
  const visible = HEALTH.some(({ from, dir }) => {
    let n = 0;
    for (let i = 4; i < 30; i++) {
      const o = at(from + dir * i, 20);
      if (colorOf(f[o], f[o + 1], f[o + 2], dir, i)) n++;
    }
    return n > 15;
  });
  if (!visible) return null;
  return DRIVE.map(({ from, dir }) => {
    let cols = 0;
    for (let n = 0; n < DRIVE_LENGTH; n++) {
      let c = 0;
      for (let y = 44; y < 51; y++) {
        const o = at(from + dir * n, y);
        if (driveColor(f[o], f[o + 1], f[o + 2])) c++;
      }
      if (c >= 3) cols++;
    }
    return cols;
  });
}

// ゲージの残り(0〜6本)。まん中から、色の続いている所まで。棒の切れ目は数えない
const SLIT = 12;
export function driveLevel(f) {
  return DRIVE.map(({ from, dir }) => {
    let end = 0;
    for (let n = 0; n < DRIVE_LENGTH && n - end <= SLIT; n++) {
      let c = 0;
      for (let y = 44; y < 51; y++) {
        const o = ((EDGE.h + y) * W + from + dir * n) * 3;
        if (driveColor(f[o], f[o + 1], f[o + 2])) c++;
      }
      if (c >= 3) end = n + 1;
    }
    return Math.round((end / DRIVE_LENGTH) * 60) / 10;
  });
}

// rows: [{ t, drive: [左, 右] か null }]。空だった所の [始まり, 終わり]
export function burnouts(rows, side) {
  const out = [];
  let run = null;
  const close = (last) => {
    if (run && (run.seen >= BURN_SEC * FPS || (last && run.seen >= FPS))) out.push([run.from, run.to]);
    run = null;
  };
  for (const { t, drive } of rows) {
    if (!drive) continue; // 隠れているあいだは、前のまま続いているとみなす
    if (drive[side] <= NO_COLOR) {
      run ??= { from: t, seen: 0 };
      run.to = t;
      run.seen++;
      run.color = 0;
    } else if (run && ++run.color > BLINK * FPS) close(false);
  }
  close(true);
  return out.reduce((list, b) => {
    const last = list.at(-1);
    if (last && b[0] - last[1] <= SAME_BURN) last[1] = b[1];
    else list.push(b);
    return list;
  }, []);
}

// ---- 録画から ----
async function decode(ffmpegPath, { file, rect, from, length }, { signal, onFrame }, how) {
  const fit = rect.w === GAME.w && rect.h === GAME.h ? '' : `,scale=${GAME.w}:${GAME.h}`;
  const filter = [
    `[0:v:0]${how.head},crop=${rect.w}:${rect.h}:${rect.x}:${rect.y}${fit},format=rgb24,split=4[a][b][c][d]`,
    `[a]crop=${EDGE.w}:${EDGE.h}:0:${EDGE.y}[l]`,
    `[b]crop=${EDGE.w}:${EDGE.h}:${GAME.w - EDGE.w}:${EDGE.y}[r]`,
    `[c]crop=${W}:${BARS.h}:${BARS.x}:${BARS.y}[g]`,
    `[d]crop=${VIEW.crop.w}:${VIEW.crop.h}:${VIEW.crop.x}:${VIEW.crop.y},scale=${VIEW.w}:${VIEW.h}:flags=area,pad=${W}:${VIEW.h}:0:0[v]`,
    '[l][r]hstack[t]', '[t][g][v]vstack=inputs=3[out]',
  ].join(';');
  const frame = Buffer.alloc(FRAME);
  let filled = 0;
  let n = 0;
  await runFfmpeg(ffmpegPath, [...how.input, '-ss', String(from), '-t', String(length), '-i', file, '-filter_complex', filter, '-map', '[out]', '-f', 'rawvideo', '-'], {
    signal,
    onData(d) {
      for (let i = 0; i < d.length; ) {
        const c = d.copy(frame, filled, i);
        i += c;
        filled += c;
        if (filled < FRAME) break;
        filled = 0;
        onFrame(frame, Math.round((from + n++ / FPS) * 10) / 10);
      }
    },
  });
}

// 1コマの中の、小さくした画面
const view = Buffer.alloc(VIEW_BYTES);
function cutView(f) {
  for (let y = 0; y < VIEW.h; y++) f.copy(view, y * VIEW.w * 3, (VIEW_AT + y) * W * 3, ((VIEW_AT + y) * W + VIEW.w) * 3);
}

// 文字認識を何本か動かし、頼まれた順に読む。1本も動かなければ null
async function openReaders(makeOcr) {
  const opened = await Promise.allSettled(Array.from({ length: READERS }, () => makeOcr().open()));
  const readers = opened.filter((o) => o.status === 'fulfilled').map((o) => o.value);
  if (!readers.length) {
    log.warn('Windows の OCR が使えないので、画面の端の文字は読まずに続けます', opened[0].reason?.message);
    return null;
  }
  const waiting = [];
  const free = [...readers];
  const next = () => {
    if (!free.length || !waiting.length) return;
    const ocr = free.pop();
    const { img, done, fail } = waiting.shift();
    ocr.read(enlarge(img, CROP, { scale: 3, cut: 120, gain: 3 }, 20)).then(done, fail).finally(() => {
      free.push(ocr);
      next();
    });
  };
  return {
    read: (img) => new Promise((done, fail) => {
      waiting.push({ img, done, fail });
      next();
    }),
    close: () => readers.forEach((r) => r.close()),
  };
}

// ラウンドごとの { signs: [{ t, side, kind }] か null, burnout: [左, 右], drive: [{ t, level: [左, 右] か null }], impacts: 相手のインパクトの時刻 か null, painted: 自分のインパクトの塗りが見えた時刻 か null }(null は、色を知らないキャラ)。side は 0 が左、1 が右
// fighters はラウンドごとの、キャラの名前 { me, opp }
export async function readSigns(ffmpegPath, { file, info, place, rounds, fighters = [] }, { signal, onProgress, makeOcr = () => new Ocr() } = {}) {
  const readers = await openReaders(makeOcr);
  const rect = placeRect(place, info);
  let done = 0;
  try {
    return await pool(rounds, 4, async (round, i) => {
      const foe = round.side === 'right' ? 0 : 1;
      const part = { file, rect, from: round.from, length: round.to - round.from + 0.6 };
      const run = async (how) => {
        const rows = [];
        const found = [];
        const { me, opp } = fighters[i] || {};
        const finder = (name) => (canSee(name) ? new PaintFinder(name) : null);
        const paint = opp === me ? null : finder(opp); // 同じキャラどうしは、どちらの塗りかわからない
        const own = finder(me);
        await decode(ffmpegPath, part, { signal, onFrame(f, t) {
          const drive = readDrive(f);
          const level = drive && driveLevel(f);
          rows.push({ t, drive, level });
          if (paint || own) cutView(f);
          paint?.push(view, t, level && level[foe]);
          own?.push(view, t, null);
          if (readers) for (const side of [0, 1]) for (const y of findText(f, side)) found.push(readers.read(cutText(f, side, y)).then((text) => ({ t, side, kind: signName(text) }), () => ({})));
        } }, how);
        const signs = readers ? groupSigns((await Promise.all(found)).filter((x) => x.kind)) : null;
        return { signs, burnout: [0, 1].map((side) => burnouts(rows, side)), drive: rows.map(({ t, level }) => ({ t, level })), impacts: paint?.done() ?? null, painted: own?.painted() ?? null };
      };
      const out = await run(FAST).catch((err) => {
        if (signal?.aborted) throw err;
        return run(SAFE); // グラフィックボードでほどけない PC や録画
      });
      onProgress?.(++done / rounds.length);
      return out;
    });
  } finally {
    readers?.close();
  }
}
