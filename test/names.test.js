// 相手の名前を隠す。本物の録画は使わず、作った絵で確かめる
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { BOXES, VsLook, hideChoice, hideFilter, isResult, masksIn, planMasks, sideOf, spans, RESULT_RULES, VS_RULES } from '../src/videos/names.js';
import { outsideRounds } from '../src/videos/editor.js';
import { Pairing } from '../src/game/mr/pairing.js';
import { MatchLog } from '../src/game/matches.js';
import { Timelines } from '../src/game/scenes/timeline.js';
import { PLACES } from '../src/game/scenes/health.js';

process.env.HUB_QUIET = '1';

// 下の帯(1440×112、600 行目から)の絵
const W = 1440;
const TOP = 600;
const band = (fill = [40, 40, 40]) => {
  const f = Buffer.alloc(W * 112 * 3);
  for (let i = 0; i < f.length; i += 3) f.set(fill, i);
  return f;
};
const paint = (f, { x, y, w, h }, color) => {
  for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) f.set(color, ((j - TOP) * W + i) * 3);
};
// 「勝率」の棒: 上と下に細い明るい線、中は塗ってある
function gauge(line, fill) {
  const f = band();
  paint(f, { x: 578, y: 691, w: 284, h: 12 }, fill);
  paint(f, { x: 578, y: 691, w: 284, h: 1 }, line);
  paint(f, { x: 578, y: 701, w: 284, h: 1 }, line);
  return f;
}

test('リザルト画面: 「勝率」の棒のふちの細い線で見つける。赤でも青でもよく、明るいだけの所や線のない所では見つけない', () => {
  assert.equal(isResult(gauge([255, 200, 240], [172, 20, 88])), true, '赤(左が勝っている)');
  assert.equal(isResult(gauge([160, 165, 205], [50, 62, 145])), true, '青(右が勝っている)');
  assert.equal(isResult(band()), false);
  assert.equal(isResult(band([250, 250, 250])), false, '真っ白');
  const one = band();
  paint(one, { x: 578, y: 691, w: 284, h: 1 }, [255, 255, 255]);
  assert.equal(isResult(one), false, '線が1本だけ');
});

test('VS の画面: 両側のキャラの名前が、動かない白い字として4枚続いたときだけ', () => {
  const frame = (sides, seed) => {
    const f = band();
    for (let i = 0; i < f.length; i++) f[i] = (i * 7 + seed * 131) % 256 > 200 ? 220 : 30; // 動く背景
    for (const s of sides) paint(f, s === 'left' ? { x: 90, y: 620, w: 120, h: 30 } : { x: 1190, y: 620, w: 120, h: 30 }, [255, 255, 255]);
    return f;
  };
  const both = new VsLook();
  assert.deepEqual([0, 1, 2, 3, 4].map((n) => both.see(frame(['left', 'right'], n))), [false, false, false, true, true]);
  const one = new VsLook();
  assert.deepEqual([0, 1, 2, 3, 4].map((n) => one.see(frame(['left'], n))), [false, false, false, false, false]);
});

test('映っていたあいだ: 続いた所をまとめ、短すぎるものは捨て、前後に余裕をつける', () => {
  const hits = [10, 10.2, 10.4, 30, 50, 50.2, 50.4, 50.6, 50.8];
  assert.deepEqual(spans(hits, RESULT_RULES).map((s) => s.map((v) => +v.toFixed(1))), [[9.6, 11], [49.6, 51.4]]);
  assert.deepEqual(spans(hits, VS_RULES), [], '2秒続かなければ VS の画面とみなさない');
  const long = Array.from({ length: 12 }, (_, i) => 70 + i * 0.2);
  assert.deepEqual(spans(long, VS_RULES).map((s) => s.map((v) => +v.toFixed(1))), [[68.8, 72.8]]);
});

const round = (side, from) => ({ side, from, to: from + 30 });
const human = (from, side, extra = {}) => ({ kind: 'ranked', from, to: from + 80, rounds: [round(side, from), round(side, from + 45)], ...extra });

