// 待ち時間を切った動画で、相手の名前・コメント・クラブ名を隠す。隠す部分と隠し方は、使う人が選ぶ。
// 名前が映るのは「試合中の体力の棒の下」「リザルト画面」「VS の画面」の3か所。
// 試合中は試合の一覧の時刻で、リザルトと VS の画面は録画の絵を見て、いつ映っているかを決める。
// 録画の絵は、この PC の中で読むだけで、外には送らない。
import { GAME, placeRect, runFfmpeg } from '../game/scenes/health.js';

// ゲームの画面を 1440×810 にそろえたときの、名前の場所。left / right は、その名前の人が試合で立っていた側
export const BOXES = {
  hud: { left: { x: 146, y: 76, w: 236, h: 32 }, right: { x: 1058, y: 76, w: 236, h: 32 } }, // 体力の棒の下(MR の横)
  result: { left: { x: 14, y: 636, w: 316, h: 50 }, right: { x: 1110, y: 636, w: 316, h: 50 } }, // リザルト画面の下の帯
  vs: { left: { x: 234, y: 672, w: 296, h: 40 }, right: { x: 1004, y: 672, w: 284, h: 40 } }, // VS の画面の下の札の1行目
  // 称号かコメントの文。ゲームが用意した称号か、その人が自由に書いた文かを見分けられないので、「コメント・称号」としてまとめて選ぶ
  hudNote: { left: { x: 236, y: 6, w: 184, h: 38 }, right: { x: 1020, y: 6, w: 184, h: 38 } }, // 体力の棒の上の札
  vsNote: { left: { x: 194, y: 738, w: 336, h: 28 }, right: { x: 956, y: 738, w: 314, h: 28 } }, // VS の画面の札の3行目(右の端の MR にかからないように)
  hudClub: { left: { x: 12, y: 146, w: 228, h: 38 }, right: { x: 1200, y: 146, w: 228, h: 38 } }, // クラブ名(入っている人だけ。MASTER の印の下)
  vsClub: { left: { x: 194, y: 712, w: 336, h: 26 }, right: { x: 956, y: 712, w: 314, h: 26 } }, // VS の画面の札の2行目(クラブに入っていなければ、空いている)
};
// 隠す部分ごとの、場所。同じ画面に出るものは、同じあいだ映っている
const PART_BOXES = { name: ['hud', 'result', 'vs'], comment: ['hudNote', 'vsNote'], club: ['hudClub', 'vsClub'] };
export const PARTS = Object.keys(PART_BOXES);
export const STYLES = ['mosaic', 'blur', 'black'];
export const SCREENS = ['hud', 'result', 'vs'];
export const screenOf = (box) => SCREENS.find((s) => box.startsWith(s));

// 設定(edit)から、隠す部分と隠し方を決める。はっきり外したものだけを隠さず、知らない隠し方はモザイクにする
export function hideChoice({ hide = {}, hideStyle } = {}) {
  return { parts: PARTS.filter((p) => hide[p] !== false), style: STYLES.includes(hideStyle) ? hideStyle : STYLES[0] };
}

// 画面を見つけるのに読む帯(1440×810 での行)と、1秒に読む枚数
const BAND = { y: 600, h: 112 };
export const SCAN_FPS = 5;
const BAND_BYTES = GAME.w * BAND.h * 3;

// リザルト画面の「勝率」の棒。上と下のふちが、細く明るい線になっている(色は、勝っている側で赤か青)
const GAUGE = { x0: 590, x1: 850, skip: [690, 750], top: [689, 693], bottom: [699, 703], above: 685, inside: 696, below: 707 };
const LINE = 35; // ふちの線が、まわりよりこれだけ明るい
const GAUGE_RATE = 0.7;
// VS の画面の、キャラの名前(大きな白い字)
const VS_NAME = { left: { x: 76, y: 612, w: 195, h: 46 }, right: { x: 1170, y: 612, w: 195, h: 46 } };
const VS_DEPTH = 4; // 重ねる枚数。字は動かず、背景は動くので、ずっと白い所だけが残る
const VS_WHITE = 170;

const SIDES = ['left', 'right'];
export const other = (side) => (side === 'left' ? 'right' : 'left');

