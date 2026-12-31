// 画面の端の文字・バーンアウトの読み取りと、勝ちと負けの共通パターン
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { burnouts, findText, groupSigns, readDrive, signName } from '../src/game/scenes/signs.js';
import { addDetails } from '../src/game/scenes/timeline.js';
import { chance, countMatch, countRound, dayBefore, findPatterns, findTrend, shuffled } from '../src/analysis/patterns.js';

test('文字: 少し読みまちがえても、どの知らせかわかる。関係ない文字は無視する', () => {
  for (const [text, want] of [['COUNTER', 'counter'], ['cOUNTER', 'counter'], ['PUNISHCOU', 'punish'], ['NISHCOUNTER', 'punish'], ['HCOUNTER', 'punish'], ['REVERSAL.', 'reversal'], ['fiARDKNOCKDOWN', 'down'], ['THROWESCAPE', 'escape'], ['STUN', 'stun'], ['CRUSH', null], ['', null], [undefined, null], ['ら破&物を', null]]) assert.equal(signName(text), want, String(text));
});

test('文字: 続いて出ているものは1つに。1コマだけのものは信じない。左右は混ぜない', () => {
  const run = (from, n, side, kind) => Array.from({ length: n }, (_, i) => ({ t: from + i / 10, side, kind }));
  assert.deepEqual(groupSigns([...run(10, 3, 0, 'counter'), ...run(10.3, 5, 0, 'punish'), ...run(10, 9, 1, 'reversal'), ...run(14, 1, 0, 'stun'), ...run(20, 4, 0, 'punish'), ...run(22, 4, 0, 'punish')]), [
    { t: 10, side: 0, kind: 'punish' }, { t: 10, side: 1, kind: 'reversal' }, { t: 20, side: 0, kind: 'punish' }, { t: 22, side: 0, kind: 'punish' },
  ]);
});

const W = 608;
const blank = () => Buffer.alloc(W * 246 * 3, 40);
const fill = (f, x, y, w, h, ...rgb) => {
  for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) rgb.forEach((v, c) => (f[(j * W + i) * 3 + c] = v));
};

test('文字の場所: 字の高さの白い点だけを拾い、明るい背景は拾わない', () => {
  const f = blank();
  for (const x of [48, 60, 72, 84]) fill(f, x, 100, 4, 18, 255, 255, 255);
  const [y, ...more] = findText(f, 0);
  assert.ok(Math.abs(y - 100) <= 2 && !more.length, String(y));
  assert.deepEqual(findText(f, 1), []);
  fill(f, 304, 0, 304, 190, 255, 255, 255);
  assert.deepEqual(findText(f, 1), []);
});

test('ゲージ: 色のついた列を数え、体力の棒も見えないときは「わからない」', () => {
  const f = blank();
  assert.equal(readDrive(f), null);
  fill(f, 100, 190, 135, 26, 210, 25, 90); // 左の体力(赤)
  fill(f, 100, 233, 154, 12, 60, 220, 20); // 左のゲージ
  fill(f, 355, 233, 200, 12, 200, 200, 200); // 右は灰色
  assert.deepEqual(readDrive(f), [154, 0]);
});

test('バーンアウト: 2秒以上、色がないとき。一瞬の光や、演出で隠れた間では切れない', () => {
  const rows = [];
  const add = (sec, drive) => {
    for (let i = 0; i < sec * 10; i++) rows.push({ t: rows.length / 10, drive });
  };
  add(5, [200, 200]);
  add(1, [0, 200]); // 短い
  add(2, [200, 200]);
  add(4, [0, 200]); // 8.0〜
  add(0.2, [60, 200]);
  add(3, null);
  add(4, [0, 200]);
  add(1, [40, 200]); // 前を何かが通った
  add(3, [0, 200]); // 〜23.1
  add(5, [200, 200]);
  assert.deepEqual([burnouts(rows, 0), burnouts(rows, 1)], [[[8, 23.1]], []]);
});

