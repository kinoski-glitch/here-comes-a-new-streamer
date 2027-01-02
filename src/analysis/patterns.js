// 勝ちと負けの共通パターン。使う人の行動の回数と成功率を、勝ったときと負けたときでくらべる。計算だけ。
import { dayOf } from '../game/matches.js';
import { isHuman, isRanked } from '../game/scenes/timeline.js';

const MIN = 10; // 勝ち・負けのどちらかで、もとになる数がこれより少なければ、くらべない
const REAL = 0.02; // これより小さい減りは、読みのぶれのこともある
const SHUFFLES = 4000;

const hits = (attacks) => attacks.flatMap((a) => a.parts || [a]).filter((h) => h.before - h.after >= REAL);
const after = (list, t, sec) => list.find((h) => h.from >= t && h.from <= t + sec);

// t のあと、先に体力が減ったのはどちらか
function outcome(mine, foe, t, sec) {
  const a = after(mine, t, sec);
  const b = after(foe, t, sec);
  if (!a && !b) return null;
  return !a || (b && b.from <= a.from) ? 'foe' : 'mine';
}

// 1ラウンドの数。読めなかったものは null。割合にするものは [うまくいった数, 全部の数]
export function countRound(r) {
  const mine = hits(r.mine);
  const foe = hits(r.foe);
  const signs = (who, kind) => (r.signs ? r.signs.filter((s) => s.who === who && s.kind === kind) : null);
  const versus = (kind) => (r.signs ? [signs('mine', kind).length, signs('mine', kind).length + signs('foe', kind).length] : null);
  const acts = (kind) => (r.actions && r.inputs ? r.actions.filter((a) => a.kind === kind) : null);
  const rate = (list, ok) => (list ? [list.filter((x) => ok(x) === true).length, list.filter((x) => ok(x) !== null).length] : null);
  const count = (list) => (list ? list.length : null);
  const [impacts, foes] = [acts('impact'), r.foeSeen ? acts('foeimpact') : null];
  const first = outcome(mine, foe, 0, Infinity);
  const down = versus('down'); // HARD KNOCKDOWN は、された側に出る
  return {
    rush: count(acts('rush')), cancel: count(acts('cancel')), impact: count(impacts), parry: count(acts('parry')), dreversal: count(acts('dreversal')), od: count(acts('od')),
    gauge: r.actions && r.inputs ? r.actions.reduce((sum, a) => sum + a.cost, 0) : null,
    burnout: count(r.burnout?.mine), jump: count(acts('jump')),
    antiair: rate(acts('antiair'), (a) => a.ok),
    escape: r.actions ? rate(r.actions.filter((a) => a.kind === 'throw'), (a) => a.ok) : null,
    special: rate(acts('special'), (a) => a.ok), abare: rate(acts('abare'), (a) => a.ok),
    foeimpact: count(foes), answer: rate(foes, (a) => a.ok), impactback: rate(foes, (a) => a.how === 'back'),
    impacthit: rate(impacts, (a) => a.ok), impactlost: foes && rate(impacts, (a) => a.how === 'back' && !a.ok),
    punish: versus('punish'), counter: versus('counter'), down: down && [down[1] - down[0], down[1]],
    first: first ? [first === 'foe' ? 1 : 0, 1] : [0, 0],
  };
}

// 1試合の合計。1つでも読めないラウンドがあれば null
export function countMatch(rounds) {
  const all = rounds.map(countRound);
  const add = (a, b) => (a === null || b === null ? null : Array.isArray(a) ? a.map((x, i) => x + b[i]) : a + b);
  return Object.fromEntries(Object.keys(all[0] || {}).map((k) => [k, all.map((c) => c[k]).reduce(add)]));
}

