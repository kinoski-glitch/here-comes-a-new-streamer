// 待ち時間を切る所を決める。迷ったら残す: 声があったかわからない所は切らない。
import { whoOf, resultOf } from './draft.js';

const BEFORE = 2; // 試合の始まりの前
const AFTER = 5; // 決着のあと(勝ち負けの文字を出す)
const PAD = 2; // 声の前後
const JOIN = 4; // あいだがこれより短ければ、切らない
const CALL = -65; // これより大きければ、通話の声がある(だれも話していなければ音は0)
const MIC = -50; // マイクは、これより大きく、いつもの音より RISE 以上大きければ、声がある
const RISE = 12;
const EDGE = 5; // 録画の始まりと終わりは、記録がこのくらい遅れたり早く終わったりする
const NOISY = -45; // いつもこれより大きいマイクは、声を見分けられない
// つなぎ目で前と次の音を重ねる長さ(秒)。[つなぎ目の前, うしろ]
export const OVERLAP = { cross: [0.25, 0.25], L: [0.25, 1], J: [1, 0.25], both: [0.75, 0.75] };
const NEAR = [3, 1]; // 声を見る所: 残す所の端の内側3秒と、切り捨てる側の1秒

// rows: 録画の中の秒(at)ごとの、マイクと通話の大きさと、読み上げ中か(tts)。1つの行は、その前の1秒のこと
export function voiceAt(rows, duration) {
  const seconds = new Array(Math.ceil(duration)); // 記録のない秒は undefined
  const mics = rows.map((r) => r.mic).filter((v) => v > -100).sort((a, b) => a - b);
  const usual = mics.length ? mics[Math.floor(mics.length * 0.2)] : -100;
  const noisy = usual > NOISY;
  for (const r of rows) {
    const voice = r.tts || r.call > CALL || r.mic > Math.max(MIC, usual + RISE);
    const state = voice ? 'voice' : noisy && r.mic > -100 ? 'unknown' : 'quiet';
    // 時刻のずれを見こんで、前後の秒にもかける。声のある・わからないを優先する
    for (const s of [Math.floor(r.at - 1), Math.floor(r.at)]) {
      if (s < 0 || s >= seconds.length) continue;
      if (!seconds[s] || state === 'voice' || (state === 'unknown' && seconds[s] === 'quiet')) seconds[s] = state;
    }
  }
  // 録画の両端の、記録のない数秒は、となりが静かなら静かとみなす(切れはしが残らないように)
  const known = seconds.findIndex(Boolean);
  const last = seconds.findLastIndex(Boolean);
  if (known > 0 && known <= EDGE && seconds[known] === 'quiet') seconds.fill('quiet', 0, known);
  if (last >= 0 && seconds.length - 1 - last <= EDGE && seconds[last] === 'quiet') seconds.fill('quiet', last + 1);
  return { seconds: Array.from(seconds, (v) => v || 'unknown'), noisy };
}

// noVoice: 「残したい声は入っていない」と使う人が答えた。わからない所も切る(声の記録がある所は、それでも残す)
export function planCut({ duration, matches, rows = [], noVoice = false }) {
  if (!matches.length) throw new Error('この録画には試合がありません');
  const spans = matches.map((m) => [m.from - BEFORE, m.to + AFTER]);
  const { seconds, noisy } = voiceAt(rows, duration);
  for (const [s, v] of seconds.entries()) if (v === 'voice' || (v === 'unknown' && !noVoice)) spans.push(v === 'voice' ? [s - PAD, s + 1 + PAD] : [s, s + 1]);
  const keep = [];
  for (const [a, b] of spans.map(([x, y]) => [Math.max(0, x), Math.min(duration, y)]).sort((x, y) => x[0] - y[0])) {
    if (b <= a) continue;
    const last = keep.at(-1);
    if (last && a - last[1] < JOIN) last[1] = Math.max(last[1], b);
    else keep.push([a, b]);
  }
  if (keep[0][0] < JOIN) keep[0][0] = 0;
  if (duration - keep.at(-1)[1] < JOIN) keep.at(-1)[1] = duration;
  // 切ったあとの時刻に直す
  const starts = [];
  let length = 0;
  for (const [a, b] of keep) {
    starts.push(length);
    length += b - a;
  }
  const move = (t) => {
    const i = keep.findIndex(([a, b]) => t >= a && t <= b);
    return i < 0 ? 0 : starts[i] + t - keep[i][0];
  };
  return {
    keep,
    length,
    source: matches, // 録画の中の時刻のまま
    matches: matches.map((m) => ({ ...m, from: move(Math.max(0, m.from)), to: move(Math.min(duration, m.to)) })),
    joins: joinsOf(keep, seconds, { noVoice, duration }),
    voiceSec: seconds.filter((v) => v === 'voice').length,
    unknownSec: seconds.filter((v) => v === 'unknown').length,
    noisy,
  };
}

