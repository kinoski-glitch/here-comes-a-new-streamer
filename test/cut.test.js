// 待ち時間を切った動画: 切る所の決め方(迷ったら残す)、声の記録、作っているあいだの待ち方
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { execFileSync, spawnSync } from 'node:child_process';
import { planCut, captions, chapterFile, voiceAt, joinsOf } from '../src/videos/cut.js';
import { Editor, FOLDER, layoutParts } from '../src/videos/editor.js';
import { VideoStore } from '../src/videos/store.js';
import { VoiceLog, parseVoice } from '../src/pc/voice.js';
import { Bus } from '../src/bus.js';
import { DEFAULTS } from '../src/config.js';
import { waitFor } from './helpers/wait.js';

process.env.HUB_QUIET = '1';
let dir;
let bus;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-cut-'));
  bus = new Bus();
});
afterEach(() => {
  bus.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const match = (from, to, extra = {}) => ({ kind: 'ranked', from, to, me: 'リリー', opp: 'ケン', outcome: 'win', mrBefore: 1478, mr: 1487, ...extra });
const quiet = (duration, change = {}) => Array.from({ length: duration + 1 }, (_, s) => ({ at: s + 0.4, mic: -62, call: -100, ...(change[s] || {}) }));
const matches = [match(50, 120), match(200, 300), match(400, 480)];

test('切る所: 声がなければ、試合の前2秒・後5秒だけを残し、時刻を直す', () => {
  const p = planCut({ duration: 600, matches, rows: quiet(600) });
  assert.deepEqual(p.keep, [[48, 125], [198, 305], [398, 485]]);
  assert.equal(p.length, 271);
  assert.deepEqual(p.matches.map((m) => [m.from, m.to]), [[2, 72], [79, 179], [186, 266]]);
  assert.deepEqual([p.voiceSec, p.unknownSec, p.noisy], [0, 0, false]);
});

test('切る所: 通話か独り言のある所は、前後2秒ずつ余分に残す', () => {
  const p = planCut({ duration: 600, matches, rows: quiet(600, { 150: { call: -30 }, 350: { mic: -28 } }) });
  const kept = (s) => p.keep.some(([a, b]) => s >= a && s <= b);
  for (const s of [147.5, 150, 153, 347.5, 350, 353]) assert.ok(kept(s), `${s} 秒`);
  for (const s of [135, 165, 340, 365, 550]) assert.ok(!kept(s), `${s} 秒`);
});

test('切る所: 待ち時間のチャットの読み上げも残す', () => {
  const p = planCut({ duration: 600, matches, rows: quiet(600, { 350: { tts: true } }) });
  assert.ok(p.keep.some(([a, b]) => a <= 348 && b >= 352 && b < 360));
});

test('切る所: 記録のない所は残す。記録がまったくなければ、「声は入っていない」と答えたときだけ切る', () => {
  const gap = quiet(600).filter((r) => r.at < 310 || r.at > 380);
  const p = planCut({ duration: 600, matches, rows: gap });
  assert.ok(p.unknownSec > 65);
  assert.ok(p.keep.some(([a, b]) => a <= 312 && b >= 378));
  assert.deepEqual(planCut({ duration: 600, matches, rows: [] }).keep, [[0, 600]]);
  assert.equal(planCut({ duration: 600, matches, rows: [], noVoice: true }).length, 271);
  const said = planCut({ duration: 600, matches, rows: gap.concat({ at: 345, mic: -100, call: -20 }), noVoice: true });
  assert.ok(said.keep.some(([a, b]) => a <= 343 && b >= 347) && said.length < 290, '「入っていない」と答えても、記録にある声は残す');
  assert.throws(() => planCut({ duration: 600, matches: [] }), /試合がありません/);
});

test('切る所: 録画の始まりと終わりの、記録の遅れの数秒は、となりが静かなら切る。声があれば残す', () => {
  const late = (change) => planCut({ duration: 600, matches, rows: quiet(600, change).filter((r) => r.at > 4 && r.at < 597) });
  assert.deepEqual(late().keep, [[48, 125], [198, 305], [398, 485]]);
  assert.equal(late({ 4: { mic: -20 } }).keep[0][0], 0);
  assert.equal(planCut({ duration: 600, matches, rows: quiet(600).filter((r) => r.at > 20) }).keep[0][0], 0, '長く記録がなければ残す');
});

test('切る所: いつも大きな音の入っているマイクでは、声を見分けられないので切らない', () => {
  const v = voiceAt(quiet(100).map((r) => ({ ...r, mic: -30 })), 100);
  assert.equal(v.noisy, true);
  assert.ok(v.seconds.every((s) => s === 'unknown'));
  assert.ok(voiceAt(quiet(100).map((r) => ({ ...r, mic: -100 })), 100).seconds.slice(0, 99).every((s) => s === 'quiet'), '切ってあるマイクは音なし');
});

test('文字とチャプター: 相手の名前は入らず、次の試合の文字と重ならない', () => {
  const near = [match(10, 60), match(66, 100, { kind: 'cpu', outcome: 'lose', mrBefore: null, mr: null })];
  const c = captions(near, [8, 105]);
  assert.deepEqual(c.map((x) => x.text), ['1試合目　リリー 対 ケン', '○ 勝ち　MR 1478 → 1487', '2試合目　練習(CPU 戦)', '× 負け']);
  assert.ok(c[1].to <= c[2].from);
  assert.match(chapterFile(near, 97), /^;FFMETADATA1\n\[CHAPTER\]\nTIMEBASE=1\/1000\nSTART=0\nEND=66000\ntitle=1\. リリー 対 ケン\n/);
});

// ---------------- 声の記録 ----------------

test('声の記録: 録画のあいだだけ動き、切ってあるマイクは音なしで残す。声そのものは残さない', async () => {
  const children = [];
  const meter = (apps) => {
    const child = Object.assign(new EventEmitter(), { apps, stdout: new EventEmitter(), kill: () => (child.killed = true) });
    children.push(child);
    return child;
  };
  let now = Date.parse('2026-12-29T12:00:00');
  const v = new VoiceLog({ config: { settings: DEFAULTS }, bus, dir: path.join(dir, 'voice'), meter, now: () => now, restartMs: 5 });
  v.start();
  assert.equal(children.length, 0);
  bus.setState({ recording: true });
  assert.deepEqual(children[0].apps, ['Discord.exe', 'LINE.exe']);
  const say = (line) => (children.at(-1).stdout.emit('data', Buffer.from(line)), (now += 1000));
  say('-60,-100\r\n');
  say('-20,-');
  say('35\r\nへんな行\r\n');
  bus.setState({ micMuted: true });
  say('-20,-100\r\n');
  bus.setState({ micMuted: false });
  children[0].emit('close', 1); // 途中で止まっても、もう一度始める
  await waitFor(() => children.length === 2);
  bus.setState({ recording: false });
  assert.ok(children[1].killed);
  const start = Date.parse('2026-12-29T12:00:00');
  assert.deepEqual(v.load(start, start + 60000).map((r) => [r.mic, r.call]), [[-60, -100], [-20, -35], [-100, -100]]);
  assert.match(fs.readFileSync(path.join(dir, 'voice', '2026-12-29.csv'), 'utf8'), /^(\d+,-\d+,-\d+,0\n){3}$/);
  assert.deepEqual(v.load(start + 60000, start + 90000), []);
  assert.deepEqual(parseVoice('a\n1,2\n5,-3,-4,1\n'), [{ time: 5, mic: -3, call: -4, tts: true }]);
  v.close();
});

test('声の記録: 配信ハブの読み上げは、流した時間だけ印を付ける。飛ばしたらそこまで', () => {
  let now = Date.parse('2026-12-29T12:00:00');
  const start = now;
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), kill() {} });
  const v = new VoiceLog({ config: { settings: DEFAULTS }, bus, dir: null, meter: () => child, now: () => now });
  v.start();
  bus.setState({ recording: true });
  const second = () => (now += 1000, child.stdout.emit('data', '-60,-100\n'));
  second();
  now += 200;
  bus.publish('tts', { id: 'a', url: '', text: 'こんにちは', durationMs: 2500 });
  now -= 200;
  for (let i = 0; i < 5; i++) second();
  bus.publish('tts', { id: 'b', url: '', text: '長い文', durationMs: 60000 });
  second();
  bus.publish('tts-skip', {});
  for (let i = 0; i < 3; i++) second();
  assert.deepEqual(v.load(start, now).map((r) => Number(r.tts)), [0, 1, 1, 1, 0, 0, 1, 1, 0, 0]);
  v.close();
  bus.publish('tts', { durationMs: 1000 });
  assert.equal(v.spoken.length, 0, '閉じたあとは聞かない');
});

