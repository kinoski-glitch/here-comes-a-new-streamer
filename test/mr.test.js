// SF6 の画面から MR と勝敗を読むしくみ。画面・OCR・ffmpeg は偽物で確かめる
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { waitFor } from './helpers/wait.js';
import { Config } from '../src/config.js';
import { Bus } from '../src/bus.js';
import { FRAME_BYTES, offset, BOX, parseMr, isYou, deltaSign, prepare, looksLikeText } from '../src/game/mr/image.js';
import { readResult, readHud } from '../src/game/mr/look.js';
import { MrTracker } from '../src/game/mr/tracker.js';
import { Frames, startCapture, captureArgs } from '../src/game/mr/capture.js';
import { Ocr } from '../src/game/mr/ocr.js';
import { readFight } from '../src/game/mr/rounds.js';
import { MrReader } from '../src/game/mr/reader.js';
import { matchCharacter, VsReader } from '../src/game/mr/vs.js';
import { Pairing } from '../src/game/mr/pairing.js';
import { MatchLog } from '../src/game/matches.js';

process.env.HUB_QUIET = '1';

// 帯だけの画面に、しま模様(文字のつもり)を描く
function paint(frame, box, [r, g, b], every = 4) {
  for (let y = 0; y < box.h; y++) for (let x = 0; x < box.w; x += every) {
    const p = offset(box.x + x, box.y + y);
    frame[p] = b;
    frame[p + 1] = g;
    frame[p + 2] = r;
  }
}
const blank = () => Buffer.alloc(FRAME_BYTES);
const WHITE = [255, 255, 255];
// 呼ばれた順に、決めた文字を返す OCR
const fakeOcr = (...texts) => ({ n: 0, async read() { this.n++; return texts.shift() ?? ''; }, async open() {}, close() { this.closed = true; } });

test('MR の文字: 4桁と MR の形だけを数にする', () => {
  assert.equal(parseMr('1484 MR'), 1484);
  assert.equal(parseMr('M75MR'), null);
  assert.equal(parseMr('M475 MR'), 1475, '先頭の 1 は M に読まれやすい');
  assert.equal(parseMr('１４８４ ＭＲ'), 1484);
  for (const t of ['', '16MR', '208272 LP', '23826MR', '9475MR', '1484']) assert.equal(parseMr(t), null, t);
  assert.equal(parseMr('1470', { bare: true }), 1470);
  assert.equal(parseMr('14700', { bare: true }), null);
  assert.ok(isYou('YOリ') && isYou('Y00') && !isYou('PLAYER2') && !isYou(''));
});

test('増減の色: 青は増えた、赤は減った。背景に色がついていてもまちがえない', () => {
  const box = BOX.delta.right;
  const f = blank();
  assert.equal(deltaSign(f, box), null);
  paint(f, box, [120, 160, 255]);
  assert.equal(deltaSign(f, box), 1);
  const g = blank();
  paint(g, box, [30, 30, 90], 1); // 青っぽい背景
  assert.equal(deltaSign(g, box), null);
  paint(g, box, [255, 90, 90]);
  assert.equal(deltaSign(g, box), -1);
});

test('下ごしらえ: 白い文字は黒く、暗い背景は白くなる', () => {
  const f = blank();
  paint(f, BOX.result.left, WHITE);
  assert.ok(looksLikeText(f, BOX.result.left) && !looksLikeText(f, BOX.result.right));
  const img = prepare(f, BOX.result.left);
  assert.equal(img.data.length, img.w * img.h);
  assert.ok(img.data.includes(0) && img.data[0] === 255);
});

