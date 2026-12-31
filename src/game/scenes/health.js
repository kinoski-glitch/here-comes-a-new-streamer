// 録画から、体力の棒と「K.O.」の文字を1秒に10回読む。画像はこの PC の外に出さない。
import { spawn, execFile } from 'node:child_process';
import os from 'node:os';
import { AREA, SMALL, titleReader } from '../mr/title.js';

export const FPS = 10;

// ゲームの画面を 1440×810 にそろえたときの位置(1ドット=このツールの横画面の1ドット)
export const GAME = { w: 1440, h: 810 };
export const BARS = { x: 116, y: 46, w: 1210, h: 26 };
const KO = { x: 466, y: 276, w: 434, h: 224, sw: 108, sh: 56 }; // sw×sh に縮めて読む
const LEFT = { from: 534, dir: -1 };
const RIGHT = { from: 675, dir: 1 };
const LENGTH = 520; // 棒の長さ
const ROWS = [3, 20, 22]; // 「YOU」の字を避けて、上の端と下の端の近くを見る
const SLANT = 12; // 棒の端は斜めで、下の行は上の行よりこれだけ短い。青い棒は上の行が明るすぎて使えないので、足して合わせる
const CLOCK = { x: 607, w: 27 }; // 残り時間の、1の位の数字
const YOU = { left: 38, right: 1136, w: 32 }; // 「YOU」の字の場所
const FRAME = BARS.w * (BARS.h + KO.sh) * 3;
const readTitle = titleReader({ left: KO.sw, top: BARS.h, width: BARS.w }); // 試合の種類の画面は、K.O. の絵の右に、半分に縮めて置く

// 録画の中の、ゲームの場所(録画の大きさに対する割合)
export const PLACES = [
  { id: 'hub', x: 24 / 1920, y: 24 / 1080, w: 0.75, h: 0.75 }, // シーン「配信者現る」の枠
  { id: 'full', x: 0, y: 0, w: 1, h: 1 }, // 画面いっぱい
];

const even = (n) => Math.round(n / 2) * 2;
export function placeRect(place, { width, height }) {
  return { x: even(place.x * width), y: even(place.y * height), w: even(place.w * width), h: even(place.h * height) };
}

export function probeVideo(ffprobePath, file) {
  return new Promise((resolve, reject) => {
    execFile(ffprobePath, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', file], { windowsHide: true, timeout: 60000 }, (err, stdout) => {
      if (err?.code === 'ENOENT') return reject(new Error('ffprobe が見つかりません。ffmpeg を入れてください(docs/setup.md)'));
      let j = null;
      try {
        j = JSON.parse(stdout);
      } catch {
        // 下で知らせる
      }
      const { width, height } = j?.streams?.[0] || {};
      const duration = Number(j?.format?.duration);
      if (!width || !height || !(duration > 0)) return reject(new Error('録画が読めません(まだ書きこみ中か、壊れているかもしれません)'));
      resolve({ width, height, duration });
    });
  });
}

// ffmpeg を、ほかのソフトのじゃまをしない優先度で動かす。onData がなければ、終わるのを待つだけ
export function runFfmpeg(ffmpegPath, args, { signal, onData } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('中止しました'));
    const child = spawn(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
    } catch {
      // 下げられなくても、読むことはできる
    }
    let errText = '';
    const stop = () => child.kill('SIGKILL');
    signal?.addEventListener('abort', stop, { once: true });
    child.stdout.on('data', (d) => onData?.(d));
    child.stderr.on('data', (d) => (errText = (errText + d).slice(-1000)));
    child.on('error', (err) => {
      signal?.removeEventListener('abort', stop);
      reject(err.code === 'ENOENT' ? new Error('ffmpeg が見つかりません。ffmpeg を入れてください(docs/setup.md)') : err);
    });
    child.on('close', (code) => {
      signal?.removeEventListener('abort', stop);
      if (signal?.aborted) reject(new Error('中止しました'));
      else if (code === 0) resolve();
      else reject(new Error(`ffmpeg が止まりました: ${errText.trim().slice(-300)}`));
    });
  });
}

