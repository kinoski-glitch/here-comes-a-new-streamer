// 録画に映っている「入力表示」(public/overlay/input.js)から、使う人が押したボタンを読む。
// このツール自身が描いた画面なので、場所と色が決まっていて、1コマずつ正確に読める。
// どの位置にどの技があるかは、録画したときの絵(public/shared/controller.js の drawing())で決まる。
import { GAME, placeRect, pool, runFfmpeg } from './health.js';
import { GROUND, Ground, findHumps } from './ground.js';
import { OFFSET, drawing } from '../../../public/shared/controller.js';

const FPS = 60;
// 録画を 1920×1080 にそろえたときの、入力表示の絵の左上(シーン「配信者現る」の置き場所 + 余白 + 枠)
const DEVICE = { x: 41, y: 872 };
const AREA = { x: 40, y: 870, w: 464, h: 176 };
const ON = 150; // 押しているボタンは 160 以上、押していないボタンは 40 以下
const OFF = 70;
// 並びの記録がない録画(2026年12月28日より前)は、すべてこの形。そのころは DI と DP の印の名前だけが逆だったが、光る場所は同じ
export const FIRST_DRAWING = drawing({ layout: 'leverless', scheme: 'classic' });

// 字をよけて、ボタンの内側をぐるっと見る点
const ring = (x, y, rx, ry) => Array.from({ length: 24 }, (_, i) => {
  const [dx, dy] = [Math.round(rx * Math.cos((i / 12) * Math.PI)), Math.round(ry * Math.sin((i / 12) * Math.PI))];
  return (Math.round(y) + DEVICE.y - AREA.y + dy) * AREA.w + Math.round(x) + DEVICE.x - AREA.x + dx;
});

// 絵から、見る点と、光っていたときの向き・ボタンを決める
export function lamps(art) {
  const reach = (n) => Math.min(15, n / 2 - 5);
  const parts = art.parts.filter((p) => p.dir || p.keys.length).map((p) => ({ dir: p.dir, keys: p.keys || [], points: ring(p.x + p.w / 2, p.y + p.h / 2, p.w > 50 ? p.w / 2 - 8 : reach(p.w), reach(p.h)) }));
  if (!art.stick) return { parts, stick: null };
  const { x, y, size, move } = art.stick;
  const stick = Object.entries(OFFSET).map(([dir, [dx, dy]]) => ({ dir: Number(dir), points: ring(x + size / 2 + dx * move, y + size / 2 + dy * move, 3, 3) }));
  return { parts, stick };
}

const middle = (frame, points) => points.map((p) => frame[p]).sort((a, b) => a - b)[12];
const sign = (on, plus, minus) => (on.has(plus) ? 1 : 0) - (on.has(minus) ? 1 : 0);

// 1コマから、向き(テンキー。5 がまん中)と押しているボタン。入力表示が見えていなければ null
export function readFrame(frame, { parts, stick }) {
  const dirs = new Set();
  const keys = new Set();
  let dir = 5;
  if (stick) {
    // レバーの玉は、9つの場所のどれか1つにある
    const on = stick.filter((s) => middle(frame, s.points) >= ON);
    if (on.length !== 1) return null;
    dir = on[0].dir;
  }
  for (const p of parts) {
    const v = middle(frame, p.points);
    if (v > OFF && v < ON) return null;
    if (v < ON) continue;
    if (p.dir) dirs.add(p.dir);
    for (const k of p.keys) if (!NOT_MOVES.includes(k)) keys.add(k);
    if (stick === null && p.keys.includes('UP')) dirs.add('up');
  }
  if (!stick) dir = 5 + sign(dirs, 'right', 'left') + 3 * sign(dirs, 'up', 'down');
  return { dir, keys: [...keys] };
}

// 入力表示の下に、ゲームの地面の帯をつなげる(同じ録画を2回ほどかないように)
function withGround(place, info) {
  const r = placeRect(place, info);
  const k = r.h / GAME.h;
  const [y, h] = [Math.round(r.y + GROUND.y * k), Math.round(GROUND.h * GROUND.scale * k)];
  return { split: `split=2[a][b];[b]crop=${r.w}:${h}:${r.x}:${y},scale=${GROUND.w}:${GROUND.h},pad=${AREA.w}:${GROUND.h}[g];[a]`, stack: '[i];[i][g]vstack' };
}