const light = (f, x, y) => {
  const p = ((y - BAND.y) * GAME.w + x) * 3;
  return (f[p] + f[p + 1] + f[p + 2]) / 3;
};

// 1枚の帯(1440×BAND.h、RGB)が、リザルト画面か
export function isResult(f) {
  let ok = 0;
  let all = 0;
  for (let x = GAUGE.x0; x <= GAUGE.x1; x += 2) {
    if (x > GAUGE.skip[0] && x < GAUGE.skip[1]) continue; // 「勝率」の字
    all++;
    const line = ([a, b]) => Math.max(...Array.from({ length: b - a + 1 }, (_, i) => light(f, x, a + i)));
    const inside = light(f, x, GAUGE.inside);
    const top = line(GAUGE.top) - Math.max(light(f, x, GAUGE.above), inside);
    const bottom = line(GAUGE.bottom) - Math.max(light(f, x, GAUGE.below), inside);
    if (top > LINE && bottom > LINE) ok++;
  }
  return ok / all >= GAUGE_RATE;
}

// 白い所の割合(字がありそうか)
function whiteRate(img) {
  let n = 0;
  for (const v of img) if (v > VS_WHITE) n++;
  return n / img.length;
}

// 続けて見た帯から、VS の画面かを決める。両側のキャラの名前が、動かない白い字として見えている
export class VsLook {
  constructor() {
    this.past = { left: [], right: [] };
  }

  see(f) {
    // 両側とも毎回重ねる(片側が見えなくても、もう片側の重ねた絵を止めない)
    const seen = SIDES.map((side) => {
      const { x, y, w, h } = VS_NAME[side];
      const img = new Uint8Array(w * h);
      for (let j = 0; j < h; j++) {
        let p = ((y + j - BAND.y) * GAME.w + x) * 3;
        for (let i = 0; i < w; i++, p += 3) img[j * w + i] = Math.min(f[p], f[p + 1], f[p + 2]);
      }
      const list = this.past[side];
      list.push(img);
      if (list.length > VS_DEPTH) list.shift();
      if (list.length < VS_DEPTH) return false;
      const still = Uint8Array.from(list[0]);
      for (const v of list.slice(1)) for (let i = 0; i < still.length; i++) if (v[i] < still[i]) still[i] = v[i];
      const r = whiteRate(still);
      return r > 0.05 && r < 0.6;
    });
    return seen.every(Boolean);
  }
}

// 1枚ずつの答え(t 秒に見えたか)を、映っていたあいだにまとめる。短すぎるものは捨て、前後に余裕をつける
export function spans(hits, { minFrames, gap = 0.6, before, after }) {
  const out = [];
  for (const t of hits) {
    const last = out.at(-1);
    if (last && t - last.to <= gap) {
      last.to = t;
      last.n++;
    } else out.push({ from: t, to: t, n: 1 });
  }
  return out.filter((s) => s.n >= minFrames).map((s) => [Math.max(0, s.from - before), s.to + 1 / SCAN_FPS + after]);
}

export const RESULT_RULES = { minFrames: 2, before: 0.4, after: 0.4 }; // 帯が動いて入ってくるぶん、少し前から
export const VS_RULES = { minFrames: 10, before: 1.2, after: 0.4 }; // VS の画面は3秒ほど出ている。重ねて読むぶん、見つかるのが遅れる

// 録画の [from, to] 秒を読んで、リザルトと VS の画面が映っていた所を返す
export async function scanScreens(ffmpegPath, { file, info, place, from, to }, { signal } = {}) {
  const r = placeRect(place, info);
  const result = [];
  const vs = [];
  const look = new VsLook();
  let rest = Buffer.alloc(0);
  let n = 0;
  await runFfmpeg(ffmpegPath, [
    '-ss', from.toFixed(3), '-t', (to - from).toFixed(3), '-i', file, '-map', '0:v:0',
    '-vf', `fps=${SCAN_FPS},crop=${r.w}:${r.h}:${r.x}:${r.y},scale=${GAME.w}:${GAME.h}:flags=bicubic,crop=${GAME.w}:${BAND.h}:0:${BAND.y}`,
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
  ], {
    signal,
    onData: (d) => {
      rest = rest.length ? Buffer.concat([rest, d]) : d;
      while (rest.length >= BAND_BYTES) {
        const f = rest.subarray(0, BAND_BYTES);
        const t = from + n++ / SCAN_FPS;
        if (isResult(f)) result.push(t);
        if (look.see(f)) vs.push(t);
        rest = rest.subarray(BAND_BYTES);
      }
    },
  });
  return { result, vs };
}

