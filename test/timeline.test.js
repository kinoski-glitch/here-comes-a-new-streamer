// 試合の一覧: 倒れた側の決め方、MR での区切り、試合の記録との見くらべと訂正、画面の名前と MR の読み方
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Config } from '../src/config.js';
import { MatchLog } from '../src/game/matches.js';
import { findMatches, findRounds } from '../src/game/scenes/find.js';
import { groupRounds, linkLog, differences } from '../src/game/scenes/group.js';
import { Timelines, recordingStart, readRoundMarks } from '../src/game/scenes/timeline.js';
import { readMachine, readMarks } from '../src/game/mr/hud.js';
import { BOX, FRAME_BYTES, offset } from '../src/game/mr/image.js';
import { GONE, lose, makeRows, win } from './helpers/rows.js';

process.env.HUB_QUIET = '1';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-timeline-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('倒れた側: KO のあと棒が演出で隠れても、両方ほとんど空でも、まちがえない', () => {
  const start = [[1, 1, 5], [0.4, 0.3, 6]];
  // 超必殺技で決着。KO の文字のあいだは両方とも空に見え、あとから自分の体力だけが見える
  const hidden = [...start, [0, 0, 0.8, 0.84], [0, 0, 1], [0.4, 0, 2.5], GONE];
  assert.equal(findRounds(makeRows(hidden))[0].lost, false);
  // 自分は残り 2%。相手は空
  const sliver = [...start, [0.02, 0, 0.8, 0.84], [0.02, 0, 3], GONE];
  assert.equal(findRounds(makeRows(sliver))[0].lost, false);
  assert.equal(findRounds(makeRows(sliver, { side: 1 }))[0].lost, false);
  // 画面が消える瞬間の、1コマだけの乱れ
  const rows = makeRows(sliver);
  rows.find((r) => r.t > 14).hp = [0, 0.6];
  assert.equal(findRounds(rows)[0].lost, false);
});

const mark = (me, mr, opp, foe) => ({ left: { name: me, mr: mr ? { [mr]: 4 } : {} }, right: { name: opp, mr: foe ? { [foe]: 4 } : {} } });
const round = (from, lost) => ({ from, to: from + 40, me: 0, lost, ko: true });

test('試合の区切り: MR の組が変わったら次の試合。待ち時間のトレーニングは外す', () => {
  const rounds = [round(0, true), round(50, true), { ...round(100, false), versus: false }, round(200, true), round(250, false), round(300, false), null, round(500, true)];
  const marks = [
    mark('リリー', 1500, 'ケン', 1480), mark(null, 1500, 'ケン', 1480),
    mark('リリー', null, 'ケン', null),
    mark('リリー', 1492, null, 1488), mark('リリー', 1492, 'ケン', null), mark('リリー', 1492, 'ケン', 1488), null,
    mark('リリー', 1500, 'JP', 1510),
  ];
  const ms = groupRounds(rounds, marks);
  assert.deepEqual(ms.map((m) => [m.rounds.length, m.outcome, m.me, m.opp, m.mrBefore, m.mr, m.oppMr]), [
    [2, 'lose', 'リリー', 'ケン', 1500, 1492, 1480],
    [3, 'win', 'リリー', 'ケン', 1492, 1500, 1488],
    [1, null, 'リリー', 'JP', 1500, null, 1510],
  ]);
});

test('練習: CPU 戦とまねもんは、自分の側を決め直して、対戦とは別の試合にする', () => {
  const practice = (from, lost) => ({ ...round(from, lost), versus: false, timed: true });
  const at = (m, later, side, kind) => ({ ...m, later, machine: side ? { side, kind } : null });
  const [lily, ryu] = [mark('リリー', null, 'ケン', null), mark('ガイル', null, 'リュウ', null)];
  const ms = groupRounds(
    [practice(0, false), practice(50, false), practice(100, true), practice(150, true), practice(200, true), round(260, true), round(310, true)],
    [at(lily, false, 'right', 'cpu'), at(lily, true, 'right', 'cpu'), at(ryu, false, 'left', 'manemon'), at(ryu, true, 'left', 'manemon'), at(lily, false), at(lily, false), at(lily, true)],
  );
  assert.deepEqual(ms.map((m) => [m.kind, m.me, m.opp, m.outcome, m.rounds.map((r) => r.me)]), [
    ['cpu', 'リリー', 'ケン', 'win', [0, 0]],
    ['manemon', 'リュウ', 'ガイル', 'win', [1, 1]], // 左がまねもんなので、自分は右。勝ち負けも入れかわる
    ['other', 'リリー', 'ケン', 'lose', [0, 0]], // 相手の名前が読めなかったラウンドは数えない
  ]);
});