// ---------------- 作る ----------------

const plan = () => planCut({ duration: 600, matches, rows: quiet(600) });
const rec = () => {
  const file = path.join(dir, 'a.mkv');
  fs.writeFileSync(file, 'x');
  return { file, name: 'a.mkv', startedAt: '2026-12-27T14:00:00.000Z', place: 'hub', info: { width: 1920, height: 1080, duration: 600 } };
};
function makeEditor(tools = {}, busy = async () => '') {
  const store = new VideoStore(path.join(dir, 'videos.json'));
  const made = [];
  const e = new Editor({
    config: { settings: DEFAULTS }, bus, store, busy, checkMs: 5,
    tools: {
      findFont: () => 'f.ttc', pickEncoder: async () => [], freeBytes: () => 1e15,
      scanScreens: async () => ({ result: [], vs: [] }), makeCheck: async (_, o) => fs.writeFileSync(o.output, 'jpg'),
      hasAudio: async () => true,
      makePart: async (_, o) => (made.push([o.part.from, o.part.frames / 60]), fs.writeFileSync(o.output, 'p'), fs.writeFileSync(o.sound, 'ss')),
      joinParts: async (_, o) => fs.writeFileSync(o.output, fs.readFileSync(o.list)),
      ...tools,
    },
  });
  return { e, store, made };
}

