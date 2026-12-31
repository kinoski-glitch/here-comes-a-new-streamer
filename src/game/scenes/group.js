// ラウンドを試合にまとめ、試合の記録と見くらべる。計算だけで、ファイルには触らない。
import { kindsOf } from '../mr/title.js';

const WINS = 2; // ランクマッチは2本先取
const LONG_GAP = 120; // ラウンドの間がこれより(秒)長ければ、別の試合
const MAX_CHANGE = 40; // 1試合でこれより大きくは MR が動かない
const SURE = 2; // これだけ読めた MR だけで、試合の区切りを決める

const other = (side) => (side === 'left' ? 'right' : 'left');
const sideOf = (round) => (round.me ? 'right' : 'left');

function add(into, votes) {
  for (const [k, n] of Object.entries(votes || {})) into[k] = (into[k] || 0) + n;
}
function top(votes) {
  const [best, second] = Object.entries(votes).sort((a, b) => b[1] - a[1]);
  if (!best || best[1] === second?.[1]) return { value: null, count: 0 };
  return { value: best[0], count: best[1] };
}
const seen = (votes) => Object.keys(votes || {}).length > 0;

// 同じ試合なら MR の組は変わらない。はっきり読めた側どうしでくらべる。くらべられなければ null
function sameMatch(a, b) {
  const pairs = ['me', 'opp'].map((who) => [top(a[who].mr), top(b[who].mr)]).filter(([x, y]) => x.count >= SURE && y.count >= SURE);
  return pairs.length ? pairs.every(([x, y]) => x.value === y.value) : null;
}

// x が、組 g の続きではなく、新しい試合の始まりか。later は、取ったラウンドの印が出ているか(読めなければ undefined)。
// titles は、「○○ MATCH」の画面が出た所
function starts(g, x, titles) {
  if (!g || g.machine !== x.machine || titles.some(({ t }) => t > g.rounds.at(-1).to && t < x.round.from)) return true;
  const over = Math.max(g.won, g.rounds.length - g.won) >= WINS;
  const same = sameMatch(g, x);
  if (same === false) return true;
  // MR の組が同じでも、ランクマッチ以外なら次の試合のことがある。印の読み落としで割らないよう、決着がついているときだけ
  if (same) return over && x.later === false;
  if (x.later === undefined) return over;
  const swapped = ['me', 'opp'].some((who) => x[who].name && top(g[who].names).value && x[who].name !== top(g[who].names).value);
  return !x.later || swapped || x.round.from - g.rounds.at(-1).to > LONG_GAP;
}