// 残り時間の数字のにせもの。1秒ごとに形が変わる。∞ は変わらない
const digits = (n) => Uint32Array.from({ length: 8 }, (_, y) => (n * 2654435761 + y * 40503 * (n + 1)) >>> 0);

test('トレーニングと CPU 戦: 残り時間が動かない・両側に名前が出る・自分の側に YOU がないなら、対戦とみなさない', () => {
  const versus = (change) => findRounds(makeRows(lose).map(change)).map((r) => r.versus);
  const ticks = (r) => ({ ...r, clock: digits(Math.floor(r.t)) });
  assert.deepEqual(versus(ticks), [true]);
  assert.deepEqual(versus((r) => ({ ...r, clock: digits(7) })), [false], '∞ のまま');
  assert.deepEqual(versus((r) => ({ ...ticks(r), you: [0.2, 0.15] })), [false], 'PLAYER1 と PLAYER2');
  assert.deepEqual(versus((r) => ({ ...ticks(r), you: [0, 0] })), [false], 'CPU 戦は、棒の中にどちらの字もない');
  const stopped = (r) => ({ ...r, clock: digits(Math.floor(r.t > 8 && r.t < 12 ? 8 : r.t)) });
  assert.deepEqual(versus(stopped), [true], '超必殺技の演出で止まるだけなら、対戦');
  // PC が重くて、ラウンドのほとんどで画面が止まっていた(2026年12月29日の夜)
  const heavy = (now) => (r) => ({ ...r, clock: digits(now(r.t)), ko: r.ko || (r.t % 5 < 0.95 ? Math.round(r.t * 10) / 1000 : 0.05) });
  assert.deepEqual(versus(heavy((t) => (t % 5 < 0.95 ? Math.floor(t * 3) : 900 + Math.floor(t / 5)))), [true], '止まったコマは数えない');
  assert.deepEqual(versus(heavy(() => 7)), [false], '止まっていても、∞ なら対戦ではない');
  assert.deepEqual(versus((r) => ({ ...r, clock: r.t % 8 < 5 ? digits(7) : new Uint32Array(8) })), [false], '数字の見えないコマは、動いたことにしない');
  const refill = makeRows([[1, 1, 20], ...lose.slice(1)]).map((r) => ({ ...ticks(r), you: r.t < 20 ? [0.2, 0.2] : r.you }));
  assert.equal(findRounds(refill)[0].versus, false, '体力が満タンの間も見る');
  const wait = [...lose, ...Array(6).fill(GONE)]; // ラウンドのあとが長くても、両側の名前を見のがさない
  assert.equal(findRounds(makeRows(wait).map((r) => ({ ...ticks(r), you: r.t < 9 && Math.max(...r.hp) ? [0.2, 0.2] : r.you })))[0].versus, false);
  const practice = makeRows([...lose, ...lose]).map((r) => ({ ...r, clock: digits(7) }));
  assert.equal(findMatches(practice).length, 0, 'OCR のない PC でも数えない');
});

test('ランクマッチ以外: 取ったラウンドの印で分け、勝敗だけを数える', () => {
  const at = (from, lost, later, opp = 'ケン') => [round(from, lost), { ...mark('リリー', null, opp, null), later }];
  const run = (list) => groupRounds(list.map((x) => x[0]), list.map((x) => x[1])).map((m) => [m.kind, m.rounds.length, m.outcome, m.opp, m.mrBefore, m.mr]);
  assert.deepEqual(run([
    at(0, false, false), at(50, true, true), at(100, false, true), // 2本先取
    at(150, true, false), at(200, true, true), at(250, false, true), at(300, true, true), // 3本先取
    at(350, true, false), // 途中で切れた
    at(400, false, false, 'JP'), at(450, false, true, 'JP'),
    at(500, true, true, 'ルーク'), at(550, true, true, 'ルーク'), // 1ラウンド目を読み落とした
  ]), [
    ['other', 3, 'win', 'ケン', null, null], ['other', 4, 'lose', 'ケン', null, null], ['other', 1, null, 'ケン', null, null],
    ['other', 2, 'win', 'JP', null, null], ['other', 2, 'lose', 'ルーク', null, null],
  ]);
});