test('作る: 残す所を順に作ってつなぎ、作りかけを片づける。名前が同じなら番号を付ける', async () => {
  const { e, store, made } = makeEditor();
  const r = rec();
  e.start(r, plan());
  assert.throws(() => e.start(r, plan()), /いま、ほかの動画/);
  await e.running;
  e.start(r, plan());
  await e.running;
  assert.deepEqual(made.slice(0, 3), [[48, 77], [198, 107], [398, 87]]);
  assert.deepEqual(fs.readdirSync(path.join(dir, FOLDER)).sort(), ['a 待ち時間なし (2) 隠した所.jpg', 'a 待ち時間なし (2).mp4', 'a 待ち時間なし 隠した所.jpg', 'a 待ち時間なし.mp4']);
  assert.deepEqual(new VideoStore(store.file).data.edits.map((x) => [x.source, x.length, x.matches[1].from]), [['a.mkv', 271, 79], ['a.mkv', 271, 79]]);
  assert.ok(fs.existsSync(r.file));
});

test('作る: 相手の名前の場所を、ラウンドの外だけ探して、相手の側にモザイクを入れる。切ってあれば入れない', async () => {
  const scanned = [];
  const shots = [];
  const parts = [];
  const tools = {
    scanScreens: async (_, o) => (scanned.push([o.from, o.to]), { result: o.from <= 123 && o.to >= 124 ? [123, 123.2, 123.4] : [], vs: [] }),
    makeCheck: async (_, o) => (shots.push(o.shots.map((x) => [x.at, x.masks.map((m) => m.box + m.side)])), fs.writeFileSync(o.output, 'jpg')),
    makePart: async (_, o) => (parts.push(o.cover), fs.writeFileSync(o.output, 'p'), fs.writeFileSync(o.sound, 's')),
  };
  const sided = [match(50, 120, { rounds: [{ side: 'right', from: 50, to: 80 }, { side: 'right', from: 90, to: 120 }] }), match(200, 300, { kind: 'cpu' }), match(400, 480)];
  const { e, store } = makeEditor(tools);
  e.start(rec(), planCut({ duration: 600, matches: sided, rows: quiet(600) }));
  await e.running;
  assert.deepEqual(scanned, [[48, 50], [80, 90], [120, 125], [198, 200], [300, 305], [398, 400], [480, 485]], 'ラウンドの外だけ');
  assert.match(parts[0], /crop=236:32:170:100,.*enable='between\(t,0\.00,75\.00\)'.*crop=316:50:38:660,.*enable='between\(t,74\.60,76\.00\)'/, '試合中とリザルト画面の、左(相手)の名前');
  assert.equal(parts[1], '', 'CPU 戦は隠さない');
  assert.match(parts[2], /crop=316:50:1134:660,.*enable='between\(t,84\.50,87\.00\)'/, '側がわからない試合は、念のため両方');
  assert.deepEqual(store.data.edits[0].names, { matches: 2, unknownSide: 1, results: 1, guessed: 1, vs: 0, vsGuessed: 0, parts: ['name', 'comment', 'club'], style: 'mosaic' });
  assert.deepEqual(shots[0].map(([at, boxes]) => [+at.toFixed(1), boxes]), [[60, ['hudleft', 'hudNoteleft', 'hudClubleft']], [123.3, ['resultleft']]]);
  assert.ok(fs.existsSync(store.data.edits[0].check));

  const off = makeEditor(tools);
  off.e.config = { settings: { ...DEFAULTS, edit: { hide: { name: false, comment: false, club: false }, hideStyle: 'mosaic' } } };
  parts.length = 0;
  off.e.start(rec(), planCut({ duration: 600, matches: sided, rows: quiet(600) }));
  await off.e.running;
  assert.deepEqual([parts, off.store.data.edits.at(-1).names, off.store.data.edits.at(-1).check], [['', '', ''], null, null]);

  // 選んだ部分だけを、選んだ隠し方で。作り始めたあとに変えても、その動画は変わらない
  const some = makeEditor(tools);
  some.e.config = { settings: { ...DEFAULTS, edit: { hide: { name: false, comment: false, club: true }, hideStyle: 'black' } } };
  parts.length = 0;
  shots.length = 0;
  some.e.start(rec(), planCut({ duration: 600, matches: sided, rows: quiet(600) }));
  some.e.config = { settings: DEFAULTS };
  await some.e.running;
  assert.equal(parts[0], "drawbox=x=36:y=170:w=228:h=38:color=black:t=fill:enable='between(t,0.00,75.00)'");
  const { names } = some.store.data.edits.at(-1);
  assert.deepEqual([names.parts, names.style, names.guessed], [['club'], 'black', 0]);
  assert.deepEqual(shots[0].map(([, boxes]) => boxes), [['hudClubleft']]);
});