test('リザルト画面: 自分の側だけを読み、読めなければ下ごしらえを変えて試す', async () => {
  const f = blank();
  paint(f, BOX.result.right, WHITE);
  assert.deepEqual(await readResult(f, fakeOcr('1490MR')), { side: 'right', mr: 1490, sign: null });
  const once = fakeOcr('16MR', '1446MR');
  assert.equal(await readResult(f, once), null);
  assert.equal(once.n, 1, '増減が出ていないあいだは、何度も読まない');
  paint(f, BOX.delta.right, [120, 160, 255]);
  assert.deepEqual(await readResult(f, fakeOcr('16MR', '1446MR')), { side: 'right', mr: 1446, sign: 1 });
});

test('試合中の画面: 「YOU」のある側の MR だけを読む', async () => {
  const f = blank();
  for (const s of ['left', 'right']) {
    paint(f, BOX.you[s], WHITE);
    paint(f, BOX.hud[s], WHITE);
  }
  assert.deepEqual(await readHud(f, fakeOcr('KEN', 'YOU', '1521MR', '1521MR')), { side: 'right', mr: 1521 });
  assert.deepEqual(await readHud(f, fakeOcr('KEN', 'YOU', '1511MR', '1517MR', '1517MR')), { side: 'right', mr: 1517 });
  assert.equal(await readHud(f, fakeOcr('KEN', 'YOU', '1511MR', '1引7MR', '')), null, '1通りだけの読みは信じない');
  assert.equal(await readHud(f, fakeOcr('YOU', 'YOU', '1521MR', '1521MR')), null, 'どちらかわからないときは読まない');
  assert.equal(await readHud(f, fakeOcr('', '')), null);
});

function tracker(start = null) {
  const x = { mr: start, out: [] };
  x.t = new MrTracker({ current: () => x.mr, onChange: (e) => { x.mr = e.mr; x.out.push([e.mr, e.outcome, e.restart]); } });
  x.hud = (mr, t, n = 3) => { for (let i = 0; i < n; i++) x.t.seeHud(mr, t + i * 1000); };
  return x;
}

test('判定: 数字が動き終わったリザルトを1回だけ数え、色で勝ち負けを決める', () => {
  const x = tracker(1475);
  for (const [i, mr] of [1476, 1481, 1484].entries()) x.t.seeResult(mr, null, i * 250);
  x.t.seeResult(1484, -1, 750); // 色が一瞬だけ逆に見えた
  assert.equal(x.out.length, 0);
  for (let i = 4; i < 20; i++) x.t.seeResult(1484, 1, i * 250);
  assert.deepEqual(x.out, [[1484, 'win', false]]);
  for (let i = 0; i < 4; i++) x.t.seeResult(1476, -1, 120000 + i * 250);
  assert.deepEqual(x.out[1], [1476, 'lose', false]);
});

test('判定: 飛ばされた試合は、次の試合の MR から1つだけ数える', () => {
  const x = tracker(1400);
  x.hud(1521, 0);
  assert.deepEqual(x.out, [[1521, null, true]], '見始めて最初の値は、勝ち負けに数えない');
  x.hud(1521, 60000);
  x.hud(1622, 90000, 1); // 1回だけの読みまちがい
  x.hud(1513, 120000);
  x.hud(1513, 150000);
  assert.deepEqual(x.out.slice(1), [[1513, 'lose', false]]);
});

test('判定: リプレイの古い MR では数えず、キャラを替えたら数え直す', () => {
  const x = tracker(1500);
  x.hud(1500, 0);
  for (let i = 0; i < 3; i++) x.t.seeResult(1508, 1, 60000 + i * 250);
  x.hud(1492, 90000);
  assert.deepEqual(x.out, [[1508, 'win', false], [1492, null, false]]);
  x.hud(1508, 120000);
  x.out.length = 0;
  x.mr = 1508;
  x.hud(1320, 200000);
  assert.deepEqual(x.out, [[1320, null, true]]);
});

test('判定: 自分のキャラが替わったら、MR の差が小さくても勝ち負けに数えない', () => {
  const x = tracker(1500);
  x.hud(1500, 0);
  x.t.swap();
  x.hud(1492, 60000);
  assert.deepEqual(x.out, [[1492, null, true]]);
  x.hud(1500, 120000);
  assert.deepEqual(x.out[1], [1500, 'win', false]);
});