test('自分の側: ラウンドの「YOU」の側がそろえばその側。食い違えばわからない。ラウンドがなければ記録の側', () => {
  assert.equal(sideOf(human(0, 'right')), 'right');
  assert.equal(sideOf({ rounds: [round('left', 0), round('right', 40)], side: 'left' }), null);
  assert.equal(sideOf({ rounds: [], side: 'left' }), 'left');
  assert.equal(sideOf({ side: 'up' }), null);
});

test('隠す所: 相手の側だけ。試合中はリザルト画面まで、リザルトと VS の画面は見つけた所。CPU 戦は隠さず、側がわからなければ両方', () => {
  const list = [
    human(100, 'right'), // 相手は左
    human(300, 'left'), // 相手は右。リザルト画面が見つからない
    human(500, 'left', { kind: 'cpu' }),
    { kind: 'ranked', from: 700, to: 780, rounds: [round('left', 700), round('right', 740)] }, // 側がわからない
  ];
  const { masks, report } = planMasks(list, { result: [[183, 186]], vs: [[285, 290], [140, 143]] }, { kept: [[98, 400], [690, 800]] });
  const of = (box) => masks.filter((m) => m.box === box).map(({ side, from, to, guess }) => [side, from, +to.toFixed(1), Boolean(guess)]);
  assert.deepEqual(of('hud'), [['left', 98, 183.4, false], ['right', 298, 395, false], ['left', 698, 795, false], ['right', 698, 795, false]], 'リザルト画面が見つからなければ、それを待つあいだは体力の棒の名前も隠す(K.O. のまま画面が止まることがある)');
  assert.deepEqual(of('result'), [['left', 183, 186, false], ['right', 382.5, 395, true], ['left', 782.5, 795, true], ['right', 782.5, 795, true]]);
  assert.deepEqual(of('vs'), [['right', 285, 290, false], ['left', 675, 698, true], ['right', 675, 698, true]], 'VS の画面は、次の試合の相手の側。試合の途中のものは見まちがい。新しい相手の前に見つからなければ、念のため');
  assert.deepEqual([of('hudNote'), of('hudClub'), of('vsNote'), of('vsClub')], [of('hud'), of('hud'), of('vs'), of('vs')], '称号かコメントの文と、クラブ名も、同じあいだ隠す');
  assert.deepEqual(report, { matches: 3, unknownSide: 1, results: 1, guessed: 2, vs: 1, vsGuessed: 1 });
  // 試合がすぐに始まらなかった VS の画面(相手が抜けて組み直した)は、両方
  assert.deepEqual(planMasks([human(100, 'right'), human(300, 'left')], { result: [], vs: [[260, 265], [284, 289]] }).masks.filter((m) => m.box === 'vs' && !m.guess).map((m) => [m.from, m.side]), [[260, 'left'], [260, 'right'], [284, 'right']]);
  // 決着のすぐあとの VS は見まちがい
  assert.deepEqual(planMasks([human(100, 'right'), human(300, 'left')], { result: [], vs: [[182, 185]] }).masks.filter((m) => m.box === 'vs' && !m.guess), []);
  // 残す所に入っていなければ、念のためにも隠さない(数えない)
  assert.equal(planMasks([human(100, 'right')], { result: [], vs: [] }, { kept: [[98, 182]] }).report.guessed, 0);
});

test('隠す部分: 選んだものだけを隠す。名前を選ばなければ、リザルト画面は数えない', () => {
  const list = [human(100, 'right'), human(300, 'left')];
  const seen = { result: [[183, 186]], vs: [[285, 290]] };
  const boxes = (parts) => [...new Set(planMasks(list, seen, { parts }).masks.map((m) => m.box))].sort();
  assert.deepEqual(boxes(['name']), ['hud', 'result', 'vs']);
  assert.deepEqual(boxes(['comment']), ['hudNote', 'vsNote']);
  assert.deepEqual(boxes(['club']), ['hudClub', 'vsClub']);
  assert.deepEqual(boxes([]), []);
  const { report } = planMasks(list, seen, { parts: ['club'] });
  assert.deepEqual([report.matches, report.results, report.guessed, report.vs], [2, 0, 0, 1]);
  // VS の画面の札の3行は、重ならない(1つだけ外したときに、となりの行が隠れないように)
  for (const side of ['left', 'right']) {
    const rows = ['vs', 'vsClub', 'vsNote'].map((b) => BOXES[b][side]);
    assert.ok(rows[0].y + rows[0].h <= rows[1].y && rows[1].y + rows[1].h <= rows[2].y);
  }
});