test('ランクマッチ以外: MR が出ていても、動かなければランクマッチにしない。間にはさまっても MR の動きは正しく出る', () => {
  const pair = (from, lost, me, foe) => [[round(from, lost), { ...mark('リリー', me, 'ケン', foe), later: false }], [round(from + 50, lost), { ...mark('リリー', me, 'ケン', foe), later: true }]];
  const list = [...pair(0, false, 1500, 1480), ...pair(200, true, null, null), ...pair(400, true, 1508, 1600), ...pair(600, false, 1508, 1600), ...pair(800, true, 1508, 1490), ...pair(1000, true, 1499, 1470)];
  assert.deepEqual(groupRounds(list.map((x) => x[0]), list.map((x) => x[1])).map((m) => [m.kind, m.rounds.length, m.outcome, m.mrBefore, m.mr]), [
    ['ranked', 2, 'win', 1500, 1508], ['other', 2, 'lose', null, null],
    ['other', 2, 'lose', null, null], ['other', 2, 'win', null, null], // カスタムルームで、同じ相手と続けて
    ['ranked', 2, 'lose', 1508, 1499], ['ranked', 2, 'lose', 1499, null],
  ]);
  const room = [...pair(0, false, 1508, 1600), ...pair(200, true, 1508, 1600)];
  assert.deepEqual(groupRounds(room.map((x) => x[0]), room.map((x) => x[1])).map((m) => m.kind), ['other', 'other'], '最後の試合も');
});

test('試合の種類の画面: カジュアルとバトルハブを分け、画面が出た所で必ず試合を区切る', () => {
  const at = (from, lost, later, mr = null) => [round(from, lost), { ...mark('リリー', mr, 'ケン', mr && 1480), later }];
  const list = [at(0, false, false), at(50, false, true), at(110, true, false), at(160, true, true), at(260, true, true), at(310, true, true), at(500, false, false, 1500), at(550, false, true, 1500), at(700, false, false, 1500), at(750, false, true, 1500)];
  const titles = [{ t: -20, kind: 'casual' }, { t: 235, kind: 'battlehub' }, { t: 480, kind: 'ranked' }, { t: 680, kind: 'ranked' }];
  assert.deepEqual(groupRounds(list.map((x) => x[0]), list.map((x) => x[1]), titles).map((m) => [m.kind, m.rounds.length, m.outcome, m.mrBefore]), [
    ['casual', 2, 'win', null], ['casual', 2, 'lose', null], ['battlehub', 2, 'lose', null], ['ranked', 2, 'win', 1500], ['ranked', 2, 'win', 1500],
  ]);
});

test('試合の区切り: 1回だけの読みまちがいにだまされず、勝敗は MR の動きに合わせる', () => {
  const odd = mark('リリー', 1500, 'ケン', 1480);
  odd.left.mr[1147] = 1;
  odd.right.mr = { 1430: 1 };
  // 2本目の勝ち負けを、体力からは逆に読んでいた
  const ms = groupRounds([round(0, true), round(50, false), round(200, true), round(250, true)], [mark('リリー', 1500, 'ケン', 1480), odd, mark('リリー', 1491, 'ケン', 1489), mark('リリー', 1491, 'ケン', 1489)]);
  assert.equal(ms.length, 2);
  assert.deepEqual([ms[0].outcome, ms[0].mr, ms[0].rounds.map((r) => r.lost)], ['lose', 1491, [true, true]]);
});

test('記録との見くらべ: 時刻で結びつけ、読めたものだけを直す。手で直した試合には触らない', () => {
  const start = Date.parse('2026-01-02T00:00:00Z');
  const at = (s) => new Date(start + s * 1000).toISOString();
  const ms = [{ to: 100, outcome: 'win', me: 'リリー', opp: 'ケン', mrBefore: 1421, mr: 1430 }, { to: 300, outcome: 'lose', me: 'リリー', opp: null, mrBefore: 1430, mr: null }];
  const log = [{ id: 'a', time: at(130) }, { id: 'b', time: at(310) }];
  assert.deepEqual(linkLog(ms, log, start).map((m) => m.id), ['a', 'b']);
  assert.deepEqual(linkLog(ms, [log[1]], start), [null, log[1]]);
  const entry = { from: 'result', outcome: 'lose', me: 'リリー', opp: null, mrBefore: 1421, mr: 1426 };
  assert.deepEqual(differences(ms[0], entry), { outcome: 'win', opp: 'ケン', mr: 1430 });
  assert.equal(differences(ms[0], { ...entry, byHand: true }), null);
  assert.equal(differences(ms[0], { ...entry, from: 'panel' }), null);
  assert.equal(differences(ms[1], { from: 'hud', outcome: 'win', me: 'リリー', opp: 'JP', mrBefore: 1430, mr: 1438 }), null, 'MR で確かめられない勝敗では直さない');
  assert.equal(differences(ms[0], null), null);
});