// 試合の、自分の側。ラウンドごとの「YOU」の側がそろっていればその側、なければ記録の側、それもなければ null(わからない)
export function sideOf(match) {
  const sides = new Set((match.rounds || []).map((r) => r.side).filter(Boolean));
  if (sides.size === 1) return [...sides][0];
  if (sides.size === 0 && SIDES.includes(match.side)) return match.side;
  return null;
}

// 人との対戦だけ。CPU 戦とまねもんの名前は、人の名前ではない
const human = (m) => !['cpu', 'manemon'].includes(m.kind);

const HUD_BEFORE = 2; // 「ROUND 1」の声のころから、体力の棒が出る
const RESULT_WAIT = 15; // 決着から、これだけのあいだに出るリザルト画面を、その試合のものとみなす。見つからなければ、体力の棒もこのあいだ残っているとみなす(K.O. のまま画面が止まることがある)
const GUESS_FROM = 2.5; // リザルト画面が見つからないとき、念のため隠し始める所(決着から)
const VS_AFTER_KO = 5; // 決着からこれだけのあいだは、VS の画面は出ない(リザルト画面か、勝ったキャラの画面)
const NEW_GAP = 20; // 前の試合からこれより間があいていれば、新しい相手で、VS の画面が出たはず(再戦は 10 秒ほど)
const VS_WAIT = 25; // VS の画面は、試合の始まりのこれだけ前までに出る
const VS_NEAR = 12; // VS の画面が終わってから、ふつうはこれより早く試合が始まる(試した録画で 3〜10 秒)

// 試合の一覧と見つけた画面から、隠す所を決める。答えは { box, side, from, to } の並び(録画の中の秒)
// parts: 隠す部分。自分の側がわからない試合は、両方の側を隠す(仮。2026-12-30 に仮で決めた)
export function planMasks(matches, { result = [], vs = [] }, { kept = null, parts = PARTS } = {}) {
  const masks = [];
  const chosen = parts.flatMap((p) => PART_BOXES[p]);
  const add = (screen, sides, from, to, guess = false) => {
    for (const b of chosen.filter((x) => screenOf(x) === screen)) for (const side of sides) masks.push({ box: b, side, from, to, ...(guess ? { guess } : {}) });
  };
  const opps = (m) => {
    const me = sideOf(m);
    return me ? [other(me)] : SIDES;
  };
  const report = { matches: 0, unknownSide: 0, results: 0, guessed: 0, vs: 0, vsGuessed: 0 };
  const onResult = parts.includes('name'); // リザルト画面に出るのは名前だけ
  const inKept = (a, b) => !kept || kept.some(([x, y]) => x < b && y > a);
  matches.forEach((m, i) => {
    if (!human(m)) return;
    report.matches++;
    if (!sideOf(m)) report.unknownSide++;
    const next = matches[i + 1]?.from ?? Infinity;
    const shown = result.filter(([a]) => a >= m.to - 1 && a <= Math.min(m.to + RESULT_WAIT, next));
    const hudEnd = shown.length ? shown[0][0] + 0.4 : m.to + RESULT_WAIT; // リザルト画面と少し重ねる
    add('hud', opps(m), m.from - HUD_BEFORE, Math.min(hudEnd, next - HUD_BEFORE));
    for (const [a, b] of shown) add('result', opps(m), a, b);
    if (!onResult) return;
    if (shown.length) report.results++;
    else if (inKept(m.to + GUESS_FROM, m.to + RESULT_WAIT)) {
      // 見つけられなかった(画面の作りや言語がちがう、すぐに飛ばした、など)。迷ったら隠す
      add('result', opps(m), m.to + GUESS_FROM, Math.min(m.to + RESULT_WAIT, next - HUD_BEFORE), true);
      report.guessed++;
    }
  });
  // VS の画面は、次の試合の前に出る。試合の途中や、決着のすぐあとには出ない(白い光などの見まちがい)
  const real = vs.filter(([a, b]) => !matches.some((x) => a < x.to + VS_AFTER_KO && b > x.from));
  for (const [a, b] of real) {
    const m = matches.find((x) => x.from >= b - 1);
    if (m && !human(m)) continue;
    // 試合がすぐに始まらなかった VS の画面は、相手が抜けて組み直したものかもしれず、どちら側かわからないので両方
    add('vs', m && m.from - b <= VS_NEAR ? opps(m) : SIDES, a, b);
    if (inKept(a, b)) report.vs++;
  }
  // 新しい相手との試合(前の試合から間があいている)の前に VS の画面が見つからず、その前を残しているときは、念のため隠す
  matches.forEach((m, i) => {
    const prev = matches[i - 1];
    if (!human(m) || (prev && m.from - prev.to < NEW_GAP)) return;
    if (real.some(([, b]) => b <= m.from && b >= m.from - VS_WAIT)) return;
    const from = Math.max(m.from - VS_WAIT, prev ? prev.to + VS_AFTER_KO : 0);
    const to = m.from - HUD_BEFORE;
    if (to - from < 1 || !inKept(from, to)) return;
    add('vs', opps(m), from, to, true);
    report.vsGuessed++;
  });
  return { masks: masks.filter((k) => k.to > k.from), report };
}