test('判定: 数字が動いている途中のリザルトは信じず、次の試合の MR で直す', () => {
  const x = tracker(1421);
  x.hud(1421, 0);
  // 本当は勝って 1430。動いている途中で画面を飛ばし、背景の色が「減った」に見えた(2026-12-27 の録画であったこと)
  for (let i = 0; i < 4; i++) x.t.seeResult(1426, -1, 60000 + i * 250);
  assert.equal(x.out.length, 0, 'MR が増えているのに「減った」の色なので、待つ');
  x.hud(1430, 90000);
  assert.deepEqual(x.out, [[1430, 'win', false]]);
  // 色は合っているが、動ききる前の値だった
  const fixes = [];
  const y = { mr: 1438 };
  y.t = new MrTracker({ current: () => y.mr, onChange: (e) => { y.mr = e.mr; fixes.push([e.mr, e.outcome, e.fix]); } });
  for (let i = 0; i < 3; i++) y.t.seeHud(1438, i * 1000);
  for (let i = 0; i < 2; i++) y.t.seeResult(1433, -1, 60000 + i * 250);
  for (let i = 0; i < 3; i++) y.t.seeHud(1430, 90000 + i * 1000);
  assert.deepEqual(fixes, [[1433, 'lose', undefined], [1430, null, true]]);
  // 長く続けて同じなら、色と合わなくても信じる(前の試合を数えそこねていたとき)
  const z = tracker(1500);
  z.hud(1500, 0);
  for (let i = 0; i < 8; i++) z.t.seeResult(1508, -1, 60000 + i * 250);
  assert.deepEqual(z.out, [[1508, 'lose', false]]);
});

test('組み合わせ: 試合中の画面から両方の名前を読めば、VS を読みそこねても、3試合目でもわかる', () => {
  const p = new Pairing();
  p.seeVs({ left: 'リリー', right: 'ケン' });
  p.begin();
  p.seeSide('left');
  p.finish('win', 'result');
  p.finish('win', 'result');
  p.seeNames({ left: 'リリー', right: '豪鬼' }); // 相手が替わった
  assert.equal(p.seeSide('left'), 'リリー');
  assert.deepEqual(p.finish('win', 'result'), { me: 'リリー', opp: '豪鬼', side: 'left' });
  assert.deepEqual(p.finish('lose', 'result'), { me: 'リリー', opp: '豪鬼', side: 'left' });
  assert.deepEqual(p.finish('win', 'result'), { me: 'リリー', opp: '豪鬼', side: 'left' });
  assert.deepEqual(p.finish('win', 'result'), { me: 'リリー', opp: null, side: 'left' }, '読んでいない4試合目は決めつけない');
});

test('キャラの名前: 読みまちがえやすい字を直して1人に決め、一覧にない名前は決めない', () => {
  for (const [t, name] of [['LILV', 'リリー'], ['zflNGlEF', 'ザンギエフ'], ['CHIJN-LI', '春麗'], ['VHSMINE', 'ヤスミン'], ['K E N', 'ケン'], ['GOUKI', '豪鬼'], ['M. BISON', 'ベガ'], ['VEGA', 'ベガ'], ['E D', 'エド'], ['KIMBERーY', 'キンバリー'], ['6UILE', 'ガイル'], ['日LEX', 'アレックス']]) assert.equal(matchCharacter(t), name, t);
  for (const t of ['', 'LI[', 'E X', 'PLAYER', 'MASTER', 'KEM', '春麗']) assert.equal(matchCharacter(t), null, t);
});