// from 秒から length 秒の、押し方が変わった所の並び [{ t, dir, keys }]。t は録画の中の秒。読めなければ null。
// art は録画したときの絵。place(ゲームの場所)と ground を渡すと、地面の動きも同時に読む
export async function readInputs(ffmpegPath, { file, info, from, length, place, art = FIRST_DRAWING }, { signal, ground = null } = {}) {
  const inputSize = AREA.w * AREA.h;
  const size = inputSize + (ground ? AREA.w * GROUND.h : 0);
  const frame = Buffer.alloc(size);
  const look = lamps(art);
  const out = [];
  let [filled, n, bad, last] = [0, 0, 0, ''];
  const fit = info.width === 1920 && info.height === 1080 ? '' : 'scale=1920:1080,';
  const { split, stack } = ground ? withGround(place, info) : { split: '', stack: '' };
  const filter = `fps=${FPS},format=gray,${split}${fit}crop=${AREA.w}:${AREA.h}:${AREA.x}:${AREA.y}${stack}`;
  await runFfmpeg(ffmpegPath, ['-hwaccel', 'auto', '-ss', String(from), '-t', String(length), '-i', file, '-map', '0:v:0', '-vf', filter, '-pix_fmt', 'gray', '-f', 'rawvideo', '-'], {
    signal,
    onData(d) {
      for (let i = 0; i < d.length; ) {
        const c = d.copy(frame, filled, i);
        i += c;
        filled += c;
        if (filled < size) break;
        filled = 0;
        const now = readFrame(frame, look);
        const t = from + n++ / FPS;
        if (ground && (n - 1) % (FPS / GROUND.fps) === 0) ground.add(t, frame.subarray(inputSize), AREA.w);
        const key = now && `${now.dir}${now.keys}`;
        if (!now) bad++;
        else if (key !== last) {
          last = key;
          out.push({ t, ...now });
        }
      }
    },
  });
  return n && bad / n < 0.02 ? out : null;
}

// artAt(録画の中の秒) は、そのときの入力表示の絵。
// 返すのは、ラウンドごとの { commands: 押した技, changes: 押し方の変化, humps: だれかが跳んだ所 }。読めなかったラウンドは null
export async function readMatchInputs(ffmpegPath, { file, info, place, rounds, artAt = () => FIRST_DRAWING }, opts = {}) {
  let done = 0;
  return pool(rounds, 3, async (r) => {
    const ground = new Ground();
    const changes = await readInputs(ffmpegPath, { file, info, place, art: artAt(r.from), from: r.from, length: r.to - r.from }, { ...opts, ground });
    opts.onProgress?.(++done / rounds.length);
    return changes?.length ? { commands: toCommands(changes), changes, humps: findHumps(ground.path) } : null;
  });
}

const ARROW = { 1: '↙', 2: '↓', 3: '↘', 4: '←', 6: '→', 7: '↖', 8: '↑', 9: '↗' };
const BUTTON = { LP: '弱P', MP: '中P', HP: '強P', LK: '弱K', MK: '中K', HK: '強K', L: '弱', M: '中', H: '強', SP: 'SP', AUTO: 'アシスト', TAUNT: 'アピール' };
const NOT_MOVES = ['UP', 'MULTI', 'SOUND']; // 技にならないボタン
const SAME_PRESS = 0.05; // これより短い間に押したボタンは、同時押しとみる
const AIR = 0.75; // ジャンプの入力から、着地するまでのめやす
const MOTION = 0.55; // ボタンの前、これより古い向きはコマンドに数えない
// 右向き・左向きのどちらでも読めるように、両方の形を持つ。先にあるものを優先する
const MOTIONS = [
  [/2[13]*[46][13246]*2[13]*[46]$/, 1.0], [/[63]2[3]$|323$/, MOTION], [/[41]2[1]$|121$/, MOTION], [/236$/, MOTION], [/214$/, MOTION],
];