// くらべる項目。rate は割合(ほかは1ラウンドの回数)。more は、図には入れず、表と気づきだけに出すもの
const ITEMS = [
  { key: 'rush', name: 'ラッシュ', text: '生のドライブラッシュ' },
  { key: 'cancel', name: 'キャンセルラッシュ', text: '技からつなげたドライブラッシュ(3本)' },
  { key: 'impact', name: 'インパクト', text: 'ドライブインパクトを出した' },
  { key: 'parry', name: 'パリィ', text: 'ドライブパリィ。ゲージが半本ほど減ったものだけなので、少なめに出る' },
  { key: 'dreversal', name: 'Dリバーサル', text: 'ドライブリバーサル' },
  { key: 'od', name: 'OD技', text: 'オーバードライブ技(2本)' },
  { key: 'gauge', name: 'ゲージ使用', text: '上の6つに使ったドライブゲージの本数', unit: '本' },
  { key: 'burnout', name: 'バーンアウト', text: '自分がバーンアウトした' },
  { key: 'jump', name: 'ジャンプ', text: '自分から跳んだ' },
  { key: 'antiair', name: '対空', text: '相手のジャンプに、先に攻撃を当てた割合(残りは、先に当てられた。どちらも当たらなかったものは数えない)', rate: true },
  { key: 'escape', name: '投げ抜け', text: '投げを抜けた割合(残りは、投げられた。投げられたかは体力の減り方からの見こみ)', rate: true },
  { key: 'special', name: '無敵技暴れ', text: '起き上がりやガード直後に、昇竜・OD 技・超必殺技などを最速で出して(REVERSAL の字が出たもの)、先に相手の体力が減った割合。ドライブリバーサル・インパクト・パリィ・1回転のコマンド投げは入れない', rate: true },
  { key: 'abare', name: '小技暴れ', text: '攻撃を受けたあとやガード直後に弱攻撃を押して、当たった割合(残りは、COUNTER でつぶされた)。空振りとガードされたもの、つかまれている間の連打は数えない', rate: true },
  { key: 'answer', name: 'インパクト対応', text: '相手のドライブインパクトを、受けずにすんだ割合(返した・反撃した・ガードした・かわした)。残りは、受けたか、ガードしたが壁に当たって追撃された', rate: true },
  { key: 'foeimpact', name: '相手のインパクト', text: '相手がドライブインパクトを出した', more: true },
  { key: 'impactback', name: 'インパクト返し', text: '相手のドライブインパクトを、自分のインパクトで返して当てた割合', rate: true, more: true },
  { key: 'impacthit', name: 'インパクト命中', text: '自分のドライブインパクトが当たった割合', rate: true, more: true },
  { key: 'impactlost', name: 'インパクト返され', text: '自分のドライブインパクトを、相手のインパクトで返された割合', rate: true, more: true },
  { key: 'punish', name: 'パニッシュカウンター', text: '両方が出した PUNISH COUNTER のうち、自分が出した割合', rate: true, more: true },
  { key: 'counter', name: 'カウンター', text: '両方が出した COUNTER のうち、自分が出した割合', rate: true, more: true },
  { key: 'down', name: 'ダウン', text: '大きなダウンのうち、自分が取った割合(HARD KNOCKDOWN)', rate: true, more: true },
  { key: 'first', name: '先手', text: '先に攻撃を当てたラウンド', rate: true, more: true },
];

// 2つの割合の差が、偶然でも出る見こみ(フィッシャーの正確確率検定・両側)
export function chance(a, n, b, m) {
  const logs = [0];
  for (let i = 1; i <= n + m; i++) logs.push(logs[i - 1] + Math.log(i));
  const choose = (x, y) => logs[x] - logs[y] - logs[x - y];
  const p = (x) => Math.exp(choose(n, x) + choose(m, a + b - x) - choose(n + m, a + b));
  const here = p(a) * (1 + 1e-9);
  let sum = 0;
  for (let x = Math.max(0, a + b - m); x <= Math.min(n, a + b); x++) if (p(x) <= here) sum += p(x);
  return Math.min(1, sum);
}

// 2つのグループの1ラウンドの回数の差が、偶然でも出る見こみ(並べかえ検定)。試合ごとに [合計, ラウンドの数]。
// 同じ数からは、いつも同じ答えになるように、決まった順で混ぜる
export function shuffled(a, b) {
  const all = [...a, ...b];
  const total = all.reduce((s, [x, n]) => [s[0] + x, s[1] + n], [0, 0]);
  const gap = (list) => {
    let [x, n] = [0, 0];
    for (let i = 0; i < a.length; i++) {
      x += list[i][0];
      n += list[i][1];
    }
    return Math.abs(x / n - (total[0] - x) / (total[1] - n));
  };
  const here = gap(all) - 1e-9;
  let seed = 1;
  let far = 0;
  for (let k = 0; k < SHUFFLES; k++) {
    for (let i = all.length - 1; i > 0; i--) {
      seed = (seed * 48271) % 2147483647;
      const j = seed % (i + 1);
      [all[i], all[j]] = [all[j], all[i]];
    }
    if (gap(all) >= here) far++;
  }
  return (far + 1) / (SHUFFLES + 1);
}