// 名前の欄に模様を描いた VS の画面と、欄の左右で決めた文字を返す OCR
function vsScene(names) {
  const f = blank();
  paint(f, BOX.name.left, WHITE);
  paint(f, BOX.name.right, WHITE, 5);
  const tone = (img) => img.data.reduce((a, b) => a + b, 0);
  const left = [];
  return { f, ocr: { async read(img) {
    const t = tone(img);
    if (!left.length) left.push(t);
    return names[t === left[0] ? 0 : 1];
  } } };
}

test('VS の画面: 終わったところで両方のキャラを1回だけ返す。片方だけなら、何度も読めたときだけ信じる', async () => {
  const run = async (names, n) => {
    const { f, ocr } = vsScene(names);
    const v = new VsReader();
    for (let i = 0; i < n; i++) assert.equal(await v.look(f, ocr, i * 250), null);
    const end = await v.look(blank(), ocr, 10000);
    assert.equal(await v.look(blank(), ocr, 10250), null);
    return end;
  };
  // 模様の濃さで左右を見分けるので、最初の下ごしらえで読めるものだけを使う
  assert.deepEqual(await run(['LILY', 'KEN'], 2), { left: 'リリー', right: 'ケン' });
  assert.equal(new VsReader().finish(), null);
});

test('VS の画面: 動く飾りは、重ねると消える', async () => {
  const still = blank();
  paint(still, BOX.name.left, WHITE, 8);
  const v = new VsReader();
  let last;
  const ocr = { async read(img) { last = img.data.filter((p) => p < 128).length; return ''; } };
  await v.look(still, ocr, 0);
  const alone = last;
  for (let i = 1; i < 4; i++) {
    const f = Buffer.from(still);
    paint(f, { ...BOX.name.left, x: BOX.name.left.x + i }, WHITE, 8); // ずれていく飾り
    await v.look(f, ocr, i * 250);
  }
  assert.equal(last, alone);
});

test('組み合わせ: 飛ばした試合は前の相手、リザルトは今の相手。2勝したあとの相手は決めつけない', () => {
  const p = new Pairing();
  p.seeVs({ left: 'リリー', right: 'ケン' });
  assert.equal(p.seeSide('left'), 'リリー');
  p.begin();
  p.seeVs({ left: 'ザンギエフ', right: 'リリー' }); // リザルトを飛ばして次の相手へ
  assert.equal(p.seeSide('right'), 'リリー');
  assert.deepEqual(p.finish('win', 'hud'), { me: 'リリー', opp: 'ケン', side: 'left' });
  p.begin();
  assert.deepEqual(p.finish('lose', 'result'), { me: 'リリー', opp: 'ザンギエフ', side: 'right' });
  assert.equal(p.seeSide('left'), 'リリー', '再戦で側が入れかわっても、自分は同じ');
  assert.deepEqual(p.finish('lose', 'result'), { me: 'リリー', opp: 'ザンギエフ', side: 'left' });
  assert.deepEqual(p.finish('lose', 'result'), { me: 'リリー', opp: null, side: 'left' }, 'VS の画面を読みそこねた');
  const q = new Pairing();
  assert.deepEqual(q.finish('win', 'result', 'リリー'), { me: 'リリー', opp: null, side: null });
  q.seeVs({ left: 'JP', right: 'リリー' });
  assert.deepEqual(q.finish('win', 'result', 'リリー'), { me: 'リリー', opp: 'JP', side: null }, '側がわからなくても、いつものキャラから決める');
});

test('撮った画面: 途中で切れたデータをつなぎ、間に合わなければ新しい1枚だけを読む', async () => {
  const seen = [];
  let go;
  const fr = new Frames(async (f) => { seen.push(f[0]); if (seen.length === 1) await new Promise((r) => { go = r; }); });
  const data = Buffer.concat([1, 2, 3].map((n) => Buffer.alloc(FRAME_BYTES, n)));
  for (let i = 0; i < data.length; i += 65536) fr.push(data.subarray(i, i + 65536));
  go();
  await waitFor(() => seen.length === 2);
  assert.deepEqual(seen, [1, 3]);
});