test('録画の始まり: ファイル名から。ちがう名前なら、書き終わった時刻から', () => {
  assert.equal(recordingStart('D:\\v\\2026-01-02 10-20-30.mkv', 60, 0), new Date(2026, 0, 2, 10, 20, 30).getTime());
  assert.equal(recordingStart('a.mkv', 60, 100000), 40000);
});

function setup(name, tools = {}) {
  const dir = path.join(tmp, name);
  const config = new Config(dir).load();
  const matches = new MatchLog({ dir: path.join(dir, 'matches') });
  const file = path.join(dir, '2026-01-02 10-20-30.mkv');
  fs.writeFileSync(file, 'video');
  let read = 0;
  const lines = new Timelines({
    config, matches, dir: path.join(dir, 'timelines'), backupDir: path.join(dir, 'backups'),
    tools: {
      probeVideo: async () => ({ width: 1920, height: 1080, duration: 200 }),
      findPlace: async () => ({ id: 'hub' }),
      readHealth: async () => (read++, makeRows([GONE, ...lose, ...lose, ...win, ...win])),
      readRoundMarks: async () => [mark('リリー', 1500, 'ケン', 1480), mark('リリー', 1500, 'ケン', 1480), mark('リリー', 1492, 'JP', 1510), mark('リリー', 1492, 'JP', 1510)],
      ...tools,
    },
  });
  return { dir, matches, file, lines, reads: () => read };
}
const clockAt = (sec) => new Date(new Date(2026, 0, 2, 10, 20, 30).getTime() + sec * 1000);

test('一覧: 1度だけ録画を読み、記録のまちがいを写しを残して直し、最後の MR は記録から取る', async () => {
  const t = setup('build');
  t.matches.add({ outcome: 'win', me: 'リリー', mrBefore: 1500, mr: 1495, from: 'result', time: clockAt(65) });
  t.matches.add({ outcome: 'win', me: 'リリー', opp: 'JP', mrBefore: 1492, mr: 1501, from: 'result', time: clockAt(115) });
  const rec = await t.lines.open(t.file);
  assert.equal(rec.day, '2026-01-02');
  const [a, b] = await Promise.all([t.lines.get(rec), t.lines.get(rec)]);
  assert.equal(t.reads(), 1, '同時に頼まれても、読むのは1度');
  assert.deepEqual(a.matches.map((m) => [m.no, m.outcome, m.opp, m.mrBefore, m.mr]), [[1, 'lose', 'ケン', 1500, 1492], [2, 'win', 'JP', 1492, 1501]]);
  assert.deepEqual(b.matches.map((m) => m.mr), [1492, 1501]);
  assert.deepEqual(t.matches.load('2026-01-02').map((m) => [m.outcome, m.opp, m.mr]), [['lose', 'ケン', 1492], ['win', 'JP', 1501]]);
  const [copy, ...more] = fs.readdirSync(path.join(t.dir, 'backups'));
  assert.equal(more.length, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(t.dir, 'backups', copy), 'utf8'))[0].outcome, 'win', '直す前の記録が残る');
  assert.ok(!fs.readFileSync(path.join(t.dir, 'timelines', `${rec.id}.json`), 'utf8').includes(path.dirname(t.file).replaceAll('\\', '\\\\')), '録画の場所は残さない');
  // 録画がまだ書きこみ中だったなど、大きさが変わったら読み直す
  fs.writeFileSync(t.file, 'longer video');
  await t.lines.get(await t.lines.open(t.file));
  assert.equal(t.reads(), 2);
});

test('一覧: MR が読めない録画は体力だけで分け、キャラは記録から。やめたら残さない', async () => {
  const t = setup('plain', { readRoundMarks: async () => null });
  t.matches.add({ outcome: 'lose', me: 'リリー', opp: '春麗', mrBefore: 1500, mr: 1492, from: 'result', time: clockAt(65) });
  const line = await t.lines.get(await t.lines.open(t.file));
  assert.equal(line.ranked, false);
  assert.deepEqual(line.matches.map((m) => [m.outcome, m.opp, m.mr]), [['lose', '春麗', 1492], ['win', null, null]]);
  const ctrl = new AbortController();
  const s = setup('stop', { readHealth: async () => (ctrl.abort(), []) });
  await assert.rejects(s.lines.open(s.file).then((r) => s.lines.get(r, { signal: ctrl.signal })), /中止/);
  assert.ok(!fs.existsSync(path.join(s.dir, 'timelines')));
});

