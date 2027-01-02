// ランクマッチ以外の対人戦を、試合中の画面から数える
import test from 'node:test';
import assert from 'node:assert/strict';
import { FRAME_BYTES, offset } from '../src/game/mr/image.js';
import { RoundCounter, hasLine, readFight } from '../src/game/mr/rounds.js';
import { isMark } from '../src/game/mr/hud.js';
import { hasPoints, readWinner } from '../src/game/mr/score.js';
import { overlayRows, scoreRows } from '../public/shared/kinds.js';
import { AREA, KindMemory, SMALL, findTitles, kindsOf, readTitle, titleReader } from '../src/game/mr/title.js';

const MARK = [0.15, 0.9, 120, 40, 80]; // 取ったラウンドの印(紫の V)
const NO_MARK = [0, 0, 40, 40, 40];
assert.ok(isMark([MARK]) && !isMark([NO_MARK]));
// 画質を落とした録画の「OD」の印は、白い字が細くなる。同じ白さでも、背景の色なら印ではない
assert.ok(isMark([[0.05, 0.82, 86, 153, 102]]) && !isMark([[0.05, 0.82, 174, 110, 85]]) && !isMark([[0, 0.82, 86, 153, 102]]));

// 1秒に4枚の画面を流す
function setup() {
  const got = [];
  const kinds = [];
  const c = new RoundCounter({ onMatch: (e) => (got.push(e.outcome), kinds.push(e.kind)) });
  let t = 0;
  const x = {
    c,
    got,
    kinds,
    title(kind, n = 10) {
      for (let i = 0; i < n; i++, t += 250) c.seeTitle(kind, t);
    },
    see(row, n = 1) {
      for (let i = 0; i < n; i++, t += 250) c.see(row, t);
    },
    off: (n = 8) => x.see(null, n), // 画面が消えている
    // winner が取ったラウンド。marks は、始まりの時に印のある側
    round(winner, { marks = [], side = 0, line = true, mr = null, left = 0.5, sec = 30 } = {}) {
      const row = (hp) => ({ side, hp, line, marks: [0, 1].map((s) => (marks.includes(s) ? MARK : NO_MARK)) });
      x.see(row([1, 1]), 8);
      if (mr) for (let i = 0; i < 4; i++) c.seeMr(mr, t);
      for (let i = 0; i < sec * 4; i++) x.see(row([0, 1].map((s) => (s === winner ? 1 - (i / (sec * 4)) * (1 - left) : 1 - (i / (sec * 4)) * 0.9))));
      x.see(row(winner === null ? [0.5, 0.4] : [0, 1].map((s) => (s === winner ? left : 0))), 8);
      x.off();
    },
    end: () => x.off(100),
  };
  return x;
}

test('ほかの対人戦: 先に2本取った側の勝ち。自分の側で勝ち負けが決まる', () => {
  const x = setup();
  x.round(0);
  x.round(1, { marks: [0] });
  x.round(0, { marks: [0, 1] });
  assert.deepEqual(x.got, [], '決着のすぐあとは、まだ待つ');
  x.end();
  x.round(0, { side: 1 });
  x.round(0, { side: 1, marks: [0] });
  x.end();
  assert.deepEqual(x.got, ['win', 'lose']);
});

test('ほかの対人戦: 続けて始まった次の試合は、印がないことで分ける。3本先取は1試合', () => {
  const x = setup();
  x.round(1);
  x.round(1, { marks: [1] });
  x.round(0);
  assert.deepEqual(x.got, []);
  x.round(0, { marks: [0] });
  assert.deepEqual(x.got, ['lose'], '次の試合の1ラウンド目が終わったら、前の試合を数える');
  x.round(1, { marks: [0] });
  x.round(0, { marks: [0, 1] });
  x.end();
  assert.deepEqual(x.got, ['lose', 'win']);
});

test('ほかの対人戦: 練習・リプレイ(回線の印がない)、1本だけ、途中で切れた試合は数えない', () => {
  const x = setup();
  x.round(0, { line: false });
  x.round(0, { line: false, marks: [0] });
  x.end();
  x.round(0);
  x.end();
  x.round(0);
  x.round(null, { marks: [0] });
  x.end();
  assert.deepEqual(x.got, []);
});