test('選び方: はっきり外したものだけを隠さない。知らない隠し方はモザイク', () => {
  assert.deepEqual(hideChoice(undefined), { parts: ['name', 'comment', 'club'], style: 'mosaic' });
  assert.deepEqual(hideChoice({ hide: { name: true, comment: false, club: true }, hideStyle: 'black' }), { parts: ['name', 'club'], style: 'black' });
  assert.deepEqual(hideChoice({ hide: { name: false, comment: false, club: false }, hideStyle: 'x' }), { parts: [], style: 'mosaic' });
});

test('残す所ごと: 部分の動画の中の秒に直す', () => {
  const masks = [{ box: 'hud', side: 'left', from: 10, to: 30 }, { box: 'vs', side: 'right', from: 40, to: 45 }];
  assert.deepEqual(masksIn(masks, [20, 42]), [{ box: 'hud', side: 'left', from: 0, to: 10 }, { box: 'vs', side: 'right', from: 20, to: 22 }]);
  assert.deepEqual(masksIn(masks, [31, 39]), []);
  assert.deepEqual(outsideRounds([[0, 100], [150, 200]], [human(10, 'left')]), [[0, 10], [40, 55], [85, 100], [150, 200]]);
});

test('隠し方: モザイクは切り抜いて小さくし、粗く戻して重ねる。場所はゲームの画面の大きさに合わせる', () => {
  assert.equal(hideFilter([], { place: PLACES[0], info: { width: 1920, height: 1080 } }), '');
  const f = hideFilter([{ box: 'hud', side: 'right', from: 0, to: 5 }, { box: 'hud', side: 'right', from: 8, to: 9 }], { place: PLACES[0], info: { width: 1920, height: 1080 } });
  assert.equal(f, "split=2[b0][f0];[f0]crop=236:32:1082:100,scale=15:2:flags=area,scale=236:32:flags=neighbor[k0];[b0][k0]overlay=x=1082:y=100:enable='between(t,0.00,5.00)+between(t,8.00,9.00)'");
  const two = [{ box: 'hud', side: 'right', from: 0, to: 5 }, { box: 'hudNote', side: 'right', from: 0, to: 5 }];
  const opts = { place: PLACES[0], info: { width: 1920, height: 1080 } };
  assert.equal(hideFilter(two, { ...opts, style: 'black' }), "drawbox=x=1082:y=100:w=236:h=32:color=black:t=fill:enable='between(t,0.00,5.00)',drawbox=x=1044:y=30:w=184:h=38:color=black:t=fill:enable='between(t,0.00,5.00)'");
  assert.equal(hideFilter(two, { ...opts, style: 'blur' }), hideFilter(two, opts).replaceAll('neighbor', 'neighbor,gblur=sigma=8'), 'ぼかしは、モザイクにしてからなめらかにする');
  const full = hideFilter([{ box: 'result', side: 'left', from: 0, to: 1 }], { place: PLACES[1], info: { width: 1280, height: 720 } });
  assert.match(full, /crop=280:44:12:565,/, '1280×720 の画面いっぱいなら、そのぶん小さく');
});