test('撮り方: 窓は SF6 だけを選び、枠を出さない。ffmpeg がなければ理由を知らせる', async () => {
  const args = captureArgs('window').join(' ');
  assert.match(args, /StreetFighter6/);
  assert.match(args, /display_border=0/);
  assert.match(captureArgs('screen').join(' '), /ddagrab/);
  const reason = await new Promise((r) => startCapture({ mode: 'window', ffmpeg: 'no-such-ffmpeg-here', onFrame() {}, onEnd: r }));
  assert.match(reason, /ffmpeg が見つかりません/);
});

test('OCR: 順番どおりに返し、止まったら待っている分を失敗にする', async () => {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill() {} });
  const ocr = new Ocr({ start: () => child });
  child.stdout.write('{"ready":true}\n');
  await ocr.open();
  const a = ocr.read({ w: 1, h: 1, data: new Uint8Array(1) });
  child.stdout.write('{"text":"1484 MR"}\n');
  assert.equal(await a, '1484 MR');
  const b = ocr.read({ w: 1, h: 1, data: new Uint8Array(1) });
  child.emit('exit', 1);
  await assert.rejects(b, /止まりました/);
  await assert.rejects(ocr.read({ w: 1, h: 1, data: new Uint8Array(1) }), /動いていません/);
});