// 選んだ所を隠す ffmpeg の書き方。
// mosaic: 切り抜いて小さくし、粗く戻して重ねる / blur: モザイクにしてから、なめらかにする(残る情報はモザイクより増えない) / black: 黒でぬる
// masks の時刻は、この部分の動画の中の秒。答えは -vf に入れる、入口と出口が1つずつのフィルター
// prefix: 1つのフィルターの中に何度も入れるときの、ラベルの頭
export function hideFilter(masks, { place, info, style = 'mosaic', block = 16, prefix = '' }) {
  if (!masks.length) return '';
  const rect = placeRect(place, info);
  const k = rect.w / GAME.w;
  const groups = new Map();
  for (const m of masks) {
    const key = `${m.box}.${m.side}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push([m.from, m.to]);
  }
  const even = (n) => Math.max(2, Math.round(n / 2) * 2);
  const parts = [];
  let label = 'in0';
  let n = 0;
  const p = prefix;
  for (const [key, times] of groups) {
    const [box, side] = key.split('.');
    const b = BOXES[box][side];
    const x = Math.round(rect.x + b.x * k);
    const y = Math.round(rect.y + b.y * k);
    const w = even(b.w * k);
    const h = even(b.h * k);
    const size = Math.max(4, Math.round(block * k));
    const enable = times.map(([a, c]) => `between(t,${a.toFixed(2)},${c.toFixed(2)})`).join('+');
    if (style === 'black') {
      parts.push(`drawbox=x=${x}:y=${y}:w=${w}:h=${h}:color=black:t=fill:enable='${enable}'`);
      continue;
    }
    const out = `${p}m${n}`;
    parts.push(`[${label}]split=2[${p}b${n}][${p}f${n}]`, `[${p}f${n}]crop=${w}:${h}:${x}:${y},scale=${Math.max(1, Math.round(w / size))}:${Math.max(1, Math.round(h / size))}:flags=area,scale=${w}:${h}:flags=neighbor${style === 'blur' ? `,gblur=sigma=${size / 2}` : ''}[${p}k${n}]`, `[${p}b${n}][${p}k${n}]overlay=x=${x}:y=${y}:enable='${enable}'[${out}]`);
    label = out;
    n++;
  }
  if (style === 'black') return parts.join(',');
  // 入口と出口のラベルを外して、-vf のほかのフィルターとつなげられるようにする
  return parts.join(';').replace(/^\[in0\]/, '').replace(new RegExp(`\\[${label}\\]$`), '');
}

// 録画の中の秒の masks から、残す所 [from, to] にかかるものだけを、その部分の中の秒にして返す
export function masksIn(masks, [from, to]) {
  return masks.filter((m) => m.to > from && m.from < to).map((m) => ({ ...m, from: Math.max(0, m.from - from), to: Math.min(to, m.to) - from }));
}