test('一覧: 録画から1試合ぬけたら、前の試合の MR を、ずれた値で書きかえない', async () => {
  const t = setup('missed', { readRoundMarks: async () => [1500, 1500, 1484, 1484].map((mr) => mark('リリー', mr, 'ケン', 1480 + (mr === 1500 ? 0 : 5))) });
  const add = (outcome, mrBefore, mr, sec) => t.matches.add({ outcome, me: 'リリー', opp: 'ケン', mrBefore, mr, from: 'hud', time: clockAt(sec) });
  add('lose', 1500, 1492, 60);
  add('lose', 1492, 1484, 80); // 録画では見つからなかった試合
  const line = await t.lines.get(await t.lines.open(t.file));
  assert.deepEqual(line.matches.map((m) => [m.mrBefore, m.mr]), [[1500, 1492], [1484, null]]);
  assert.deepEqual(t.matches.load('2026-01-02').map((m) => m.mr), [1492, 1484]);
});

test('一覧: ランクマッチ以外の試合は、試合の記録と結びつけず、記録も変えない', async () => {
  const later = [false, true, false, true];
  const t = setup('mixed', { readRoundMarks: async () => [[1500, 1480], [1500, 1480], [null, null], [null, null]].map(([me, foe], i) => ({ ...mark('リリー', me, 'ケン', foe), later: later[i] })) });
  t.matches.add({ outcome: 'lose', me: 'リリー', opp: 'ケン', mrBefore: 1500, mr: 1492, from: 'result', time: clockAt(115) }); // 次の試合の後に読んだ、前の試合の結果
  const line = await t.lines.get(await t.lines.open(t.file));
  assert.deepEqual(line.matches.map((m) => [m.kind, m.outcome, m.mrBefore, m.mr]), [['ranked', 'lose', 1500, 1492], ['other', 'win', null, null]]);
  assert.deepEqual(t.matches.load('2026-01-02').map((m) => [m.outcome, m.mr]), [['lose', 1492]]);
});

test('一覧: 前の作り方の一覧は、共通パターンでは使い、その録画を使うときに読み直す', async () => {
  let art, who;
  const seen = (r) => ({ signs: [{ t: r.from + 5, side: 0, kind: 'escape' }], burnout: [[], []], drive: [] });
  const t = setup('older', {
    readSigns: async (_, { rounds, fighters }) => ((who = fighters), rounds.map(seen)),
    readMatchInputs: async (_, { rounds, artAt }) => ((art = artAt(rounds[0].from)), rounds.map(() => ({ commands: [], changes: [], humps: [] }))),
  });
  const rec = await t.lines.open(t.file);
  const made = await t.lines.get(rec);
  assert.equal(art.layout, 'leverless', '記録のない録画は、はじめの形');
  const file = path.join(t.dir, 'timelines', `${rec.id}.json`);
  const put = (version) => fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), version }));
  put(made.version - 1);
  assert.equal(t.lines.all().length, 1, '作り直すまでは、前の一覧で数える');
  assert.equal(t.lines.saved(rec), null);
  t.lines.controllers = { at: (ms) => (ms > rec.started ? { layout: 'pad' } : null) };
  const next = await t.lines.get(rec);
  assert.deepEqual([t.reads(), art.layout, next.version], [2, 'pad', made.version]);
  assert.deepEqual(next.matches, made.matches);
  assert.deepEqual(who, next.matches.flatMap((m) => m.rounds.map(() => ({ me: m.me, opp: m.opp }))), 'インパクトの色を選ぶため、キャラを渡す');
  assert.deepEqual(next.matches[0].rounds[0].actions.map((a) => [a.kind, a.ok]), [['throw', true]]);
  for (const version of [2, made.version + 1]) {
    put(version);
    assert.equal(t.lines.all().length, 0, `知らない形(${version})は使わない`);
  }
});

test('OCR が使えない PC では、名前と MR を読まずに続ける', async () => {
  const makeOcr = () => ({ open: async () => Promise.reject(new Error('使えません')) });
  assert.equal(await readRoundMarks('ffmpeg', 'x.mkv', {}, {}, [], { makeOcr }), null);
});

