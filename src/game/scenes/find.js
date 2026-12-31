// 1秒に10回読んだ体力から、ラウンドと試合を組み立て、負けた場面を選ぶ。計算だけで、ファイルには触らない。
import { FPS } from './health.js';

const FULL = 0.96;
const EMPTY = 0.02;
const TIME_UP_SEC = 80; // KO がなく、これより短いものは、途中で終わった試合や練習とみなす
const PRE = 3.5; // 減り始めの何秒前から見せるか
const POST = 0.4;
const MAX = 12;
const SAME_ATTACK = 3.2; // これより間があけば、別の攻め
const SAME_HITS = 1.3; // 1つの攻めの中で、これより間があけば、別の攻撃

const near = (n) => Math.round(n * 10) / 10;
const median = (list) => list.toSorted((a, b) => a - b)[list.length >> 1];

// ---- 体力の読みまちがいを直す ----
// 前後と合わせて、いちばん無理のない動きを選ぶ(動的計画法)。0〜100% の 101 段で、
//  ・読んだ値から離れるほど罰。ただし一瞬の大きな外れ(演出)は CAP までしか罰しない
//  ・増える(回復)には UP の罰。およそ2秒続かなければ、回復とはみなさない
//  ・1% 動くごとに STEP の小さな罰。意味のない上下をさせない
const LEVELS = 101;
const CAP = 0.06;
const UP = 1.3;
const STEP = 0.003;

export function smoothHealth(values) {
  let cost = new Float64Array(LEVELS);
  const back = [];
  for (const v of values) {
    const next = new Float64Array(LEVELS);
    const from = new Uint8Array(LEVELS);
    let c = Infinity;
    let k = 0;
    for (let q = LEVELS - 1; q >= 0; q--) { // 同じか、減る
      c += STEP;
      if (cost[q] <= c) [c, k] = [cost[q], q];
      next[q] = c;
      from[q] = k;
    }
    c = Infinity;
    for (let q = 0; q < LEVELS; q++) { // 増える
      c += STEP;
      if (c + UP < next[q] - 1e-9) {
        next[q] = c + UP;
        from[q] = k;
      }
      if (cost[q] <= c) [c, k] = [cost[q], q];
    }
    if (v !== null) for (let q = 0; q < LEVELS; q++) next[q] += Math.min(CAP, Math.abs(v - q / 100));
    back.push(from);
    cost = next;
  }
  let q = cost.indexOf(Math.min(...cost));
  const out = new Array(values.length);
  for (let i = values.length - 1; i >= 0; i--) {
    out[i] = q / 100;
    q = back[i][q];
  }
  return out;
}

// 両方の棒をならす。片方の棒が急に変な値になった時は画面が演出で隠れているので、もう片方も信じない
function smoothBoth(rows) {
  const read = [0, 1].map((side) => rows.map((r) => (Math.max(...r.hp) < EMPTY ? null : r.hp[side])));
  const first = read.map(smoothHealth);
  return read.map((v, side) => {
    const other = 1 - side;
    return smoothHealth(v.map((x, i) => (x === null || Math.abs(read[other][i] - first[other][i]) > 0.12 ? null : x)));
  });
}

// ---- ラウンド ----
// KO のあとの約3秒の、両方の体力。演出で一瞬おかしな値になっても、真ん中の値ならだまされない
const AFTER = 3 * FPS;
const settled = (rows, i) => [0, 1].map((side) => median(rows.slice(i, i + AFTER).map((r) => r.hp[side])));

// 倒れた側。対戦の画面が出ているコマだけを見る。超必殺技の演出で棒が隠れているあいだ(両方とも空に見える)は飛ばす。
// どちらもほとんど残っていないときは、わずかな残りを平均でくらべる(1〜3% の体力は、読めたり読めなかったりする)。
// 一瞬だけの大きな値は演出なので、続いた所しか信じない
function findLoser(rows, i) {
  // CPU 戦は棒の中に字がないので、残り時間の数字が見えているかで決める
  const text = (r) => r.you.some((v) => v > 0.05 && v < 0.4);
  const fighting = rows.slice(0, i).filter(text).length >= i * MY_NAME ? text : (r) => Boolean(r.clock) && ones32(r.clock) > CLEAR;
  const shown = rows.slice(i, i + 2 * AFTER).filter(fighting);
  let clear = [];
  let run = [];
  for (const r of shown) {
    run = Math.max(...r.hp) > 0.1 ? [...run, r] : [];
    if (run.length > clear.length) clear = run;
  }
  const mean = (list, side) => list.reduce((sum, r) => sum + Math.min(r.hp[side], 0.05), 0) / list.length;
  let last = settled(rows, i);
  if (clear.length >= FPS / 2) last = [0, 1].map((side) => median(clear.map((r) => r.hp[side])));
  else if (shown.length) last = [0, 1].map((side) => mean(shown, side));
  return last[0] <= last[1] ? 0 : 1;
}