test('作る: 配信やゲームが始まったら止めて、終わってからその所をやり直す', async () => {
  let why = '';
  let tries = 0;
  const { e, store } = makeEditor({
    makePart: (_, o, { signal }) => {
      if (++tries !== 2) return void (fs.writeFileSync(o.output, 'p'), fs.writeFileSync(o.sound, 's'));
      why = '配信が終わると続けます';
      return new Promise((_ok, no) => signal.addEventListener('abort', () => no(new Error('中止しました'))));
    },
  }, async () => why);
  e.start(rec(), plan());
  await waitFor(() => e.view().job?.waiting === why && why);
  assert.equal(tries, 2);
  why = '';
  await e.running;
  assert.equal(tries, 4, '止まった所だけをやり直す');
  assert.equal(store.data.edits.length, 1);
});

test('作る: 失敗したら理由を残し、取り消しと作りかけの後片づけができる。関係のないフォルダは消さない', async () => {
  const bad = makeEditor({ makePart: async () => { throw new Error('だめ'); } });
  bad.e.start(rec(), plan());
  await bad.e.running;
  assert.equal(bad.e.view().last.error, 'だめ');
  assert.deepEqual(fs.readdirSync(path.join(dir, FOLDER)), []);
  assert.throws(() => makeEditor({ freeBytes: () => 1 }).e.start(rec(), plan()), /空きが要ります/);

  const slow = makeEditor({ makePart: (_, o, { signal }) => new Promise((_ok, no) => signal.addEventListener('abort', () => no(new Error('中止しました')))) });
  slow.e.start(rec(), plan());
  await waitFor(() => slow.e.view().job?.message.includes('1/3'));
  await slow.e.cancel();
  assert.deepEqual([slow.e.view().job, slow.store.data.edits.length], [null, 0]);

  const left = path.join(dir, FOLDER, '作りかけ-abc');
  const old = path.join(dir, '配信ハブの編集', '作りかけ-abc'); // 名前が決まる前のフォルダ
  const other = path.join(dir, 'たいせつ');
  for (const d of [left, old, other]) fs.mkdirSync(d, { recursive: true });
  for (const d of [left, old, other]) {
    slow.store.data.making = d;
    slow.e.cleanUp();
  }
  assert.deepEqual([fs.existsSync(left), fs.existsSync(old), fs.existsSync(other)], [false, false, true]);
});