const HP = 1;
const LOST = 2;
// 左の棒(dir が -1)は赤、右の棒(1)は青。i は、棒の中央側の端からの場所。
// 空になった所は背景が透けるので、反対の色や、空の青は体力とみなさない。本物の青は赤みがほとんどなく、
// 中央から外へ、決まった割合で暗くなる(録画3本の 167 本の棒では、b が 172 から 138 へ)。空の青は、どの場所でもそれより暗い
// 外の端の近くは「YOU」の字の影でもっと暗いので、そこだけゆるめる(満タンの棒 240 コマで確かめた)
const blue = (r, g, b, i) => r < 36 && ((b - r > 85 && b > 166 - 0.075 * i) || (i > 430 && b - r > 80 && g < 60));
const red = (r, g, b, i) => (r > 130 && g < 110 && b > 50) || (i > 380 && r > 95 && g < 40 && b > 25);
export function colorOf(r, g, b, dir, i) {
  const max = Math.max(r, g, b);
  if (max - Math.min(r, g, b) < 60) return 0;
  if (dir > 0 && b === max && blue(r, g, b, i)) return HP; // 青
  if (dir < 0 && r === max && red(r, g, b, i)) return HP; // 赤
  if (r > 195 && g > 170 && b < 190) return HP; // 明るい黄(少なくなった体力)
  if (r > 80 && r < 175 && g > 65 && b < 75 && Math.abs(r - g) < 45) return LOST; // 暗い黄(いま減った分)
  return 0;
}

// 棒の中央側の端から、体力の色がどこまで続くか(0〜1)
function bar(f, { from, dir }) {
  let best = 0;
  let bestEnd = 0;
  for (const y of ROWS) {
    let hp = 0;
    let lost = 0;
    let gap = 0;
    for (let i = 4; i < LENGTH; i++) {
      const o = (y * BARS.w + from + dir * i) * 3;
      const c = colorOf(f[o], f[o + 1], f[o + 2], dir, i);
      if (c === HP && !lost) hp = i;
      else if (c === LOST) lost = i;
      if ((c === HP && !lost) || c === LOST) gap = 0;
      else if (++gap > 14) break;
    }
    const end = Math.max(hp, lost);
    if (dir > 0 && y !== ROWS[0] && hp) hp += SLANT;
    if (end > bestEnd) [best, bestEnd] = [hp, end];
  }
  return Math.min(1, best / (LENGTH - 4));
}

// かんたん配信の録画では、「YOU」の字が少しぼけて暗くなる(215 だと、自分が左側の試合が1つも読めなかった。
// 180 なら、新しい録画も前の録画も、ほとんどのコマで正しい側だけに字があると読める。2026年12月31日に測った)
const WHITE = 180;
function whiteness(f, x0) {
  let n = 0;
  for (let y = 8; y < 20; y++) {
    for (let x = x0; x < x0 + YOU.w; x++) {
      const o = (y * BARS.w + x) * 3;
      if (f[o] > WHITE && f[o + 1] > WHITE && f[o + 2] > WHITE) n++;
    }
  }
  return n / (12 * YOU.w);
}

// 「K.O.」の銀色が、K の縦棒・O の左右の縦棒の場所を、どれだけ埋めているか(いちばん少ない所)
const STROKES = [[5, 13, 3, 53], [72, 81, 9, 53], [97, 104, 9, 53]];
function silver(f) {
  let least = 1;
  for (const [x0, x1, y0, y1] of STROKES) {
    let n = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const o = ((BARS.h + y) * BARS.w + x) * 3;
        const max = Math.max(f[o], f[o + 1], f[o + 2]);
        const min = Math.min(f[o], f[o + 1], f[o + 2]);
        if (max - min < 48 && max > 150 && min < 246) n++;
      }
    }
    least = Math.min(least, n / ((x1 - x0) * (y1 - y0)));
  }
  return least;
}

// 残り時間の数字の形。明るいふちどりを、1ドット1ビットで持つ(何の数字かは読まない。同じ形かどうかだけを使う)
function clockShape(f) {
  const bits = new Uint32Array(BARS.h);
  for (let y = 0; y < BARS.h; y++) {
    for (let x = 0; x < CLOCK.w; x++) {
      const o = (y * BARS.w + CLOCK.x + x) * 3;
      if (f[o] > 200 && f[o + 1] > 120 && f[o + 2] > 200) bits[y] |= 1 << x;
    }
  }
  return bits;
}

// 体力の棒と、棒の中の字。f は BARS の所の絵
export const readBars = (f) => ({ hp: [bar(f, LEFT), bar(f, RIGHT)], you: [whiteness(f, YOU.left), whiteness(f, YOU.right)] });
export const readFrame = (f, t) => ({ t, ...readBars(f), ko: silver(f), clock: clockShape(f), title: readTitle(f) });

// 録画の from 秒から length 秒を読む
export async function readPart(ffmpegPath, part, opts = {}) {
  try {
    return await decode(ffmpegPath, part, opts, FAST);
  } catch (err) {
    if (opts.signal?.aborted) throw err;
    return decode(ffmpegPath, part, opts, SAFE); // グラフィックボードでほどけない PC や録画
  }
}