// つなぎ目ごとの、音の重ね方。before: つなぎ目の前に重ねる秒 / after: うしろ
// 前の残す所の終わりに声があれば L カット、次の始まりにあれば J カット
export function joinsOf(keep, seconds, { noVoice = false, duration = Infinity } = {}) {
  const speaks = (from, to) => {
    for (let s = Math.max(0, Math.floor(from)); s < Math.min(seconds.length, Math.ceil(to)); s++) if (seconds[s] === 'voice' || (seconds[s] === 'unknown' && !noVoice)) return true;
    return false;
  };
  const ms = (v) => Math.floor(v * 1000) / 1000;
  return keep.slice(1).map(([c, d], i) => {
    const [a, b] = keep[i];
    const tail = speaks(b - NEAR[0], b + NEAR[1]);
    const head = speaks(c - NEAR[1], c + NEAR[0]);
    const kind = tail && head ? 'both' : tail ? 'L' : head ? 'J' : 'cross';
    let [before, after] = OVERLAP[kind];
    // 残す所の半分まで・録画の端まで
    before = Math.min(before, (b - a) / 2, c);
    after = Math.min(after, (d - c) / 2, duration - b);
    // 切り捨てる所の長さまで(同じ音を2度使わない)
    const room = c - b;
    if (before + after > room) [before, after] = [before * room / (before + after), after * room / (before + after)];
    return { kind, before: ms(Math.max(0, before)), after: ms(Math.max(0, after)) };
  });
}

// 画面に出す文字。時刻は、残した所([a, b])の中での秒
export function captions(matches, [a, b]) {
  const out = [];
  for (const [i, m] of matches.entries()) {
    if (m.from < a || m.from > b) continue;
    const mr = m.mrBefore && m.mr ? `　MR ${m.mrBefore} → ${m.mr}` : '';
    out.push({ from: Math.max(0, m.from - a - 1.8), to: m.from - a + 5, text: `${i + 1}試合目　${whoOf(m)}` });
    const next = matches[i + 1]?.from ?? Infinity; // 次の試合の文字と重ならないように
    if (m.outcome) out.push({ from: m.to - a + 1.2, to: Math.min(m.to + AFTER, next - 1.8) - a, text: `${resultOf(m)}${mr}` });
  }
  return out;
}

// 動画のファイルの中に入れるチャプター(ffmpeg の形)
export function chapterFile(matches, length) {
  const starts = matches.map((m, i) => ({ at: i ? m.from : 0, name: `${i + 1}. ${whoOf(m)}` }));
  const text = (s) => s.replace(/[=;#\\\n]/g, (c) => `\\${c}`);
  return `;FFMETADATA1\n${starts.map((c, i) => `[CHAPTER]\nTIMEBASE=1/1000\nSTART=${Math.round(c.at * 1000)}\nEND=${Math.round((starts[i + 1]?.at ?? length) * 1000)}\ntitle=${text(c.name)}\n`).join('')}`;
}