let ready = true;
try {
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
  new Editor({ store: {} }).tools.findFont();
} catch {
  ready = false;
}
test('作る: 本物の ffmpeg で、長さとチャプターが合い、音と映像がずれない', { skip: !ready && 'ffmpeg か日本語のフォントがないので飛ばす' }, async () => {
  const file = path.join(dir, "it's 録画.mkv");
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=640x360:r=60:d=60', '-f', 'lavfi', '-i', 'sine=d=60', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', file]);
  const p = planCut({ duration: 60, matches: [match(10, 14), match(30, 34), match(48, 52)], noVoice: true });
  const store = new VideoStore(null);
  const e = new Editor({ config: { settings: DEFAULTS }, bus, store, busy: async () => '' });
  e.start({ file, name: path.basename(file), startedAt: '', place: 'full', info: { width: 640, height: 360, duration: 60 } }, p);
  await e.running;
  assert.equal(e.last, null);
  const j = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_chapters', '-show_streams', '-of', 'json', store.data.edits[0].file]).toString());
  assert.equal(p.length, 36, '終わりの3秒は短いので切らない');
  for (const s of j.streams.filter((x) => x.codec_type !== 'data')) assert.ok(Math.abs(Number(s.duration) - 36) < 0.1, `${s.codec_type} ${s.duration}`);
  assert.deepEqual(j.chapters.map((c) => [Number(c.start_time), c.tags.title]), [[0, '1. リリー 対 ケン'], [13, '2. リリー 対 ケン'], [24, '3. リリー 対 ケン']]);
});

// ---------------- つなぎ目 ----------------

test('つなぎ目: 声がなければ 0.25 秒ずつ重ね、前の終わりに声があれば L カット、次の始まりにあれば J カット', () => {
  const p = planCut({ duration: 600, matches, rows: quiet(600, { 150: { call: -30 }, 330: { mic: -28 } }) });
  // 150 秒と 330 秒の声は、試合のあいだに、前後2秒ずつ付けて残る
  assert.deepEqual(p.keep, [[48, 125], [147, 153], [198, 305], [327, 333], [398, 485]]);
  assert.deepEqual(p.joins, [
    { kind: 'J', before: 1, after: 0.25 }, // 次(声)の始まりに声がある: 次の声を先に出す
    { kind: 'L', before: 0.25, after: 1 }, // 前(声)の終わりに声がある: 前の声を残す
    { kind: 'J', before: 1, after: 0.25 },
    { kind: 'L', before: 0.25, after: 1 },
  ]);
  const plain = planCut({ duration: 600, matches, rows: quiet(600) });
  assert.deepEqual(plain.joins, [{ kind: 'cross', before: 0.25, after: 0.25 }, { kind: 'cross', before: 0.25, after: 0.25 }]);
});