test('自分と相手: 右側で戦っていれば、右の文字とゲージが自分のもの', () => {
  const seen = { signs: [{ t: 1, side: 1, kind: 'reversal' }, { t: 2, side: 0, kind: 'stun' }], burnout: [[[3, 9]], []] };
  const r = addDetails({ side: 'right', mine: [], foe: [] }, seen, { commands: [{ t: 1.2345, text: 'x' }], changes: [], humps: [] });
  assert.deepEqual([r.signs.map((s) => s.who), r.burnout, r.inputs[0].t], [['mine', 'foe'], { mine: [], foe: [[3, 9]] }, 1.23]);
  assert.deepEqual(addDetails({ side: 'left' }, { ...seen, signs: null }, null), { side: 'left', signs: null, burnout: { mine: [[3, 9]], foe: [] }, foeSeen: false, inputs: null, actions: [] });
  assert.deepEqual(addDetails({ side: 'left' }, undefined, undefined), { side: 'left', signs: null, burnout: null, foeSeen: false, inputs: null, actions: null });
  assert.equal(addDetails({ side: 'left' }, { ...seen, signs: null, impacts: [] }, null).foeSeen, true, '1回も来なかったのと、読めないのは分ける');
});

const hit = (from, before, end) => ({ from, to: from + 1, before, after: end });
const round = (over = {}) => ({ lost: true, mine: [], foe: [], signs: [], burnout: { mine: [], foe: [] }, inputs: [], actions: [], ...over });

test('ラウンドの数え方: 行動の回数と、うまくいった割合。暴れは、無敵技と小技に分ける', () => {
  const did = (kind, t, ok = null, cost = 0) => ({ kind, t, ok, cost });
  const c = countRound(round({
    mine: [hit(12, 1, 0.8), hit(31, 0.8, 0.6)], foe: [hit(5, 1, 0.99), hit(21, 0.99, 0.7)],
    signs: [{ t: 12, who: 'foe', kind: 'punish' }, { t: 21, who: 'mine', kind: 'punish' }, { t: 22, who: 'foe', kind: 'down' }],
    burnout: { mine: [[30, 45]], foe: [] },
    actions: [did('special', 10, false), did('special', 20, true), did('special', 40), did('abare', 33, true), did('rush', 3, null, 1.2), did('cancel', 6, null, 3), did('dreversal', 30.2, null, 2), did('jump', 50, true), did('antiair', 20, true), did('antiair', 25, false), did('antiair', 28), did('throw', 8, false), did('throw', 9, true)],
  }));
  assert.deepEqual(c, {
    rush: 1, cancel: 1, impact: 0, parry: 0, dreversal: 1, od: 0, gauge: 6.2, burnout: 1, jump: 1,
    antiair: [1, 2], escape: [1, 2], special: [1, 2], abare: [1, 1],
    foeimpact: null, answer: null, impactback: null, impacthit: [0, 0], impactlost: null, punish: [1, 2], counter: [0, 0], down: [1, 1], first: [0, 1],
  });
  const screenOnly = countRound(round({ inputs: null, actions: [did('throw', 9, true)] }));
  assert.deepEqual([screenOnly.rush, screenOnly.gauge, screenOnly.abare, screenOnly.escape, screenOnly.burnout], [null, null, null, [1, 1], 0], '入力表示のない録画は、画面から読めるものだけ');
  const none = countRound(round({ signs: null, burnout: null, inputs: null, actions: undefined }));
  assert.deepEqual([none.burnout, none.escape, none.punish, none.jump, none.first], [null, null, null, null, [0, 0]]);
  const di = [did('impact', 5, true, 1), { ...did('impact', 9, false, 1), how: 'back' }, ...['back', 'beat', 'safe', 'wall', 'hit'].map((how, i) => ({ ...did('foeimpact', 20 + i, i < 3), how }))];
  const pick = ({ impact, foeimpact, answer, impactback, impacthit, impactlost }) => [impact, foeimpact, answer, impactback, impacthit, impactlost];
  assert.deepEqual(pick(countRound(round({ foeSeen: true, actions: di }))), [2, 5, [3, 5], [1, 5], [1, 2], [1, 2]]);
  assert.deepEqual(pick(countRound(round({ foeSeen: false, actions: di.slice(0, 1) }))), [1, null, null, null, [1, 1], null], '塗りの色を知らないキャラは、0回とせず、読めないとする');
  const two = countMatch([round({ burnout: { mine: [[1, 9]], foe: [] } }), round({ actions: [did('antiair', 1, true)] })]);
  assert.deepEqual([two.burnout, two.antiair, countMatch([round(), round({ signs: null })]).punish], [1, [1, 1], null]);
});