// 画面の「K.O.」が出た時。文字は決まった場所に約0.8秒止まるので、埋まりぐあいがほぼ同じ値で続く。
// 灰色の背景や「FIGHT」でも銀色は増えるので、値の幅と、片方の体力がないことで見分ける。
// 無傷で勝つと「PERFECT K.O.」になり、文字の位置がずれて値が小さくなる。このときは、もう片方が満タンのはず
const KO_LOOKS = [{ from: 0.79, to: 0.88 }, { from: 0.59, to: 0.66, winner: 0.9 }];
function findKo(rows) {
  const found = KO_LOOKS.map(({ from, to, winner = 0 }) => {
    for (let i = 0; i < rows.length; i++) {
      let j = i;
      while (j < rows.length && rows[j].ko >= from && rows[j].ko <= to) j++;
      if (j - i >= 5) {
        const last = settled(rows, i);
        if (Math.min(...last) <= 0.04 && Math.max(...last) >= winner) return i;
      }
      i = Math.max(i, j - 1);
    }
    return -1;
  }).filter((i) => i >= 0);
  return found.length ? Math.min(...found) : -1;
}

// 文字が読めなかったとき(アラートが重なったなど)の代わり: 片方の棒だけが空のまま1秒続いた、最後の所
function findEmpty(rows) {
  let found = -1;
  for (let i = 0, run = 0; i < rows.length; i++) {
    const [a, b] = rows[i].hp;
    run = Math.min(a, b) <= EMPTY && Math.max(a, b) > EMPTY ? run + 1 : 0;
    if (run === FPS) found = i - FPS + 1;
  }
  return found;
}

// 対戦の画面が長く消えたあと(ロードなど)に、両方の体力が多い状態で始まった所も、ラウンドの始まり。
// 背景の色しだいで、満タンの棒が 8 割ほどに見えることがあるため
const GAP_SEC = 8;
function afterGaps(rows, smooth) {
  const out = [];
  let seenAt = -Infinity;
  rows.forEach((r, i) => {
    if (!r.you.some((v) => v > 0.05 && v < 0.4) || Math.max(...r.hp) < 0.5) return;
    const gap = r.t - seenAt;
    seenAt = r.t;
    if (gap < GAP_SEC || !Number.isFinite(gap)) return;
    const next = smooth.slice(i, i + FPS);
    if (next.filter((hp) => Math.min(...hp) > 0.7).length >= 8) out.push({ begin: i, end: Math.min(rows.length - 1, i + FPS), count: FPS });
  });
  return out;
}