test('つなぎ目: 両方に声があれば長めに重ね、わからない所は印がなければ声とみなす。長さは自動で縮める', () => {
  const sec = (n, marks) => Array.from({ length: n }, (_, s) => marks[s] || 'quiet');
  assert.deepEqual(joinsOf([[0, 10], [20, 30]], sec(30, { 8: 'voice', 21: 'voice' })), [{ kind: 'both', before: 0.75, after: 0.75 }]);
  const unknown = sec(30, { 9: 'unknown' });
  assert.equal(joinsOf([[0, 10], [20, 30]], unknown)[0].kind, 'L');
  assert.equal(joinsOf([[0, 10], [20, 30]], unknown, { noVoice: true })[0].kind, 'cross', '「声は入っていない」の印があれば、わからない所は声としない');
  assert.deepEqual(joinsOf([[0, 0.3], [5, 5.4]], sec(6, {})), [{ kind: 'cross', before: 0.15, after: 0.2 }], '残す所の半分まで');
  assert.deepEqual(joinsOf([[0, 10], [10.8, 20]], sec(21, { 9: 'voice', 11: 'voice' })), [{ kind: 'both', before: 0.4, after: 0.4 }], '切り捨てる所の長さまで');
  assert.deepEqual(joinsOf([[0, 10], [11, 20]], sec(21, { 9: 'voice' }), { duration: 10.5 }), [{ kind: 'L', before: 0.25, after: 0.5 }], '録画の終わりよりうしろは使わない');
});

test('つなぎ目の段取り: 映像はコマ、音はサンプルで決め、2本の列で重ならず、始まりはチャプターから半コマ以内', () => {
  const keep = [[3.3, 10.01], [20.123, 33.3], [40, 41], [55.5, 70.777], [80, 90]];
  const joins = [{ kind: 'L', before: 0.25, after: 1 }, { kind: 'J', before: 0.5, after: 0.25 }, { kind: 'cross', before: 0.25, after: 0.25 }, { kind: 'both', before: 0.75, after: 0.75 }];
  const { parts, samples, frames } = layoutParts({ keep, joins });
  const length = keep.reduce((s, [a, b]) => s + b - a, 0);
  assert.equal(frames, Math.round(length * 60));
  assert.equal(samples, frames * 800);
  let start = 0;
  let frame = 0;
  for (const [k, p] of parts.entries()) {
    assert.ok(Math.abs(frame / 60 - start) <= 1 / 120 + 1e-9, `${k} の始まり`);
    assert.equal(p.at, frame * 800 - p.pre, '音は、映像の始まりより前に重ねるぶんだけ早く始まる');
    assert.equal(p.samples, p.frames * 800 + p.pre + p.post);
    assert.ok(p.fadeIn + p.fadeOut <= p.samples);
    if (k > 0) {
      const prev = parts[k - 1];
      assert.equal(prev.at + prev.samples - prev.fadeOut, p.at, '前の音が小さくなり始める所で、次の音が始まる');
      assert.equal(prev.fadeOut, p.fadeIn, '入れ替えの長さは同じ');
      assert.deepEqual([prev.curveOut, p.curveIn], ['qsin', 'qsin']);
    }
    if (k > 1) assert.ok(parts[k - 2].at + parts[k - 2].samples <= p.at, '同じ列の前の音とは重ならない');
    start += keep[k][1] - keep[k][0];
    frame += p.frames;
  }
  assert.deepEqual([parts[0].pre, parts[0].curveIn, parts[0].fadeIn, parts.at(-1).post, parts.at(-1).curveOut], [0, 'tri', 12000, 0, 'tri']);
  assert.deepEqual([parts[1].pre, parts[0].post], [12000, 48000], 'L カット: 前の音を1秒残す');
  assert.equal(parts.at(-1).at + parts.at(-1).samples, samples, '最後の音で、ちょうど終わる');
  assert.deepEqual(parts.map((p) => p.lane), [0, 1, 0, 1, 0]);
});