test('ほかの対人戦: 時間切れは体力の多い側。途中から見た試合は、印の分も入れる', () => {
  const x = setup();
  x.round(0, { marks: [0] });
  x.end();
  assert.deepEqual(x.got, ['win']);
  x.round(1);
  x.round(null, { marks: [1], sec: 95, side: 1 });
  x.end();
  assert.deepEqual(x.got, ['win'], '左が残り 50%、右が 40% で、1本ずつ');
  x.round(0, { side: 1 });
  x.round(null, { marks: [0], sec: 95, side: 1 });
  x.end();
  assert.deepEqual(x.got, ['win', 'lose']);
});

test('ほかの対人戦: 演出で棒が隠れたり、一瞬欠けて見えたりしても、ラウンドを割らない', () => {
  const x = setup();
  const row = (...hp) => ({ side: 0, hp, line: true, marks: [NO_MARK, NO_MARK] });
  x.see(row(1, 1), 8);
  x.see(row(0.9, 0), 2); // 前を何かが通った
  x.off(20); // 超必殺技の演出
  x.see(row(0.9, 0.8), 40);
  x.see(row(0.9, 0.3), 40);
  x.off(20);
  x.see(row(0, 0), 4);
  x.see(row(0.9, 0), 10);
  x.off();
  x.see({ side: 1, hp: [0.98, 0.46], line: false, marks: [NO_MARK, NO_MARK] }, 6); // 別の画面の見まちがい
  x.round(0, { marks: [0] });
  x.end();
  assert.deepEqual(x.got, ['win']);
});

test('ランクマッチと二重に数えない: MR が動けば数えず、次の試合でも同じなら「ほか」にする', () => {
  const x = setup();
  const match = (mr) => {
    x.round(0, { mr });
    x.round(0, { mr, marks: [0] });
  };
  match(1500);
  x.end();
  assert.deepEqual(x.got, [], '次の試合の MR を見るまで待つ');
  match(1500);
  assert.deepEqual(x.got, ['win']);
  x.end();
  match(1512); // 前の試合で MR が動いていた
  x.c.ranked('result'); // リザルト画面で数えた
  x.end();
  match(1512);
  x.end();
  assert.deepEqual(x.got, ['win']);
  x.round(0);
  x.round(0, { marks: [0] });
  x.c.ranked('result');
  x.end();
  assert.deepEqual(x.got, ['win'], 'MR が読めなかった試合でも、リザルトで数えていれば足さない');
});

// カジュアル 7勝3敗が 6勝2敗になった(2026年12月31日)
test('リザルト画面の WIN・LOSE で、次の試合を待たずに数える。体力の棒の答えより信じる', () => {
  const x = setup();
  const c = x.c;
  const show = (winner, points, t0) => { for (let i = 0; i < 6; i++) c.seeScore({ winner, points }, t0 + i * 250); };
  let last = 0;
  const see = c.see.bind(c);
  c.see = (row, t) => { if (row) last = t; see(row, t); };
  x.round(0, { mr: 1419 });
  x.round(0, { mr: 1419, marks: [0] });
  show(0, false, last + 3000);
  assert.deepEqual(x.got, ['win'], 'MR が出ていても、その場で数える');
  x.end();
  x.round(0, { mr: 1419 });
  assert.deepEqual(x.got, ['win'], '次の試合で、もう一度数えない');
  x.round(0, { mr: 1419, marks: [0] }); // 棒では左の勝ちに見えた
  show(1, false, last + 3000);
  assert.deepEqual(x.got, ['win', 'lose']);
  x.end();
  x.round(0, { mr: 1419 });
  x.round(0, { mr: 1419, marks: [0] });
  show(0, true, last + 3000);
  x.end();
  assert.deepEqual(x.got, ['win', 'lose'], 'LP・MR が出ていれば、ランクマッチ');
  x.end();
  x.round(0, { line: false });
  x.round(0, { line: false, marks: [0] });
  show(0, false, last + 3000);
  x.end();
  assert.deepEqual(x.got, ['win', 'lose'], 'CPU 戦にも同じ画面が出る');
  show(0, false, last + 60000);
  assert.deepEqual(x.got, ['win', 'lose'], '試合がないときのリザルト');
});