// 1つの試合の [合計, もとになる数]。読めなかったラウンドは除く
const tally = (key, rate) => ({ counts }) => counts.map((c) => c[key]).filter((v) => v !== null).reduce(([x, n], v) => (rate ? [x + v[0], n + v[1]] : [x + v, n + 1]), [0, 0]);
const group = (units, { key, rate }) => units.map(tally(key, rate)).filter(([, n]) => n);
const sum = (list) => ({ hit: Math.round(list.reduce((s, [x]) => s + x, 0) * 10) / 10, n: list.reduce((s, [, n]) => s + n, 0) });

// 2つのグループの差が、はっきりしているか
function levelOf(a, b, rate) {
  const [x, y] = [sum(a), sum(b)];
  const few = rate ? Math.min(x.n, y.n) < MIN : Math.min(a.length, b.length) < MIN || x.hit + y.hit < MIN;
  const p = few ? 1 : rate ? chance(x.hit, x.n, y.hit, y.n) : shuffled(a, b);
  return few ? 'few' : p < 0.01 ? 'clear' : p < 0.1 ? 'maybe' : 'none';
}

// units: 試合(かラウンド)ごとの { won: true・false・null(不明), counts: [ラウンドの数] }
// 返す1行の all・won・lost は { hit, n }(割合なら うまくいった数/全部、回数なら 合計/ラウンドの数)。
// level は clear(はっきりした差)・maybe(差があるかも)・none(差は見えない)・few(数が足りない)
export function findPatterns(units) {
  return ITEMS.map(({ key, rate = false, more = false, unit = '回', name, text }) => {
    const [all, won, lost] = [units, units.filter((u) => u.won === true), units.filter((u) => u.won === false)].map((list) => group(list, { key, rate }));
    return { key, name, text, rate, more, unit, all: sum(all), won: sum(won), lost: sum(lost), level: levelOf(won, lost, rate) };
  }).filter((r) => r.all.hit || (r.rate && r.all.n));
}

// 試合の種類の選び方。human は、ランクマッチもそれ以外も入れた、人との対戦ぜんぶ
export const KINDS = {
  ranked: isRanked,
  human: isHuman,
  other: (m) => isHuman(m) && !isRanked(m),
  casual: (m) => m.kind === 'casual',
  battlehub: (m) => m.kind === 'battlehub',
  room: (m) => m.kind === 'room',
  practice: (m) => !isHuman(m),
  all: () => true,
};

// ---- 移り変わり ----
export const STEPS = ['20', 'day', 'week']; // 20試合ごと・日ごと・週ごと

// days 日前(今日を1日目と数える)の日付
export function dayBefore(day, days) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}
const mondayOf = (day) => dayBefore(day, (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7);

// 試合を古い順に区切って、項目ごとの数を出す。units: 試合ごとの { time, counts }。
// points は区切りごとの { from, to(日), first, last(何試合目か) }。rows の old・now は、前半と後半の試合
export function findTrend(units, step = STEPS[0]) {
  const list = units.map((u) => ({ ...u, day: dayOf(u.time) })).sort((a, b) => a.time - b.time);
  const keyOf = { 20: (u, i) => Math.floor(i / 20), day: (u) => u.day, week: (u) => mondayOf(u.day) }[step];
  const parts = [...Map.groupBy(list.map((u, i) => ({ ...u, no: i + 1, part: keyOf(u, i) })), (u) => u.part).values()];
  const half = Math.floor(list.length / 2);
  const rows = ITEMS.map(({ key, name, text, rate = false, unit = '回' }) => {
    const [old, now] = [list.slice(0, half), list.slice(half)].map((l) => group(l, { key, rate }));
    const values = parts.map((p) => sum(group(p, { key, rate })));
    return { key, name, text, rate, unit, values: values.map((v) => ({ ...v, few: v.n < MIN })), old: sum(old), now: sum(now), level: levelOf(old, now, rate) };
  }).filter((r) => r.values.some((v) => v.hit || (r.rate && v.n)));
  return { step, half: [half, list.length - half], points: parts.map((p) => ({ from: step === 'week' ? p[0].part : p[0].day, to: p.at(-1).day, first: p[0].no, last: p.at(-1).no })), rows };
}