test('作る: 音を2本の列に、あいだを無音で埋めて置き、映像は長さを書いてつなぐ', async () => {
  const sounds = [];
  let joined;
  const { e } = makeEditor({
    makePart: async (_, o) => {
      fs.writeFileSync(o.output, 'p');
      const buf = Buffer.alloc(o.part.samples * 4, sounds.length + 1);
      sounds.push(o.part);
      fs.writeFileSync(o.sound, buf);
    },
    joinParts: async (_, o) => {
      joined = { ...o, list: fs.readFileSync(o.list, 'utf8'), lanes: o.lanes.map((f) => fs.readFileSync(f)) };
      fs.writeFileSync(o.output, 'v');
    },
  });
  const p = plan();
  e.start(rec(), p);
  await e.running;
  assert.equal(e.last, null);
  assert.equal(sounds.length, 3);
  assert.match(joined.list, /^file '0\.mkv'\nduration 77\.000000\nfile '1\.mkv'\nduration 107\.000000\n/);
  assert.equal(joined.samples, 271 * 48000);
  const [a, b] = joined.lanes;
  const at = (lane, sample) => lane[sample * 4];
  // 列 A: 1つ目、無音、3つ目 / 列 B: 無音、2つ目
  assert.equal(a.length, (sounds[2].at + sounds[2].samples) * 4);
  assert.deepEqual([at(a, 0), at(a, sounds[0].samples - 1), at(a, sounds[0].samples), at(a, sounds[2].at - 1), at(a, sounds[2].at)], [1, 1, 0, 0, 3]);
  assert.deepEqual([at(b, sounds[1].at - 1), at(b, sounds[1].at), b.length], [0, 2, (sounds[1].at + sounds[1].samples) * 4]);
  assert.equal(sounds[1].at, 77 * 48000 - 12000, '次の音は 0.25 秒前から');
  assert.ok(!fs.readdirSync(path.join(dir, FOLDER)).some((n) => n.startsWith('作りかけ')), '作りかけは消す');
});