test('くらべ方: 差の大きさと数の多さで分け、少ないうちはくらべない', () => {
  assert.ok(Math.abs(chance(1, 10, 9, 10) - 0.001093) < 1e-5);
  assert.equal(chance(5, 10, 5, 10), 1);
  const same = Array.from({ length: 12 }, (_, i) => [i % 3, 2]);
  assert.ok(shuffled(same, same) > 0.9);
  assert.ok(shuffled(same, same.map(([x, n]) => [x + 3, n])) < 0.01);
  assert.equal(shuffled(same, [...same].reverse()), shuffled(same, [...same].reverse()), 'いつも同じ答え');

  const blankCounts = countRound(round());
  const list = (n, won, over) => Array.from({ length: n }, (_, i) => ({ won, counts: [{ ...blankCounts, ...over(i) }] }));
  const row = (key, ...units) => findPatterns(units.flat()).find((r) => r.key === key);
  const burn = (n) => (i) => ({ burnout: i < n ? 1 : 0 });
  assert.deepEqual(row('burnout', list(30, false, burn(24)), list(30, true, burn(6)), list(1, null, burn(1))), {
    key: 'burnout', name: 'バーンアウト', text: '自分がバーンアウトした', rate: false, more: false, unit: '回', all: { hit: 31, n: 61 }, won: { hit: 6, n: 30 }, lost: { hit: 24, n: 30 }, level: 'clear',
  });
  assert.equal(row('burnout', list(30, false, burn(15)), list(30, true, burn(14))).level, 'none');
  assert.equal(row('burnout', list(30, false, burn(30)), list(9, true, burn(0))).level, 'few');
  assert.equal(row('burnout', list(30, false, burn(4)), list(30, true, burn(0))).level, 'few', '起きた数が少ない');
  const air = (won, n) => list(n, true, (i) => ({ antiair: [i < won ? 1 : 0, 1] }));
  const lostAir = list(20, false, (i) => ({ antiair: [i < 2 ? 1 : 0, 1] }));
  assert.deepEqual([row('antiair', air(16, 20), lostAir).level, row('antiair', air(5, 6), lostAir).level], ['clear', 'few']);
  const rows = findPatterns([...list(3, true, () => ({ punish: [3, 4] })), ...list(2, false, () => ({ punish: null, burnout: null }))]);
  assert.deepEqual(rows.map((r) => [r.key, r.won, r.lost]), [['punish', { hit: 9, n: 12 }, { hit: 0, n: 0 }]], '一度も起きていない項目は出さず、読めなかったラウンドは数えない');
});

test('移り変わり: 試合を古い順に区切り、前半と後半でくらべる。1日は朝5時から', () => {
  const blankCounts = countRound(round());
  // 12月26日(土)の夜から1時間ごとに15試合と、28日(月)の昼に30試合。順番はばらばらに渡す
  const at = (d, h, m = 0) => new Date(2026, 11, d, h, m).getTime();
  const air = (time, won) => ({ time, counts: [{ ...blankCounts, antiair: [won ? 1 : 0, 1] }] });
  const units = [...Array.from({ length: 30 }, (_, i) => air(at(28, 12, i), i >= 5)), ...Array.from({ length: 15 }, (_, i) => air(at(26, 20 + i), false))];
  const see = (step) => {
    const r = findTrend(units, step);
    return [r.points.map((p) => [p.from, p.to, p.first, p.last]), r.rows.find((x) => x.key === 'antiair').values.map((v) => [v.hit, v.n, v.few])];
  };
  assert.deepEqual(see(), [[['2026-12-26', '2026-12-28', 1, 20], ['2026-12-28', '2026-12-28', 21, 40], ['2026-12-28', '2026-12-28', 41, 45]], [[0, 20, false], [20, 20, false], [5, 5, true]]]);
  assert.deepEqual(see('day'), [[['2026-12-26', '2026-12-26', 1, 9], ['2026-12-27', '2026-12-27', 10, 15], ['2026-12-28', '2026-12-28', 16, 45]], [[0, 9, true], [0, 6, true], [25, 30, false]]], '朝4時台までは前の日');
  assert.deepEqual(see('week'), [[['2026-12-21', '2026-12-27', 1, 15], ['2026-12-28', '2026-12-28', 16, 45]], [[0, 15, false], [25, 30, false]]], '週は月曜から');
  const row = findTrend(units).rows.find((x) => x.key === 'antiair');
  assert.deepEqual([row.old, row.now, row.level], [{ hit: 2, n: 22 }, { hit: 23, n: 23 }, 'clear']);
  assert.deepEqual(findTrend(units).half, [22, 23]);
  assert.deepEqual(findTrend([]), { step: '20', half: [0, 0], points: [], rows: [] });
  assert.equal(dayBefore('2027-01-03', 6), '2026-12-28');
});