export function findRounds(rows) {
  const smooth = rows.map((r, i) => [0, 1].map((s) => median(rows.slice(Math.max(0, i - 2), i + 3).map((x) => x.hp[s]))));
  // 両方の体力が満タンにそろっている所が、ラウンドの始まり
  const starts = [];
  smooth.forEach((hp, i) => {
    if (Math.min(...hp) <= FULL) return;
    const last = starts.at(-1);
    if (last && rows[i].t - rows[last.end].t < 6) {
      last.end = i;
      last.count++;
    } else starts.push({ begin: i, end: i, count: 1 });
  });
  const real = [...starts.filter((s) => s.count >= 8), ...afterGaps(rows, smooth)].sort((a, b) => a.begin - b.begin).filter((s, i, all) => !i || rows[s.begin].t - rows[all[i - 1].end].t >= 6);

  return real.map((s, k) => {
    // 満タンの所を1秒ほど残しておく(開幕すぐの大きな攻めで、減った量を正しく測るため)
    const part = rows.slice(Math.max(s.begin, s.end - FPS), real[k + 1]?.begin ?? rows.length);
    let stop = findKo(part);
    if (stop < 0) stop = findEmpty(part);
    const ko = stop >= 0;
    if (!ko) stop = part.findLastIndex((r) => r.hp[0] > EMPTY && r.hp[1] > EMPTY) + 1;
    const seg = part.slice(0, stop);
    if (seg.length < 4 * FPS || (!ko && seg.length < TIME_UP_SEC * FPS)) return null;

    const you = [0, 1].map((side) => part.filter((r) => r.you[side] > 0.05 && r.you[side] < 0.4).length);
    const me = you[0] > you[1] ? 0 : 1;
    // KO のあとも少し入れてならす(空になった時を、正しく決めるため)
    const longer = ko ? part.slice(0, stop + AFTER) : seg;
    const hp = smoothBoth(longer).map((h) => h.slice(0, stop));
    const last = hp.map((h) => h.at(-1));
    const loser = ko ? findLoser(part, stop) : last[0] <= last[1] ? 0 : 1;
    const t = seg.map((r) => r.t);
    const clock = seg.map((r) => r.clock);
    if (ko) {
      t.push(part[stop].t);
      clock.push(part[stop].clock);
      hp[loser].push(0);
      hp[1 - loser].push(hp[1 - loser].at(-1));
    }
    // 体力がそろってから決着まで。トレーニングは体力が満タンにもどり続けるので、満タンの間も入れて見る
    const shown = rows.slice(s.begin, Math.max(s.begin, s.end - FPS) + stop);
    const timed = ticking(moving(shown).map((r) => r.clock));
    return { from: rows[s.begin].t, to: t.at(-1), me, lost: loser === me, ko, t, hp, clock, timed, versus: timed && onlyMine(shown, me) };
  });
}

// ---- 対戦か、トレーニングか ----
// timed: 残り時間が動いている。versus: そのうえ、人との対戦の画面。timed だけのものは、練習(CPU 戦・まねもん)のことがある(group.js)
// 対戦では、体力の棒の中の字は自分の側の「YOU」だけ。トレーニングは両側に PLAYER1・PLAYER2 と出て、残り時間は ∞ のまま動かない。
// CPU 戦は、名前が棒の上の帯に出るので、棒の中にはどちらの側にも字がない。
const MY_NAME = 0.5; // 対戦では、自分の側の字は 0.90 より長く見えている(手もとの2本の 178 ラウンド)
const BOTH_NAMES = 0.15; // 相手の側にも、この割合より長く字が出ていれば、対戦ではない
const TICKING = 0.6; // 対戦は 0.70 より上、トレーニングは 0.54 まで(手もとの2本)。 1.5秒はなれた2つのコマで、残り時間の形がちがう割合。演出で止まるあいだがあるので 1 にはならない
function onlyMine(shown, me) {
  const named = (side) => shown.filter((r) => r.you[side] > 0.05 && r.you[side] < 0.4).length / shown.length;
  return named(me) >= MY_NAME && named(1 - me) < BOTH_NAMES;
}
// PC が重くて画面が止まっていたコマ(前とまったく同じもの)を除く。残り時間まで止まって見え、トレーニングとまちがえるため
function moving(shown) {
  const same = (a, b) => a.ko === b.ko && ['hp', 'you', 'clock'].every((k) => a[k] && b[k] && a[k].every((v, i) => v === b[k][i]));
  const list = shown.filter((r, i) => !i || !same(r, shown[i - 1]));
  return list.length >= 3 * FPS ? list : shown; // ほとんど止まっていて決められないときは、除かない
}
function ticking(clock) {
  const gap = 1.5 * FPS;
  let moved = 0;
  let all = 0;
  for (let i = 0; i + gap < clock.length; i++) {
    if (!clock[i] || !clock[i + gap]) continue;
    const { both, any } = overlap(clock[i], clock[i + gap]);
    if (any <= CLEAR) continue; // 数字が見えていない
    all++;
    if (both / any < ALIKE) moved++;
  }
  return !all || moved / all >= TICKING;
}