// marks[i]: i 番目のラウンドの画面から読んだ { left: { name, mr: { 値: 回数 } }, right, later }
// machine: 相手がコンピューターなら { side, kind }
// titles: 試合の種類の画面が出た所 [{ t, kind }](title.js の findTitles)
export function groupRounds(rounds, marks, titles = []) {
  const list = rounds.map((r, i) => {
    if (!r) return null;
    const m = marks[i];
    const machine = r.versus === false ? m.machine : null;
    if (r.versus === false && !machine) return null; // トレーニングや、ほかの人のリプレイ
    // 練習では、棒の中の字から自分の側を決められないので、相手の名前の反対側にする
    const me = machine ? (machine.side === 'left' ? 1 : 0) : r.me;
    const round = me === r.me ? r : { ...r, me, lost: !r.lost };
    const side = sideOf(round);
    return { round, me: m[side], opp: m[other(side)], later: m.later, machine: machine?.kind || null };
  });
  const groups = [];
  for (const x of list) {
    if (!x) continue; // 途中で終わったもの
    let g = groups.at(-1);
    if (starts(g, x, titles)) groups.push((g = { machine: x.machine, rounds: [], won: 0, me: { names: {}, mr: {} }, opp: { names: {}, mr: {} } }));
    g.rounds.push(x.round);
    if (!x.round.lost) g.won++;
    for (const who of ['me', 'opp']) {
      add(g[who].mr, x[who].mr);
      if (x[who].name) add(g[who].names, { [x[who].name]: 1 });
    }
  }
  const known = kindsOf(groups.map((g) => ({ from: g.rounds[0].from, to: g.rounds.at(-1).to })), titles);
  const matches = groups.map((g, i) => ({
    kind: g.machine || (known[i] !== 'ranked' && known[i]) || (seen(g.me.mr) || seen(g.opp.mr) ? 'ranked' : 'other'),
    rounds: g.rounds,
    from: g.rounds[0].from,
    to: g.rounds.at(-1).to,
    me: top(g.me.names).value,
    opp: top(g.opp.names).value,
    mrBefore: Number(top(g.me.mr).value) || null,
    oppMr: Number(top(g.opp.mr).value) || null,
    mr: null,
  }));
  for (const m of matches) if (m.kind === 'casual' || m.kind === 'battlehub') Object.assign(m, { mrBefore: null, oppMr: null });
  // 自分のキャラは続けて使うので、読めなかった試合は前後と同じとみなす
  matches.forEach((m, i) => (m.me ??= matches[i - 1]?.me ?? matches.find((x) => x.me)?.me ?? null));
  const ranked = matches.filter((m) => m.kind === 'ranked');
  // ランクマッチなら、勝っても負けても自分の MR が動く。次も同じなら、MR が出ていてもランクマッチではない
  const still = (a, b) => Boolean(a && b && a.me === b.me && a.mrBefore && a.mrBefore === b.mrBefore);
  const unmoved = ranked.filter((m, i) => {
    if (known[matches.indexOf(m)] === 'ranked') return false;
    const [before, last] = [ranked[i - 1], !ranked[i + 1]];
    return still(m, ranked[i + 1]) || (last && still(before, m) && before.oppMr === m.oppMr); // 最後の試合は、前と相手まで同じときだけ
  });
  for (const m of unmoved) Object.assign(m, { kind: 'other', mrBefore: null, oppMr: null });
  matches.forEach((m, i) => {
    const next = m.kind === 'ranked' && matches.find((x, k) => k > i && x.kind === 'ranked');
    if (next && next.me === m.me && m.mrBefore && next.mrBefore && Math.abs(next.mrBefore - m.mrBefore) <= MAX_CHANGE) m.mr = next.mrBefore;
    const lost = m.rounds.filter((r) => r.lost).length;
    const won = m.rounds.length - lost;
    // 勝敗: MR の動き(勝てば必ず増え、負ければ必ず減る)。わからなければ、先に2本取ったほう
    if (m.mr && m.mr !== m.mrBefore) m.outcome = m.mr > m.mrBefore ? 'win' : 'lose';
    else m.outcome = Math.max(lost, won) >= WINS && lost !== won ? (won > lost ? 'win' : 'lose') : null;
    // 最後のラウンドを取ったほうが、必ずその試合に勝っている
    const last = m.rounds.at(-1);
    if (m.outcome && last.ko && last.lost !== (m.outcome === 'lose')) m.rounds[m.rounds.length - 1] = { ...last, lost: !last.lost };
  });
  return matches;
}

// 録画の試合と、試合の記録を結びつける。記録の時刻は、その試合が終わってから次の試合が終わるまでに入る
export function linkLog(matches, log, startedAt) {
  const at = (sec) => startedAt + sec * 1000;
  const free = log.map((x) => ({ x, time: Date.parse(x.time), used: false }));
  return matches.map((m, i) => {
    const until = matches[i + 1] ? at(matches[i + 1].to) : at(m.to) + 10 * 60000;
    const hit = free.find((f) => !f.used && f.time >= at(m.to) - 5000 && f.time < until);
    if (hit) hit.used = true;
    return hit?.x || null;
  });
}

// 記録とちがう所。画面から読めたものだけをくらべ、使う人が手で直した試合には触らない
export function differences(match, entry) {
  if (!entry || entry.byHand || !['result', 'hud'].includes(entry.from)) return null;
  const patch = {};
  for (const k of ['outcome', 'me', 'opp', 'mrBefore', 'mr']) if (match[k] !== null && match[k] !== entry[k]) patch[k] = match[k];
  if (match.mr === null) delete patch.outcome; // MR の動きで確かめられない勝敗では、記録を直さない
  return Object.keys(patch).length ? patch : null;
}