test('両方の体力がわずかで終わった最後のラウンドは、先に1本取っていた側の勝ち', () => {
  const x = setup();
  const row = (...hp) => ({ side: 1, hp, line: true, marks: [MARK, NO_MARK] });
  x.round(0, { side: 1 });
  x.see(row(1, 1), 8);
  x.see(row(0.4, 0.3), 60);
  x.see(row(0.012, 0.05), 6); // 棒だけ見ると、右(自分)が残っている
  x.end();
  assert.deepEqual(x.got, ['lose']);
});

test('リザルト画面: 片側だけに白い WIN、反対に灰色の LOSE があるときだけ、文字を読む', async () => {
  let asked = 0;
  const ocr = (text) => ({ read: async () => (asked++, text) });
  const draw = (left, right) => {
    const f = Buffer.alloc(FRAME_BYTES, 40);
    for (const [x0, v] of [[826, left], [1034, right]]) for (let y = 0; y < 28; y++) for (let x = 0; x < 62; x++) if (x % 5 < 2) f.fill(v, offset(x0 + x, 842 + y), offset(x0 + x, 842 + y) + 3);
    return f;
  };
  assert.equal(await readWinner(draw(255, 150), ocr('W I N')), 'left');
  assert.equal(await readWinner(draw(150, 255), ocr('WIN')), 'right');
  assert.equal(await readWinner(draw(150, 255), ocr('')), null, '明るさは似ていても、字がちがう');
  asked = 0;
  for (const f of [draw(255, 255), draw(150, 150), draw(40, 40), Buffer.alloc(FRAME_BYTES, 255)]) assert.equal(await readWinner(f, ocr('WIN')), null);
  assert.equal(asked, 0, 'ふだんの画面では、文字を読まない');
  assert.equal(await hasPoints(draw(150, 255), ocr('209622 LP +50 1416 MR')), true);
  assert.equal(await hasPoints(draw(150, 255), ocr('対戦相手の詳細')), false);
});

test('画面の読み方: 回線の印は黒い四角に緑。体力の棒と「YOU」がなければ、試合とみなさない', () => {
  const draw = (paint) => {
    const f = Buffer.alloc(FRAME_BYTES, 120);
    for (let y = 0; y < 28; y++) for (let x = 0; x < 28; x++) f.set(paint(x, y), offset(946 + x, 133 + y));
    return f;
  };
  const icon = draw((x, y) => (x % 6 < 2 && y > 25 - x ? [30, 200, 100] : [10, 12, 10]));
  assert.ok(hasLine(icon));
  assert.ok(!hasLine(draw(() => [10, 12, 10])), '暗い背景だけ');
  assert.ok(!hasLine(draw(() => [30, 200, 100])), '緑の背景だけ');
  assert.equal(readFight(icon), null);
  const box = (x0, y0, w, h, color) => {
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) icon.set(color, offset(x, y));
  };
  // 1440×810 での棒の場所を、1920×1080 に直したもの。左は満タン、右は半分ほど
  box(172, 61, 697, 35, [90, 40, 220]);
  box(1050, 61, 360, 35, [190, 80, 10]);
  box(206, 72, 12, 16, [255, 255, 255]);
  const r = readFight(icon);
  assert.equal(r.side, 0);
  assert.ok(r.line && r.hp[0] > 0.95 && r.hp[1] > 0.4 && r.hp[1] < 0.6, JSON.stringify(r.hp));
});

// 「MATCH」の字のにせもの。縦の線を color に、ほかを back にぬる。x・y は AREA の中の位置
const LINES = [[82, 136], [212, 262], [278, 326], [366, 408], [460, 502]];
const inLine = (x) => LINES.some(([a, b]) => x >= a && x <= b);
const RED = [210, 75, 80];
const BLUE = [100, 145, 225];
const GOLD = [205, 177, 84];
function liveTitle(color, back = [20, 20, 30], inside = inLine) {
  const f = Buffer.alloc(FRAME_BYTES);
  for (let y = 812; y < 870; y++) for (let x = 0; x < 760; x++) (inside(x * 0.75) ? color : back).toReversed().forEach((v, c) => (f[offset(x, y) + c] = v));
  return f;
}