// 先に2ラウンド取ったら1試合。途中で終わったものやトレーニングが混じったら、そこで数え直す
export function findMatches(rows) {
  const matches = [];
  let rounds = [];
  for (const r of findRounds(rows)) {
    if (!r?.versus) {
      rounds = [];
      continue;
    }
    rounds.push(r);
    const lost = rounds.filter((x) => x.lost).length;
    if (lost === 2 || rounds.length - lost === 2) {
      matches.push({ outcome: lost === 2 ? 'lose' : 'win', from: rounds[0].from, to: r.to, rounds });
      rounds = [];
    }
  }
  return matches;
}

// ---- 場面 ----
const ones = (n) => {
  let c = 0;
  for (let v = n >>> 0; v; v &= v - 1) c++;
  return c;
};
const ones32 = (shape) => shape.reduce((n, v) => n + ones(v), 0);
// 残り時間の数字の、2つの形の重なり
const CLEAR = 15; // 明るい点がこれより少なければ、数字は見えていない
const ALIKE = 0.88;
function overlap(a, b) {
  let both = 0;
  let any = 0;
  for (let y = 0; y < a.length; y++) {
    both += ones(a[y] & b[y]);
    any += ones(a[y] | b[y]);
  }
  return { both, any };
}
function sameClock(a, b) {
  if (!a || !b) return false;
  const { both, any } = overlap(a, b);
  return any > CLEAR && both / any >= ALIKE;
}

// i から j までのあいだに、残り時間が止まっていたか(超必殺技などの演出)。
// 数字は1秒で変わるので、1.1秒より離れた2つのコマで同じ形なら、止まっていた
function stopped({ t, clock }, i, j) {
  if (!clock) return false;
  for (let a = i; t[a] <= t[i] + 0.3; a++) {
    for (let b = j; t[b] >= t[j] - 0.3; b--) if (t[b] - t[a] > 1.1 && sameClock(clock[a], clock[b])) return true;
  }
  return false;
}

// 続けて減っているあいだを、1つの攻めにまとめる
export function attacks(round, side = round.me) {
  const hp = round.hp[side].map((v) => (v <= EMPTY ? 0 : v)); // ほんの少しの残りは、棒では見分けられない
  const out = [];
  let lastHit = 0;
  for (let i = 1; i < hp.length; i++) {
    const drop = hp[i - 1] - hp[i];
    if (drop <= 0.004) continue;
    let a = out.at(-1);
    if (!a || round.t[i] - a.to > SAME_ATTACK) out.push((a = { from: round.t[i], before: hp[i - 1], lost: 0, parts: [] }));
    let p = a.parts.at(-1);
    if (!p || (round.t[i] - p.to > SAME_HITS && !stopped(round, lastHit, i))) a.parts.push((p = { from: round.t[i], before: hp[i - 1] }));
    Object.assign(p, { to: round.t[i], after: hp[i] });
    lastHit = i;
    a.to = round.t[i];
    a.after = hp[i];
    a.lost += drop;
  }
  return out;
}

// match は、試合の一覧(timeline.js)の1試合。rounds の mine は、自分の体力が減った所
export function pickScenes(match) {
  if (match.outcome !== 'lose') return [];
  const scenes = [];
  match.rounds.forEach((round, i) => {
    if (!round.lost) return;
    const list = round.mine;
    if (!list.length) return;
    const last = list.at(-1);
    const biggest = list.reduce((a, b) => (b.lost > a.lost ? b : a));
    for (const a of new Set([biggest, last])) {
      const from = Math.max(a.from - PRE, round.from, 0);
      const end = (a === last && round.ko ? round.to : a.to) + POST;
      scenes.push({
        round: i + 1,
        side: round.side,
        from: near(from),
        to: near(Math.min(end, from + MAX)),
        hitAt: near(a.from - from), // 場面の中の何秒で減り始めるか
        before: Math.round(a.before * 100),
        after: Math.round(a.after * 100),
        lost: Math.round(a.lost * 100),
        biggest: a === biggest,
        ko: a === last && round.ko,
        cut: end > from + MAX,
      });
    }
  });
  return scenes.sort((a, b) => a.from - b.from);
}

// 場面を選んだラウンドの、始まりから決着の少しあとまで
const AFTER_ROUND = 1.5;
export function pickRounds(match) {
  const shown = new Set(pickScenes(match).map((s) => s.round));
  return match.rounds.map((r, i) => ({ round: i + 1, from: near(r.from), to: near(r.to + AFTER_ROUND) })).filter((r) => shown.has(r.round));
}