test('試合中の画面: 続けて撮った絵を重ねて、動く背景を消してから名前と MR を読む', async () => {
  const frames = Array.from({ length: 4 }, (_, n) => {
    const f = Buffer.alloc(FRAME_BYTES);
    for (const side of ['left', 'right']) {
      for (const box of [BOX.fighter[side], BOX.hud[side]]) {
        for (let y = 4; y < box.h - 4; y++) {
          for (let x = 0; x < box.w; x++) {
            const letter = x % 12 < 5 && x < 60;
            const moving = x > 80 && Math.floor(x / 6) % 4 === n; // 1枚ごとに場所の変わる明るい背景
            if (letter || moving) f.fill(255, offset(box.x + x, box.y + y), offset(box.x + x, box.y + y) + 3);
          }
        }
      }
    }
    return f;
  });
  let calls = 0;
  const clean = [];
  const ocr = { async read({ w, h, data }) {
    calls++;
    let right = 0;
    for (let y = 0; y < h; y++) for (let x = Math.floor(w * 0.75); x < w; x++) if (data[y * w + x] < 128) right++;
    clean.push(right === 0);
    return calls === 1 || calls === 4 ? 'LILY' : '1500 MR';
  } };
  const marks = await readMarks(frames, ocr);
  assert.equal(marks.left.name, 'リリー');
  assert.ok(marks.left.mr[1500] >= 2);
  assert.ok(clean[0], '動く背景は、重ねると消える');
});

test('試合中の画面: 時計の横の印があれば、2ラウンド目から後。青空の背景は印とみなさない', async () => {
  const ocr = { read: async () => '' };
  const paint = (cx, back, letter) => {
    const f = Buffer.alloc(FRAME_BYTES);
    for (let y = 35; y <= 47; y++) for (let x = -12; x <= 12; x++) f.set(Math.abs(x) <= letter && y > 36 && y < 46 ? [235, 235, 235] : back, offset(cx + x, y));
    return Array(6).fill(f);
  };
  const later = async (...args) => (await readMarks(paint(...args), ocr)).later;
  assert.deepEqual([await later(816, [120, 40, 80], 2), await later(1103, [80, 160, 80], 2), await later(816, [120, 115, 40], 1)], [true, true, true], '紫の V と、緑の OD と、青緑の印');
  assert.deepEqual([await later(816, [120, 40, 80], -1), await later(816, [40, 40, 40], 2), await later(816, [170, 116, 95], 1), await later(1103, [170, 115, 98], 2)], [false, false, false, false], '字がない・色がない・青空・雲の多い青空');
});

test('倒れた側: CPU 戦は棒の中に字がないので、残り時間が見えているコマで決める', () => {
  // 決着のあと画面が切りかわる時の、字のようなちらつきにだまされない
  const rows = makeRows([[1, 1, 5], [0.9, 0.5, 6], [0.9, 0, 0.4], [0.9, 0, 0.8, 0.84], [0.9, 0, 1.5], [0, 0.03, 1], GONE])
    .map((r) => ({ ...r, you: r.t > 13.8 && r.hp[1] === 0.03 ? [0.2, 0] : [0, 0], clock: r.hp[0] ? digits(Math.floor(r.t)) : new Uint32Array(8) }));
  const [r] = findRounds(rows);
  assert.deepEqual([r.me ? !r.lost : r.lost, r.timed, r.versus], [false, true, false]);
});

test('練習の相手: 名前の場所と字で、CPU 戦とまねもんを見分ける。字が欠けたコマがあっても読む', async () => {
  // 名前の場所に、横じまの字のかわりを描く
  const frame = (box) => {
    const f = Buffer.alloc(FRAME_BYTES);
    if (box) for (let y = 8; y < 20; y += 3) for (let x = 20; x < 90; x++) f.fill(255, offset(box.x + x, box.y + y), offset(box.x + x, box.y + y) + 3);
    return f;
  };
  const says = (text) => ({ read: async () => text });
  const six = (box) => Array.from({ length: 6 }, () => frame(box));
  assert.deepEqual(await readMachine(six(BOX.band.right), says('CPU Level 4')), { side: 'right', kind: 'cpu' });
  assert.deepEqual(await readMachine(six(BOX.bar.left), says('Manemon')), { side: 'left', kind: 'manemon' });
  assert.deepEqual(await readMachine([...six(BOX.bar.left).slice(0, 5), frame(null)], says('Manemon')), { side: 'left', kind: 'manemon' });
  assert.equal(await readMachine(six(BOX.bar.left), says('PLAYER1')), null);
  assert.equal(await readMachine(six(null), says('CPU')), null);
});