// FAST は、使うコマだけをグラフィックボードから受け取る。60枚を全部受け取ると、それだけで何倍も時間がかかる
export const FAST = { input: ['-hwaccel', 'd3d11va', '-hwaccel_output_format', 'd3d11'], head: `fps=${FPS},hwdownload,format=nv12` };
export const SAFE = { input: ['-hwaccel', 'auto'], head: `fps=${FPS}` };

async function decode(ffmpegPath, { file, rect, from, length }, { signal, onRow }, how) {
  const fit = rect.w === GAME.w && rect.h === GAME.h ? '' : `,scale=${GAME.w}:${GAME.h}`;
  const filter = [
    `[0:v:0]${how.head},crop=${rect.w}:${rect.h}:${rect.x}:${rect.y}${fit},split=4[a][b][c][d]`,
    `[a]crop=${BARS.w}:${BARS.h}:${BARS.x}:${BARS.y},format=rgb24[bars]`,
    `[b]crop=${KO.w}:${KO.h}:${KO.x}:${KO.y},scale=${KO.sw}:${KO.sh},format=rgb24[ko]`,
    `[c]crop=${AREA.w}:${AREA.h}:${AREA.x}:${AREA.y},scale=${AREA.w / 2}:${AREA.h / 2},pad=${AREA.w / 2}:${KO.sh},format=rgb24[big]`,
    `[d]crop=${SMALL.w}:${SMALL.h}:${SMALL.x}:${SMALL.y},scale=${SMALL.w / 2}:${SMALL.h / 2},pad=${BARS.w - KO.sw - AREA.w / 2}:${KO.sh},format=rgb24[small]`,
    '[ko][big][small]hstack=3[low];[bars][low]vstack[out]',
  ].join(';');
  const rows = [];
  const frame = Buffer.alloc(FRAME);
  let filled = 0;
  await runFfmpeg(ffmpegPath, [...how.input, '-ss', String(from), '-t', String(length), '-i', file, '-filter_complex', filter, '-map', '[out]', '-f', 'rawvideo', '-'], {
    signal,
    onData(d) {
      for (let i = 0; i < d.length; ) {
        const n = d.copy(frame, filled, i);
        i += n;
        filled += n;
        if (filled < FRAME) break;
        filled = 0;
        rows.push(readFrame(frame, Math.round((from + rows.length / FPS) * 10) / 10));
        onRow?.();
      }
    },
  });
  return rows;
}

// 仕事を、同時に n 個まで進める。1つ失敗したら新しいものは始めず、動いているものが終わってから知らせる
export async function pool(items, n, work) {
  const out = new Array(items.length);
  let next = 0;
  let failed = null;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length && !failed) {
      const i = next++;
      try {
        out[i] = await work(items[i], i);
      } catch (err) {
        failed ??= err;
      }
    }
  }));
  if (failed) throw failed;
  return out;
}

const fighting = (r) => r.hp[0] > 0.05 && r.hp[1] > 0.05 && r.you.some((v) => v > 0.05 && v < 0.4);

// ゲームが録画のどこに映っているか。何か所か読んで、体力の棒が見えるほうを選ぶ
export async function findPlace(ffmpegPath, file, info, { signal, samples = 24 } = {}) {
  const times = Array.from({ length: samples }, (_, i) => Math.round(((i + 0.5) / samples) * info.duration * 10) / 10);
  for (const place of PLACES) {
    const rect = placeRect(place, info);
    const seen = await pool(times, 4, async (from) => (await readPart(ffmpegPath, { file, rect, from, length: 0.1 }, { signal })).some(fighting));
    if (seen.filter(Boolean).length >= 3) return place;
  }
  throw new Error('この録画では、SF6 の体力の棒が見つかりませんでした(横画面の、対戦が映った録画だけ読めます)');
}

// 録画を4つに分けて同時に読み、時刻の順につなぐ
export async function readHealth(ffmpegPath, file, info, place, { signal, onProgress } = {}) {
  const rect = placeRect(place, info);
  const size = Math.max(60, Math.ceil(info.duration / 4 / 60) * 60);
  const parts = [];
  for (let from = 0; from < info.duration; from += size) parts.push({ file, rect, from, length: Math.min(size, info.duration - from) });
  const total = info.duration * FPS;
  let done = 0;
  const onRow = () => {
    if (++done % 100 === 0) onProgress?.(Math.min(1, done / total));
  };
  return (await pool(parts, 4, (p) => readPart(ffmpegPath, p, { signal, onRow }))).flat();
}