let ffmpeg = true;
try {
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
} catch {
  ffmpeg = false;
}
test('隠し方: 本物の ffmpeg で、名前の場所だけが変わり、ほかは変わらない', { skip: !ffmpeg && 'ffmpeg がないので飛ばす' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-names-'));
  try {
    const info = { width: 1920, height: 1080 };
    const run = (vf) => execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:d=1:r=10', '-frames:v', '1', ...(vf ? ['-vf', vf] : []), '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1e8 });
    const before = run('');
    const after = run(hideFilter([{ box: 'result', side: 'right', from: 0, to: 5 }], { place: PLACES[0], info }));
    const px = (buf, x, y) => buf.subarray((y * 1920 + x) * 3, (y * 1920 + x) * 3 + 3).join();
    const b = BOXES.result.right;
    const x = 24 + b.x;
    const y = 24 + b.y;
    const masks = [{ box: 'result', side: 'right', from: 0, to: 5 }];
    const black = run(hideFilter(masks, { place: PLACES[0], info, style: 'black' }));
    const blur = run(hideFilter(masks, { place: PLACES[0], info, style: 'blur' }));
    const later = run(hideFilter([{ ...masks[0], from: 3 }], { place: PLACES[0], info, style: 'black' }));
    // 中は 16 ドットのかたまりで同じ色。外は元のまま
    let same = 0;
    for (let i = 0; i < 15; i++) if (px(after, x + 1 + i, y + 1) === px(after, x + 1, y + 1)) same++;
    assert.equal(same, 15);
    assert.notEqual(Buffer.compare(before.subarray((y * 1920 + x) * 3, (y * 1920 + x + 300) * 3), after.subarray((y * 1920 + x) * 3, (y * 1920 + x + 300) * 3)), 0);
    for (const [ox, oy] of [[x - 2, y + 10], [x + 10, y - 2], [100, 100], [1900, 1000]]) for (const img of [after, black, blur]) assert.equal(px(img, ox, oy), px(before, ox, oy));
    for (const [ix, iy] of [[x + 2, y + 2], [x + 150, y + 25], [x + 312, y + 47]]) assert.ok(Math.max(...px(black, ix, iy).split(',')) <= 2, '黒');
    // ぼかしは、となりの点との差が小さい(字のふちが残らない)
    let step = 0;
    for (let i = 1; i < 300; i++) for (let c = 0; c < 3; c++) step = Math.max(step, Math.abs(blur[((y + 20) * 1920 + x + i) * 3 + c] - blur[((y + 20) * 1920 + x + i - 1) * 3 + c]));
    assert.ok(step < 40, `となりとの差 ${step}`);
    assert.equal(px(later, x + 150, y + 25), px(before, x + 150, y + 25), '時間の外では隠さない');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('記録: 画面で見えた自分の側を残す。キャラから決めた側は残さない', () => {
  const p = new Pairing();
  p.seeVs({ left: 'リリー', right: 'ケン' });
  assert.equal(p.seeSide('left'), 'リリー');
  assert.deepEqual(p.finish('win', 'result'), { me: 'リリー', opp: 'ケン', side: 'left' });
  const q = new Pairing();
  q.seeVs({ left: 'ケン', right: 'リリー' });
  assert.deepEqual(q.finish('win', 'result', 'リリー'), { me: 'リリー', opp: 'ケン', side: null });
  const log = new MatchLog({ dir: null });
  assert.equal(log.add({ outcome: 'win', side: 'right' }).side, 'right');
  assert.equal(log.add({ outcome: 'win', side: 'up' }).side, null);
  assert.equal(log.add({ outcome: 'lose' }).side, null);
});

test('試合の一覧: 自分の側は、ラウンドの側がそろっていればそれ、なければ記録の側', () => {
  const matches = new MatchLog({ dir: null, now: () => Date.parse('2026-12-27T14:10:00Z') });
  const started = Date.parse('2026-12-27T14:00:00Z');
  matches.add({ outcome: 'win', side: 'right', time: new Date(started + 125000) });
  matches.add({ outcome: 'win', side: 'left', time: new Date(started + 305000) });
  const t = new Timelines({ config: { settings: { analysis: {} } }, matches });
  const timeline = { version: 8, ranked: false, matches: [
    { kind: 'other', from: 50, to: 120, outcome: 'win', rounds: [round('left', 50), round('right', 90)] },
    { kind: 'other', from: 230, to: 300, outcome: 'win', rounds: [round('left', 230), round('left', 270)] },
  ] };
  const out = t.withLog({ started, info: { duration: 600 }, day: '2026-12-27' }, timeline).matches;
  assert.deepEqual(out.map((m) => m.side), ['right', 'left']);
});