test('試合の種類の画面: 「MATCH」の色で見分ける。知らない色・ただの色・暗い画面にだまされない', () => {
  assert.deepEqual([RED, BLUE, GOLD].map((c) => readTitle(liveTitle(c))), ['ranked', 'battlehub', 'casual']);
  assert.equal(readTitle(liveTitle([160, 101, 208])), 'room', '録画で測った、カスタムルームの色');
  assert.equal(readTitle(liveTitle(BLUE, [250, 235, 130])), 'battlehub', 'まねもんの黄色い背景');
  assert.equal(readTitle(liveTitle([80, 200, 90])), 'unknown', '知らない種類');
  assert.equal(readTitle(liveTitle(RED, [20, 20, 30], (x) => inLine(x) || x < 36)), 'ranked', '背景の炎が、字と同じ赤');
  assert.equal(readTitle(liveTitle(RED, [20, 20, 30], (x) => inLine(x) || x < 70)), null);
  assert.equal(readTitle(liveTitle(GOLD, GOLD)), null, '一面が同じ色');
  assert.equal(readTitle(liveTitle([60, 50, 20])), null, '消えかけ');
  assert.equal(readTitle(liveTitle(RED, [20, 20, 30], (x) => x > 200)), null, '字の形ではない');
  assert.equal(readTitle(Buffer.alloc(FRAME_BYTES)), null);
  // 録画の読み取りでは、半分に縮めたものを、ほかの絵のとなりに置く
  const [left, top, width] = [7, 3, 400];
  const f = Buffer.alloc(width * 30 * 3);
  for (let y = 0; y < AREA.h / 2; y++) for (let x = 0; x < AREA.w / 2; x++) (inLine(x * 2) ? GOLD : [20, 20, 30]).forEach((v, c) => (f[((top + y) * width + left + x) * 3 + c] = v));
  assert.equal(titleReader({ left, top, width })(f), 'casual');
});

// 乱入演出が「VS」タイプのときの、小さな「MATCH」のにせもの。x は 1440×810 での位置
const THIN = [[754, 765], [782, 793], [798, 809], [820, 833], [848, 859], [874, 886], [914, 925], [936, 947]];
const inThin = (shift) => (x) => THIN.some(([a, b]) => x >= a + shift && x <= b + shift);
function smallTitle(color, { shift = 0, back = [60, 110, 40], inside = inThin(shift) } = {}) {
  const f = Buffer.alloc(FRAME_BYTES);
  for (let y = 930; y < 996; y++) for (let x = 940; x < 1440; x++) (inside(x * 0.75) ? color : back).toReversed().forEach((v, c) => (f[offset(x, y) + c] = v));
  return f;
}

test('試合の種類の画面(「VS」タイプの乱入演出): 下の小さな「MATCH」でも見分ける', () => {
  assert.equal(readTitle(smallTitle([231, 0, 1])), 'ranked');
  assert.equal(readTitle(smallTitle([230, 190, 40])), 'casual');
  assert.equal(readTitle(smallTitle([20, 90, 230], { shift: 70 })), 'battlehub', '左の単語が長いと、右へずれる');
  assert.equal(readTitle(smallTitle([200, 31, 255], { shift: -32 })), 'room', '「ROOM」は短いので、左へずれる');
  assert.equal(readTitle(smallTitle([250, 250, 250])), 'unknown', '白く光った瞬間');
  assert.equal(readTitle(smallTitle([231, 0, 1], { back: [231, 0, 1] })), null, '一面が同じ色');
  assert.equal(readTitle(smallTitle([60, 0, 1])), null, '消えかけ');
  assert.equal(readTitle(smallTitle([231, 0, 1], { inside: (x) => x % 40 < 14 })), null, '字の形ではない');
  // 録画の読み取りでは、大きな文字の絵の右に置く
  const [left, top, width] = [7, 3, 600];
  const f = Buffer.alloc(width * 40 * 3);
  for (let y = 0; y < SMALL.h / 2; y++) for (let x = 0; x < SMALL.w / 2; x++) (inThin(0)(SMALL.x + x * 2) ? [231, 0, 1] : [60, 110, 40]).forEach((v, c) => (f[((top + y) * width + left + AREA.w / 2 + x) * 3 + c] = v));
  assert.equal(titleReader({ left, top, width })(f), 'ranked');
});