test('まとめ役: 一覧が読めないときや、窓の絵が届いているあいだは、読み取りをやめない', async (t) => {
  const config = new Config(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-mr-'))).load();
  const bus = new Bus();
  t.after(() => bus.close());
  let clock = 0;
  let begun = 0;
  let find = async () => ({ exe: 'StreetFighter6.exe' });
  const r = new MrReader({ config, bus, now: () => clock, findGame: () => find(), makeOcr: () => ({ async open() {}, async read() { return ''; }, close() {} }), capture: () => (begun++, { stop() {} }), timing: { checkMs: 1e6 } });
  r.start();
  t.after(() => r.stop());
  await waitFor(() => begun === 1);
  clock = 60000; // 絵も届いていない
  find = async () => { throw new Error('時間切れ'); };
  for (let i = 0; i < 5; i++) await r.tick();
  assert.ok(r.job, '一覧が読めないだけなら、続ける');
  find = async () => null;
  r.lastFrame = clock;
  for (let i = 0; i < 5; i++) await r.tick();
  assert.ok(r.job, 'SF6 の窓から絵が届いていれば、続ける');
  find = async () => ({ exe: 'StreetFighter6.exe' });
  await r.tick();
  find = async () => null;
  clock = 120000;
  await r.tick();
  assert.ok(r.job, '見つからないのが1回だけなら、続ける');
  await r.tick();
  assert.equal(r.job, null);
  assert.equal(bus.state.mrReader.status, 'wait');
  assert.equal(begun, 1);
});

test('まとめ役: SF6 が動くと読み始め、勝敗を設定に入れ、切ると止まる', async (t) => {
  const config = new Config(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-mr-'))).load();
  const bus = new Bus();
  t.after(() => bus.close());
  config.update({ mr: { current: 1400, start: 1390 } });
  let exe = null;
  let cap = null;
  let clock = 0;
  const ocr = { text: '', async open() {}, async read() { return this.text; }, close() { this.closed = true; } };
  const matches = new MatchLog({ dir: null, now: () => clock });
  const r = new MrReader({ config, bus, matches, now: () => clock, findGame: async () => (exe ? { exe } : null), makeOcr: () => ocr, capture: (o) => (cap = { ...o, stop() { this.stopped = true; } }), timing: { checkMs: 5 } });
  config.on('change', (keys) => keys.includes('mr') && r.settingsChanged());
  r.start();
  t.after(() => r.stop());
  await waitFor(() => bus.state.mrReader.status === 'wait');
  exe = 'StreetFighter6.exe';
  await waitFor(() => cap);
  const f = blank();
  paint(f, BOX.result.left, WHITE);
  paint(f, BOX.delta.left, [255, 80, 80]);
  ocr.text = '1470MR';
  for (let i = 0; i < 5; i++) {
    clock += 250;
    await cap.onFrame(f);
  }
  const mr = config.settings.mr;
  assert.deepEqual([mr.current, mr.start, mr.wins, mr.losses, mr.lastKind], [1470, 1470, 0, 1, 'ranked']);
  assert.equal(bus.state.mrReader.status, 'ok');
  assert.equal(bus.state.mrReader.last.outcome, 'lose');
  const [m] = matches.review().matches;
  assert.deepEqual([m.outcome, m.mrBefore, m.mr, m.from], ['lose', null, 1470, 'result']);
  // キャラがわかったあとの試合。使用キャラにも入り、前の MR もわかる
  r.seeVs({ left: 'リリー', right: 'ケン' });
  clock += 60000;
  ocr.text = '1462MR';
  for (let i = 0; i < 5; i++) {
    clock += 250;
    await cap.onFrame(f);
  }
  assert.equal(config.settings.mr.character, 'リリー');
  const n = matches.review().matches[1];
  assert.deepEqual([n.outcome, n.mrBefore, n.mr, n.me, n.opp], ['lose', 1470, 1462, 'リリー', 'ケン']);
  // ランクマッチ以外の対人戦は、別に数えるだけ。MR も試合の記録も変えない
  r.addOther({ outcome: 'win' });
  assert.deepEqual([config.settings.mr.otherWins, config.settings.mr.wins, config.settings.mr.current], [1, 0, 1462]);
  r.addOther({ outcome: 'lose', kind: 'casual' });
  r.addOther({ outcome: 'win', kind: 'battlehub' });
  assert.deepEqual([config.settings.mr.casualLosses, config.settings.mr.hubWins, config.settings.mr.otherWins, config.settings.mr.wins, config.settings.mr.lastKind], [1, 1, 1, 0, 'hub']);
  assert.deepEqual([bus.state.mrReader.last.from, bus.state.mrReader.last.kind, matches.review().matches.length], ['rounds', 'battlehub', 2]);
  // 種類の画面の背景の模様が、体力の棒の「YOU」のように見えても、種類を見のがさない
  const title = blank();
  paint(title, { x: 208, y: 70, w: 10, h: 20 }, WHITE);
  for (const [a, b] of [[82, 136], [212, 262], [278, 326], [366, 408], [460, 502]]) paint(title, { x: Math.round((a * 4) / 3), y: 812, w: Math.round(((b - a) * 4) / 3), h: 58 }, [100, 145, 225], 1);
  assert.ok(readFight(title), '試合の画面のように見える');
  ocr.text = '';
  for (let i = 0; i < 4; i++) {
    clock += 250;
    await cap.onFrame(title);
  }
  assert.equal(r.rounds.kinds.of(clock / 1000), 'battlehub');
  // 次の試合の画面で、もう少し進んだ値だったら、前の試合の記録を直す(手で直した印はつけない)
  r.apply({ mr: 1460, outcome: null, restart: false, from: 'hud', fix: true });
  const fixed = matches.review().matches;
  assert.deepEqual([fixed.length, fixed[1].mr, fixed[1].byHand, config.settings.mr.current], [2, 1460, undefined, 1460]);
  assert.ok(!cap.stopped, '自分で書きこんだ設定では止まらない');
  config.update({ mr: { auto: false } });
  assert.ok(cap.stopped && ocr.closed);
  assert.equal(bus.state.mrReader.status, 'off');
  cap = null;
  config.update({ mr: { auto: true, capture: 'screen' } });
  await waitFor(() => cap);
  assert.equal(cap.mode, 'screen');
  cap.onEnd('画面を撮るのが止まりました');
  assert.equal(bus.state.mrReader.status, 'error');
});