// 1回転: 上下左右の4つが、短い間に全部入っている(P だけ。ジャンプのあとの突進技などと混ざらないように)
function turned(dirs) {
  const has = (list) => dirs.some((d) => list.includes(d));
  return has([1, 4, 7]) && has([3, 6, 9]) && has([1, 2, 3]) && has([7, 8, 9]);
}

// 押し方の並びを、「しゃがみ中K」「↓↘→+強K」のような言葉にする。[{ t, text, keys, jump }]
export function toCommands(changes) {
  const out = [];
  for (let i = 0; i < changes.length; i++) {
    const c = changes[i];
    const prev = changes[i - 1];
    if (c.dir >= 7 && !(prev?.dir >= 7)) out.push({ t: c.t, text: `${ARROW[c.dir]}(ジャンプの入力)`, keys: [], jump: true });
    const fresh = c.keys.filter((k) => !prev?.keys.includes(k));
    if (!fresh.length) continue;
    const head = out.findLast((o) => o.keys.length);
    if (head && c.t - head.t <= SAME_PRESS) {
      head.keys.push(...fresh);
      continue;
    }
    const recent = (sec) => {
      const list = [];
      for (let j = i; j >= 0; j--) {
        if (changes[j].dir !== 5 && list[0] !== changes[j].dir) list.unshift(changes[j].dir);
        if (c.t - changes[j].t > sec) break; // これより前から続いていた向きまで入れる
      }
      return list;
    };
    out.push({ t: c.t, keys: [...fresh], dir: c.dir, recent: recent(MOTION), long: recent(1.0) });
  }
  let jumped = -Infinity;
  for (const o of out) {
    if (o.jump) jumped = o.t;
    else o.text = describe(o, o.t - jumped < AIR);
  }
  // 1回転の途中の ↑ は、ジャンプではない
  const turns = out.filter((o) => o.text.startsWith('レバー1回転'));
  return out.filter((o) => !o.jump || !turns.some((c) => Math.abs(c.t - o.t) < 0.3)).map(({ t, text, keys, jump = false }) => ({ t, text, keys, jump }));
}

function describe({ keys, dir, recent, long }, air) {
  const has = (...list) => list.every((k) => keys.includes(k));
  // 前に入れながらなら、ガード中や起き上がりの切り返しになる。どちらが前かは、ここではわからない
  if (has('DI') || has('HP', 'HK')) return dir === 4 || dir === 6 ? `${ARROW[dir]}+ドライブインパクトの入力(ガード中や起き上がりなら、切り返しの「ドライブリバーサル」)` : 'ドライブインパクトの入力';
  if (has('DP') || has('MP', 'MK')) return 'パリィ(またはドライブラッシュ)の入力';
  // 押したボタンだけを書く。投げになったか、空振りや投げ抜けだったかは、入力だけではわからない
  if (has('LP', 'LK')) return '弱P+弱Kの入力(投げ・投げ抜けなど)';
  if (has('TH')) return '通常投げの入力'; // モダンの専用ボタン。弱+中は、ゲームの設定でも別の項目なので、押したとおりに書く
  const buttons = keys.map((k) => BUTTON[k] || k).join('+');
  if (turned(recent) && !/K/.test(keys.join())) return `レバー1回転+${buttons}`;
  const motion = MOTIONS.map(([re, sec]) => (sec > MOTION ? long : recent).join('').match(re)?.[0]).find(Boolean);
  if (motion) return `${[...motion].map((d) => ARROW[d]).join('')}+${buttons}`;
  if (air && dir <= 3) return `しゃがみ${buttons}(空中にいれば、ジャンプ${buttons})`; // ジャンプが出ていないこともある
  if (air) return `ジャンプのあと${buttons}`;
  if (dir <= 3) return `しゃがみ${buttons}`;
  if (dir === 4 || dir === 6) return `${ARROW[dir]}+${buttons}`;
  return buttons;
}

// from 秒から to 秒までの入力。同じものの連打は1つにまとめる
export function commandsBetween(commands, from, to) {
  const out = [];
  for (const c of commands) {
    if (c.t < from || c.t > to) continue;
    const last = out.at(-1);
    if (last?.text === c.text && c.t - last.last < 0.5) Object.assign(last, { count: last.count + 1, last: c.t });
    else out.push({ ...c, count: 1, last: c.t });
  }
  return out;
}