test('試合の種類: 3枚続けて読めたら信じ、続きの試合に引きつぐ。間があけば忘れる', () => {
  const m = new KindMemory();
  assert.deepEqual([m.see('casual', 1), m.see(null, 2), m.see('casual', 3), m.see('casual', 4)], [false, false, false, false]);
  assert.equal(m.of(5), null);
  assert.deepEqual([m.see('casual', 5), m.see('casual', 6)], [true, false], '決まるのは1回だけ');
  assert.equal(m.of(30), 'casual');
  const from = (...list) => list.map(([a, b]) => ({ from: a, to: b }));
  const titles = [{ t: 10, kind: 'casual' }, { t: 400, kind: 'battlehub' }, { t: 700, kind: 'unknown' }, { t: 1000, kind: 'ranked' }];
  assert.deepEqual(kindsOf(from([30, 100], [110, 200], [260, 330], [430, 500], [510, 600], [720, 800], [1200, 1300]), titles),
    ['casual', 'casual', null, 'battlehub', 'battlehub', null, null]);
  const rows = Array.from({ length: 60 }, (_, i) => ({ t: i / 10, title: i >= 20 && i < 50 ? 'casual' : i === 5 ? 'ranked' : null }));
  assert.deepEqual(findTitles(rows), [{ t: 2.4, kind: 'casual' }]);
});

test('ほかの対人戦: 試合の前の画面から、カジュアルとバトルハブを分ける', () => {
  const x = setup();
  x.title('casual');
  x.round(0);
  x.round(0, { marks: [0] });
  x.off(20); // すぐに続きの試合
  x.round(1);
  x.title('battlehub');
  x.round(1, { mr: 1500 });
  x.round(1, { marks: [1], mr: 1500 });
  x.end();
  assert.deepEqual([x.got, x.kinds], [['win', 'lose'], ['casual', 'battlehub']], '1本だけの試合は数えない。MR が出ていても、待たずに数える');
  x.off(200);
  x.round(0);
  x.round(0, { marks: [0] });
  x.end();
  assert.deepEqual(x.kinds, ['casual', 'battlehub', null], '間があいたら引きつがない');
});

test('配信の画面の勝敗: 最後に決着した種類と、すべての2行。1種類だけなら1行', () => {
  const rows = (c) => overlayRows(c).map((r) => `${r.name} ${r.wins}-${r.losses}`);
  assert.deepEqual(rows({}), [' 0-0']);
  assert.deepEqual(rows({ wins: 3, losses: 2, lastKind: 'ranked' }), [' 3-2'], 'ランクマだけなら、今までと同じ');
  assert.deepEqual(rows({ casualWins: 7, casualLosses: 3, lastKind: 'casual' }), ['カジュアル 7-3']);
  const all = { wins: 3, losses: 2, casualWins: 7, casualLosses: 3, hubWins: 1, otherLosses: 1 };
  assert.deepEqual(rows({ ...all, lastKind: 'hub' }), ['バトルハブ 1-0', 'すべて 11-6']);
  assert.deepEqual(rows({ wins: 3, roomWins: 2, roomLosses: 1, lastKind: 'room' }), ['ルーム 2-1', 'すべて 5-1'], '長い名前は、はみ出すので短く');
  assert.deepEqual(rows({ ...all, lastKind: 'ranked' }), ['ランクマ 3-2', 'すべて 11-6']);
  assert.deepEqual(rows({ wins: 3, casualLosses: 1, lastKind: 'hub' }), ['ランクマ 3-0', 'すべて 3-1'], '最後の種類を手で 0 に戻したとき');
  assert.deepEqual(scoreRows(all).map((r) => r.id), ['ranked', 'casual', 'hub', 'other'], 'パネルには全部出す');
});