test('作る: 本物の ffmpeg で、つなぎ目を何度越えても音と映像がずれず、音は途切れない', { skip: !ready && 'ffmpeg か日本語のフォントがないので飛ばす' }, async () => {
  // 毎秒 x.5 秒に、白い1コマと、30 ミリ秒のピッという音。あいだは小さなザーッという音
  const file = path.join(dir, 'しるし.mkv');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=60:d=120,format=yuv420p,geq=lum=\'if(eq(mod(N,60),30),235,16)\':cb=128:cr=128',
    '-f', 'lavfi', '-i', 'aevalsrc=\'0.02*(random(0)-0.5)+if(between(mod(t,1),0.5,0.53),0.8*sin(2*PI*1000*t),0)\':s=48000:d=120',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '600', '-c:a', 'aac', '-b:a', '256k', file]);
  const ms = [match(10, 14), match(30, 34), match(50, 54), match(70, 74), match(90, 94), match(108, 112)];
  const p = planCut({ duration: 120, matches: ms, rows: quiet(120, { 21: { mic: -28 }, 46: { mic: -28 } }) });
  assert.deepEqual(p.joins.map((j) => j.kind), ['L', 'J', 'cross', 'cross', 'cross']);
  const store = new VideoStore(null);
  const e = new Editor({ config: { settings: DEFAULTS }, bus, store, busy: async () => '' });
  e.start({ file, name: path.basename(file), startedAt: '', place: 'full', info: { width: 320, height: 180, duration: 120 } }, p);
  await e.running;
  assert.equal(e.last, null);
  const out = store.data.edits[0].file;
  const { frames, samples } = layoutParts(p);
  const j = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-show_streams', '-of', 'json', out]).toString());
  assert.equal(Number(j.streams.find((s) => s.codec_type === 'video').nb_read_frames), frames, 'コマ数');
  assert.ok(Math.abs(Number(j.streams.find((s) => s.codec_type === 'audio').duration) - samples / 48000) < 0.03, '音の長さ');
  // 白いコマと、ピッという音の始まりを読む
  const run = spawnSync('ffmpeg', ['-v', 'info', '-i', out, '-filter_complex', '[0:v]signalstats,metadata=print:key=lavfi.signalstats.YAVG[v];[0:a]silencedetect=n=-20dB:d=0.01[a]', '-map', '[v]', '-map', '[a]', '-f', 'null', '-'], { encoding: 'utf8', maxBuffer: 256 * 1024 ** 2 });
  const flashes = [];
  let pts = null;
  for (const line of run.stderr.split('\n')) {
    const t = line.match(/pts_time:([\d.]+)/);
    if (t) pts = Number(t[1]);
    const y = line.match(/YAVG=([\d.]+)/);
    if (y && Number(y[1]) > 100) flashes.push(pts);
  }
  const beeps = [...run.stderr.matchAll(/silence_end: ([\d.]+)/g)].map((m) => Number(m[1]));
  // 残す所の中で、端から 0.4 秒より内側のしるしは、全部、思ったコマに出て、音とずれない
  const want = [];
  let start = 0;
  for (const [a, b] of p.keep) {
    for (let t = Math.ceil(a - 0.5) + 0.5; t < b; t++) if (t > a + 0.4 && t < b - 0.4) want.push(start + t - a);
    start += b - a;
  }
  const near = (list, t, d) => list.filter((x) => Math.abs(x - t) <= d);
  for (const t of want) {
    const [v] = near(flashes, t, 1 / 120 + 0.001);
    assert.ok(v !== undefined, `${t.toFixed(3)} 秒の白いコマ`);
    assert.equal(near(beeps, v, 0.003).length, 1, `${v.toFixed(3)} 秒の白いコマと音(近い音: ${near(beeps, v, 0.1).map((x) => x.toFixed(4))})`);
  }
  assert.equal(flashes.filter((v) => want.some((t) => Math.abs(v - t) < 0.02)).length, want.length);
  assert.ok(want.length > 60);

  // つなぎ目でも、音(ザーッという音)が途切れない。10 ミリ秒ごとの大きさを読む
  const level = spawnSync('ffmpeg', ['-v', 'error', '-i', out, '-af', 'asetnsamples=480,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=level.txt', '-f', 'null', '-'], { cwd: dir, encoding: 'utf8' });
  assert.equal(level.status, 0, level.stderr);
  const rms = [];
  let at = 0;
  for (const line of fs.readFileSync(path.join(dir, 'level.txt'), 'utf8').split('\n')) {
    const t = line.match(/pts_time:([\d.]+)/);
    if (t) at = Number(t[1]);
    const v = line.match(/RMS_level=(-?[\d.]+|-inf)/);
    if (v && at > 0.3 && at < samples / 48000 - 0.3) rms.push([at, v[1] === '-inf' ? -Infinity : Number(v[1])]);
  }
  const usual = rms.map((x) => x[1]).sort((x, y) => x - y)[rms.length >> 1];
  const low = rms.reduce((m, x) => (x[1] < m[1] ? x : m));
  assert.ok(low[1] > usual - 3, `いちばん小さい所 ${low[0]} 秒 ${low[1]} dB(ふだん ${usual} dB)`);
});
