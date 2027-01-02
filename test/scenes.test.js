// 負けた場面: 体力の読み方、ラウンドと場面の選び方、名前の黒ぬり、AI への聞き方(にせの相手)、自動で始める時機
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Config } from '../src/config.js';
import { Bus } from '../src/bus.js';
import { MatchLog } from '../src/game/matches.js';
import { smoothHealth, findRounds, findMatches, pickScenes, pickRounds } from '../src/game/scenes/find.js';
import { findTitles } from '../src/game/mr/title.js';
import { PLACES, colorOf, probeVideo, findPlace, readHealth, readPart } from '../src/game/scenes/health.js';
import { clipFilter, makeClip, silentVideo } from '../src/game/scenes/clip.js';
import { estimateYen, buildQuestion, readAnswer } from '../src/game/scenes/ask.js';
import { SceneBook } from '../src/game/scenes/book.js';
import { Timelines, buildMatches, slim } from '../src/game/scenes/timeline.js';
import { fakeAi } from './helpers/fake-ai.js';
import { readOutput } from '../src/analysis/gemini.js';
import { fakeFetch } from './helpers/fake-http.js';
import { waitFor } from './helpers/wait.js';
import { GONE, lose, makeRows, win } from './helpers/rows.js';

process.env.HUB_QUIET = '1';

let hasFfmpeg = true;
try {
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
} catch {
  hasFfmpeg = false;
}
const needFfmpeg = { skip: !hasFfmpeg && 'ffmpeg がないので飛ばす' };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-scenes-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// ---- 体力をならす ----
const line = (...parts) => parts.flatMap(([v, n]) => new Array(n).fill(v));

test('体力: 演出の一瞬の外れにだまされず、2秒より長く続く回復だけを認める', () => {
  const spike = smoothHealth(line([0.5, 40], [0.9, 8], [0.5, 40], [0.2, 40]));
  assert.ok(Math.max(...spike.slice(5)) < 0.55, '一瞬の高い値は回復とみなさない');
  assert.equal(spike.at(-1), 0.2);
  const heal = smoothHealth(line([0.4, 40], [0.6, 60], [0.3, 40]));
  assert.equal(heal[70], 0.6, '続いている回復は認める');
  assert.equal(heal.at(-1), 0.3);
});

// ---- ラウンドと場面 ----
// 試合の一覧と同じ形にする
const listed = (rows) => buildMatches(rows, findRounds(rows), null).matches.map((m) => ({ ...m, rounds: m.rounds.map(slim) }));

test('試合: 負けた2ラウンドから、いちばん減った攻めと KO を選ぶ(左右どちら側でも)', () => {
  for (const side of [0, 1]) {
    const matches = listed(makeRows([GONE, ...lose, ...win, ...lose], { side }));
    assert.equal(matches.length, 1);
    assert.equal(matches[0].outcome, 'lose');
    assert.deepEqual(matches[0].rounds.map((r) => r.lost), [true, false, true]);
    const scenes = pickScenes(matches[0]);
    assert.deepEqual(scenes.map((s) => [s.round, s.lost, s.biggest, s.ko]), [[1, 40, true, false], [1, 30, false, true], [3, 40, true, false], [3, 30, false, true]]);
    assert.ok(scenes.every((s) => s.side === (side ? 'right' : 'left') && s.to - s.from <= 12 && s.hitAt <= 3.5));
    // ラウンド全体は、負けたラウンドだけ。場面を最後まで含む
    const rounds = pickRounds(matches[0]);
    assert.deepEqual(rounds.map((r) => r.round), [1, 3]);
    for (const s of scenes) assert.ok(rounds.some((r) => r.round === s.round && r.from <= s.from && r.to >= s.to));
  }
  const [won] = listed(makeRows([...win, ...win]));
  assert.deepEqual([pickScenes(won), pickRounds(won)], [[], []], '勝った試合からは選ばない');
});

test('ラウンド: 体力がほんの少し残って 0 に見えても、「K.O.」の文字が出るまで続ける', () => {
  const [r] = findRounds(makeRows([[1, 1, 5], [0.3, 0.9, 5], [0.01, 0.9, 6], [0.01, 0.5, 6], [0, 0.5, 0.8, 0.84], [0, 0.5, 3], GONE]));
  assert.equal(r.to, 22);
  assert.equal(r.lost, true);
  assert.equal(r.hp[1].at(-1), 0.5, '相手の体力も最後まで読む');
});

test('ラウンド: 灰色の背景や「FIGHT」は KO とみなさず、文字が読めないときは空の棒で決める', () => {
  const [r] = findRounds(makeRows([[1, 1, 5], [0.9, 0.9, 1, 0.84], [0.5, 0.9, 5, 0.6], [0, 0.9, 3], GONE]));
  assert.equal(r.to, 11);
  assert.equal(r.ko, true);
});

test('ラウンド: 時間切れは体力の少ないほうの負け。練習のような短いものは数えない', () => {
  const [r] = findRounds(makeRows([[1, 1, 5], [0.4, 0.7, 90], GONE]));
  assert.deepEqual([r.lost, r.ko], [true, false]);
  assert.deepEqual(findRounds(makeRows([[1, 1, 5], [0.4, 0.7, 20], GONE])), [null]);
});

// ---- 本物の ffmpeg で、体力の棒を描いた動画を読む ----
const box = (x, y, w, h, color, from = 0, to = 999) => `drawbox=x=${x}:y=${y}:w=${w}:h=${h}:color=${color}:t=fill:enable='between(t,${from},${to})'`;
// 配信ハブの横画面と同じ並び。2ラウンドとも、左側の自分が負ける
function drawing() {
  const out = [];
  const bar = (left, hp, from, to) => out.push(left ? box(674 - Math.round(520 * hp), 70, Math.round(520 * hp), 26, '0xE01050', from, to) : box(815, 70, Math.round(520 * hp), 26, '0x1060E0', from, to));
  for (const s of [1, 21]) {
    bar(true, 1, s, s + 3);
    bar(true, 0.5, s + 3.05, s + 9);
    bar(false, 1, s, s + 13);
    out.push(box(180, 78, 8, 12, 'white', s, s + 13));
    // 「K.O.」の縦棒の場所を、本物と同じ割合だけ銀色にする
    for (const [x, w, y, h] of [[508, 40, 310, 170], [776, 40, 334, 150], [876, 32, 334, 150]]) out.push(box(x, y, w, h, '0xC8C8C8', s + 9.3, s + 10.1));
  }
  // 対戦前の「CASUAL MATCH」の縦の線
  for (const [a, b] of [[82, 136], [212, 262], [278, 326], [366, 408], [460, 502]]) out.push(box(24 + a, 600, b - a, 90, '0xCDB154', 16.5, 19.5));
  // 名前(白)と、写ってはいけない右のチャット(緑)
  for (const [x, y, w, h] of [[150, 104, 200, 18], [1150, 104, 190, 18], [280, 36, 120, 20], [1060, 36, 120, 20]]) out.push(box(x, y, w, h, 'white'));
  out.push(box(1480, 300, 420, 340, '0x00FF00'));
  return out.join(',');
}
const hubVideo = path.join(tmp, '2026-01-02 10-20-30.mkv');
const fullVideo = path.join(tmp, 'full.mkv');
before(() => {
  if (!hasFfmpeg) return;
  const enc = ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '18', '-pix_fmt', 'yuv420p'];
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x182030:s=1920x1080:r=10:d=38', '-vf', drawing(), ...enc, hubVideo]);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', hubVideo, '-vf', 'crop=1440:810:24:24,scale=2560:1440', ...enc, fullVideo]);
});

test('決着: 無傷で勝った「PERFECT K.O.」は、文字の値がちがっても見つける。体力が残る試合の、同じ値は信じない', () => {
  const round = (left) => makeRows([GONE, [1, 1, 5], [left, 0.5, 20], [left, 0, 1], [left, 0, 0.7, 0.62], [left, 0, 3], [0.04, 0, 2], GONE]);
  const [perfect] = findRounds(round(1));
  assert.ok(perfect.ko && !perfect.lost && Math.abs(perfect.to - 31) < 0.2, `${perfect.to}`);
  const [other] = findRounds(round(0.5));
  assert.ok(Math.abs(other.to - 31) > 0.5, `${other.to}`);
});

test('体力の色: 空になった棒に透ける青空や、反対の側の色を、体力とみなさない', () => {
  const isHp = (rgb, i = 100) => [-1, 1].map((dir) => colorOf(...rgb, dir, i) === 1); // [左, 右]
  for (const [i, ...blue] of [[10, 12, 105, 179], [220, 19, 86, 169], [500, 29, 58, 134]]) assert.deepEqual(isHp(blue, i), [false, true]);
  for (const sky of [[46, 87, 126], [63, 111, 159], [33, 78, 125], [22, 79, 125]]) for (const i of [10, 100, 300, 500]) assert.deepEqual(isHp(sky, i), [false, false]);
  assert.deepEqual(isHp([204, 22, 85]), [true, false]);
  for (const [rgb, side] of [[[0, 24, 94], 1], [[119, 6, 40], 0]]) assert.deepEqual([isHp(rgb, 480)[side], isHp(rgb, 200)[side]], [true, false], '「YOU」の字の影は、外の端だけ');
  assert.deepEqual(isHp([252, 250, 117]), [true, true], '黄色はどちらも');
});

test('録画を読む: グラフィックボードでほどけない録画は、前のやり方で読み直す', needFfmpeg, async () => {
  const odd = path.join(tmp, 'odd.mkv'); // 4:4:4 の H.264 は、グラフィックボードでほどけない
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-t', '4', '-i', hubVideo, '-c:v', 'libx264', '-preset', 'ultrafast', '-qp', '0', '-pix_fmt', 'yuv444p', odd]);
  const part = { rect: { x: 24, y: 24, w: 1440, h: 810 }, from: 0, length: 3 };
  const rows = await readPart('ffmpeg', { file: odd, ...part });
  assert.equal(rows.length, 30);
  assert.ok(rows[20].hp[0] > 0.95 && rows[20].hp[1] > 0.95, JSON.stringify(rows[20]));
});

test('録画を読む: 配信ハブの画面でも、画面いっぱい(1440p)でも、同じ場面が見つかる', needFfmpeg, async () => {
  for (const [file, id] of [[hubVideo, 'hub'], [fullVideo, 'full']]) {
    const info = await probeVideo('ffprobe', file);
    const place = await findPlace('ffmpeg', file, info, { samples: 10 });
    assert.equal(place.id, id);
    const rows = await readHealth('ffmpeg', file, info, place);
    const titles = findTitles(rows);
    assert.deepEqual(titles.map((x) => x.kind), ['casual'], '試合の種類の画面');
    assert.ok(Math.abs(titles[0].t - 16.9) < 0.3, `${titles[0].t}`);
    const matches = listed(rows);
    assert.equal(matches.length, 1, id);
    assert.equal(matches[0].outcome, 'lose');
    const scenes = pickScenes(matches[0]);
    assert.ok(scenes.some((s) => s.round === 1 && Math.abs(s.before - 100) <= 1 && Math.abs(s.after - 50) <= 1), JSON.stringify(scenes));
    assert.ok(scenes.some((s) => s.round === 2 && s.ko));
  }
});

function pixels(file, filter) {
  return execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-frames:v', '1', '-vf', `${filter}format=rgb24`, '-f', 'rawvideo', '-'], { maxBuffer: 1e8 });
}

test('場面の動画: 名前は黒くぬり、右のチャットは入れない', needFfmpeg, async () => {
  for (const [file, id, size] of [[hubVideo, 'hub', [1004, 720]], [fullVideo, 'full', [1280, 720]]]) {
    const info = await probeVideo('ffprobe', file);
    const place = PLACES.find((p) => p.id === id);
    const video = path.join(tmp, `${id}.mp4`);
    const image = path.join(tmp, `${id}.jpg`);
    // 棒も「YOU」も出ていない時間を切り出すので、白いものが残っていれば名前
    await makeClip('ffmpeg', { file, place, info, scene: { from: 15, to: 17, hitAt: 1 }, video, image });
    const p = await probeVideo('ffprobe', video);
    assert.deepEqual([p.width, p.height], size);
    const px = pixels(video, '');
    let white = 0;
    let green = 0;
    for (let i = 0; i < px.length; i += 3) {
      if (px[i] > 120 && px[i + 1] > 120 && px[i + 2] > 120) white++;
      if (px[i + 1] > 120 && px[i] < 90 && px[i + 2] < 90) green++;
    }
    assert.deepEqual([white, green], [0, 0], id);
    assert.ok(fs.statSync(image).size > 500);
  }
  // ラウンド全体(減り始めの時刻がない)は、録画の大きさのまま・1秒60コマ。名前の黒ぬりは同じ
  const [video, image] = [path.join(tmp, 'round.mp4'), path.join(tmp, 'round.jpg')];
  await makeClip('ffmpeg', { file: hubVideo, place: PLACES[0], info: await probeVideo('ffprobe', hubVideo), scene: { from: 1, to: 12.5 }, video, image });
  const whole = await probeVideo('ffprobe', video);
  assert.ok(Math.abs(whole.duration - 11.5) < 0.2 && whole.width === 1444 && whole.height === 1036 && fs.statSync(image).size > 500, JSON.stringify(whole));
  assert.equal((await probeVideo('ffprobe', image)).width, 1280); // 大きく出すので、画像も大きい
  const filter = clipFilter(PLACES[0], { width: 1920, height: 1080 }, { whole: true });
  assert.equal(filter.match(/drawbox/g).length, 4);
  assert.match(filter, /fps=60$/);
  const full = PLACES.find((p) => p.id === 'full');
  assert.match(clipFilter(full, { width: 2560, height: 1440 }, { whole: true }), /scale=1920:1080,/); // 1440p は 1080 まで縮める
  assert.match(clipFilter(full, { width: 1280, height: 720 }, { whole: true }), /scale=1280:720,/); // 小さい録画は引きのばさない
  assert.equal(clipFilter({ id: 'hub', x: 24 / 1920, y: 24 / 1080, w: 0.75, h: 0.75 }, { width: 1920, height: 1080 }).match(/drawbox/g).length, 4);
});

test('場面の動画: 録画の音が入り、AI に送る分だけ音を外す', needFfmpeg, async () => {
  const kinds = (file) => execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', file], { encoding: 'utf8' }).trim().split(/\s+/);
  const loud = path.join(tmp, 'loud.mp4');
  // 3秒目からだけ鳴る音をつける。切り出したあとの音の始まりで、映像とずれていないかを見る
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', hubVideo, '-f', 'lavfi', '-i', "aevalsrc='0.5*sin(2*PI*440*t)*gte(t,3)':s=48000:d=8", '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-t', '8', loud]);
  const info = await probeVideo('ffprobe', loud);
  for (const scene of [{ from: 1, to: 5, hitAt: 1 }, { from: 1, to: 5 }]) {
    const video = path.join(tmp, 'sound.mp4');
    await makeClip('ffmpeg', { file: loud, place: PLACES[0], info, scene, video, image: path.join(tmp, 'sound.jpg') });
    assert.deepEqual(kinds(video).sort(), ['audio', 'video']);
    const pcm = execFileSync('ffmpeg', ['-v', 'error', '-i', video, '-ac', '1', '-ar', '8000', '-f', 's16le', '-'], { maxBuffer: 1e8 });
    let first = 0;
    while (first < pcm.length / 2 && Math.abs(pcm.readInt16LE(first * 2)) < 3000) first++;
    assert.ok(Math.abs(first / 8000 - 2) < 0.06, `音の始まり ${first / 8000}秒`);
    const silent = path.join(tmp, 'check.mp4');
    fs.writeFileSync(silent, await silentVideo('ffmpeg', video));
    assert.deepEqual(kinds(silent), ['video']);
    assert.equal(fs.existsSync(path.join(tmp, 'sound-silent.mp4')), false, '写しは残さない');
  }
});

// ---- AI に聞く ----
test('料金のめやすと、質問の決まり', () => {
  const e = estimateYen(10);
  assert.ok(e.yen >= 24 && e.yen <= 26 && e.maxYen > e.yen, JSON.stringify(e));
  const scene = { round: 1, side: 'right', from: 0, to: 8.5, hitAt: 3.5, before: 97, after: 43, cut: false };
  const q = buildQuestion(scene, { me: 'リリー', opp: '春麗', place: 'hub' });
  assert.match(q, /リリー.*右側。相手は春麗/);
  assert.match(q, /当たる前の動きと入力だけ/);
  assert.match(q, /投げが強い相手.*ガードだけにしない。.*投げをよける方法も入れる/);
  // 結果論の「正解」を聞かず、選べた行動の勝ち負けを並べさせる
  assert.doesNotMatch(q, /どうすればよかったか/);
  assert.match(q, /4\. そのとき見えていたことと、選べた行動/);
  assert.match(q, /1つ目はリリーが実際に選んだ行動/);
  assert.match(q, /絶対の正解はない/);
  assert.match(q, /入力の記録です/);
  assert.doesNotMatch(buildQuestion(scene, { me: null, opp: null, place: 'full' }), /null|undefined|左がいちばん新しく/);
  const { answer: a } = readAnswer(readOutput({ status: 'completed', steps: [{ type: 'thought' }, { type: 'model_output', content: [{ type: 'text', text: '答え' }] }], usage: { total_input_tokens: 84971, total_output_tokens: 701, total_thought_tokens: 4481 } }));
  assert.deepEqual([a.text, a.complete, a.yen], ['答え', true, 53.2]);
});

function makeBook(name, { game = null, tools = {}, http = fakeFetch(), auto = true } = {}) {
  const dataDir = path.join(tmp, name);
  const config = new Config(dataDir).load();
  config.update({ coach: { auto } });
  const bus = new Bus();
  const matches = new MatchLog({ dir: path.join(dataDir, 'matches') });
  const state = { game };
  const timelines = new Timelines({
    config, matches,
    tools: {
      probeVideo: async () => ({ width: 1920, height: 1080, duration: 60 }),
      findPlace: async () => ({ id: 'hub', x: 0, y: 0, w: 1, h: 1 }),
      readHealth: async () => makeRows([GONE, ...lose, ...lose]),
      readRoundMarks: async () => null,
      ...tools,
    },
  });
  const book = new SceneBook({
    config, bus, matches, timelines, dir: path.join(dataDir, 'scenes'), checkMs: 20,
    resolveFile: async (file) => ({ file }),
    findGame: async () => state.game && { exe: state.game },
    makeAi: fakeAi(http),
    tools: {
      makeClip: async (_, { video, image }) => {
        fs.writeFileSync(video, 'video');
        fs.writeFileSync(image, 'image');
      },
      silentVideo: async (_, video) => Buffer.from(`${fs.readFileSync(video, 'utf8')}(音なし)`),
      makeSceneSheets: async () => [{ label: '1枚目', jpeg: Buffer.from('sheet') }],
      ...tools,
    },
  });
  const events = [];
  bus.on('scenes', (e) => events.push(e));
  const file = path.join(dataDir, '2026-01-02 10-20-30.mkv');
  fs.writeFileSync(file, '');
  return { book, bus, config, matches, http, state, events, file, close: () => (book.close(), bus.close()) };
}
const URL_ASK = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const answer = { status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: '<b>投げられた</b>' }] }], usage: { total_input_tokens: 28000, total_output_tokens: 300, total_thought_tokens: 1500 } };

test('探す → 残す → 1場面だけ聞く → 二重には送らない → 消す', async () => {
  const t = makeBook('ask');
  t.matches.add({ outcome: 'lose', me: 'リリー', opp: '春麗', from: 'result', time: new Date(2026, 0, 2, 10, 21, 20) });
  await t.book.start(t.file);
  await t.book.finished;
  let v = t.book.view('2026-01-02');
  assert.equal(v.runs.length, 1);
  const run = v.runs[0];
  assert.deepEqual([run.scenes.length, run.scenes[0].opp, run.matches.lost], [4, '春麗', 1]);
  assert.equal(t.http.calls.length, 0, '探すだけでは、何も外に送らない');
  assert.deepEqual(run.rounds.map((r) => [r.match, r.round]), [[1, 1], [1, 2]]);
  assert.equal(fs.readFileSync(t.book.media(run.id, run.rounds[0].id, 'video'), 'utf8'), 'video');
  await assert.rejects(t.book.ask(run.id, run.rounds[0].id), /見つかりません/, 'ラウンド全体は AI に送れない');
  await t.book.start(t.file);
  await t.book.finished;
  assert.match(t.events.at(-1).error, /もう探してあります/);

  const s = run.scenes[0].id;
  await assert.rejects(t.book.ask(run.id, s), /API キー/);
  t.config.setSecret('geminiApiKey', 'secret-key');
  let release;
  t.http.route('POST', URL_ASK, () => new Promise((r) => (release = () => r({ json: answer }))));
  const first = t.book.ask(run.id, s);
  await waitFor(() => release);
  assert.equal(t.book.view('2026-01-02').runs[0].scenes[0].asking, true);
  await assert.rejects(t.book.ask(run.id, s), /聞いているところ/);
  assert.throws(() => t.book.remove(run.id), /聞いています/);
  release();
  assert.deepEqual(await first, { ok: true, yen: 17.8 });
  await assert.rejects(t.book.ask(run.id, s), /もう聞いて/);
  assert.equal(t.http.calls.length, 1);
  const [call] = t.http.calls;
  assert.equal(call.headers['x-goog-api-key'], 'secret-key');
  assert.ok(!call.url.href.includes('secret-key') && !call.text.includes('secret-key'));
  assert.deepEqual([call.json.model, call.json.store, call.json.input[0].type, call.json.input[0].data], ['gemini-4-neon', false, 'video', Buffer.from('video(音なし)').toString('base64')]);
  assert.ok(!call.text.includes('2026-01-02'), '録画の名前は送らない');
  v = t.book.view('2026-01-02');
  assert.equal(v.runs[0].scenes[0].ask.text, '<b>投げられた</b>');

  t.book.remove(run.id);
  assert.deepEqual(t.book.view('2026-01-02').runs, []);
  assert.ok(fs.existsSync(t.file), '元の録画は消さない');
  assert.throws(() => t.book.remove('../matches'), /名前が正しく/);
  t.close();
});

test('Claude を選ぶと、動画でなく写真を送る。料金を見せたあとで AI を替えたら送らない', async () => {
  const t = makeBook('claude');
  t.config.update({ analysis: { ai: 'claude' } });
  t.config.setSecret('geminiApiKey', 'google-key');
  await t.book.start(t.file);
  await t.book.finished;
  const v = t.book.view('2026-01-02');
  const { id, scenes: [s] } = v.runs[0];
  assert.deepEqual([v.model, v.priceChecked], ['claude-opus-5-6', '2026-12-30']);
  assert.ok(s.yen > 0 && s.maxYen > s.yen);
  await assert.rejects(t.book.ask(id, s.id), /Claude の API キー/, 'ほかの会社の鍵では送らない');
  t.config.setSecret('claudeApiKey', 'secret-key');
  await assert.rejects(t.book.ask(id, s.id, { model: 'gemini-4-neon' }), /変わっています/);
  assert.equal(t.http.calls.length, 0);
  t.http.route('POST', 'https://api.anthropic.com/v1/messages', () => ({ json: { stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: '答え' }], usage: { input_tokens: 10000, output_tokens: 2000 } } }));
  assert.deepEqual(await t.book.ask(id, s.id, { model: v.model }), { ok: true, yen: 12.8 });
  const [call] = t.http.calls;
  assert.equal(call.headers['x-api-key'], 'secret-key');
  assert.deepEqual(call.json.messages[0].content.map((c) => c.type), ['text', 'image', 'text']);
  assert.match(call.json.messages[0].content.at(-1).text, /続けて撮った写真/);
  t.close();
});

test('聞くのに失敗: 断られたらもう一度聞ける。返事がなければ「かかったかも」と残す', async () => {
  const t = makeBook('fail');
  t.config.setSecret('geminiApiKey', 'secret-key');
  await t.book.start(t.file);
  await t.book.finished;
  const { id, scenes: [s] } = t.book.view('2026-01-02').runs[0];
  t.http.route('POST', URL_ASK, () => ({ status: 429, json: { error: { message: 'quota' } } }));
  await assert.rejects(t.book.ask(id, s.id), /利用上限/);
  assert.equal(t.book.find(id, s.id).scene.ask, null);
  t.http.route('POST', URL_ASK, () => {
    throw new Error('切れた');
  });
  await assert.rejects(t.book.ask(id, s.id), /つながりません/);
  assert.equal(t.book.find(id, s.id).scene.ask.state, 'unknown');
  assert.equal(t.http.calls.length, 2, '自動では送り直さない');
  // 送った直後に配信ハブが止まったとき
  t.book.setAsk(id, s.id, { state: 'sent', at: new Date().toISOString() });
  assert.equal(t.book.view('2026-01-02').runs[0].scenes[0].ask.state, 'unknown');
  t.close();
});

test('自動: 録画・配信・SF6 が終わるまで待つ。試合の記録がない録画は読まない', async () => {
  let read = 0;
  const t = makeBook('auto', { game: 'StreetFighter6.exe', tools: { findPlace: async () => (read++, { id: 'hub', x: 0, y: 0, w: 1, h: 1 }) } });
  t.matches.add({ outcome: 'lose', from: 'result', time: new Date(2026, 0, 2, 10, 21, 20) });
  t.bus.setState({ streaming: true });
  t.book.onRecorded(t.file);
  await waitFor(() => /配信と録画/.test(t.book.waiting));
  await assert.rejects(t.book.start(t.file), /配信か録画/);
  t.bus.setState({ streaming: false });
  await waitFor(() => /SF6/.test(t.book.waiting));
  assert.equal(read, 0);
  t.state.game = null;
  await waitFor(() => t.book.view('2026-01-02').runs.length === 1);
  const other = path.join(path.dirname(t.file), '2026-02-02 10-20-30.mkv');
  fs.writeFileSync(other, '');
  assert.deepEqual([t.book.last.state, /見つけました/.test(t.book.last.message)], ['done', true]);
  t.book.onRecorded(other);
  await waitFor(() => !t.book.queue.length && !t.book.job);
  assert.equal(read, 1);
  assert.deepEqual([t.book.last.state, t.book.last.name], ['skipped', path.basename(other)]);
  assert.match(t.book.last.message, /記録がない/, '探さなかった理由を残す');
  t.config.update({ guide: { sf6: false } });
  t.book.onRecorded(t.file);
  assert.deepEqual(t.book.queue, [], 'SF6 をしない人の録画は、待つ列にも入れない');
  t.config.update({ guide: { sf6: true } });
  t.config.update({ coach: { auto: false } });
  t.book.onRecorded(t.file);
  assert.equal(t.book.queue.length, 0);
  t.close();
});

test('順番: 開き直しても消えない。自動で始めたものは、ゲームが始まったら順番に戻す', async () => {
  const hold = { on: true };
  const readHealth = (a, b, c, d, { signal }) => new Promise((ok, ng) => {
    if (!hold.on) return ok(makeRows([GONE, ...lose, ...lose]));
    signal.addEventListener('abort', () => ng(new Error('中止しました')));
  });
  const t = makeBook('queue', { tools: { readHealth } });
  const saved = () => JSON.parse(fs.readFileSync(path.join(t.book.dir, 'queue.json'), 'utf8'));
  t.matches.add({ outcome: 'lose', from: 'result', time: new Date(2026, 0, 2, 10, 21, 20) });
  t.book.onRecorded(t.file);
  await waitFor(() => t.book.job);
  assert.deepEqual(saved(), [{ file: t.file, auto: true }], '探している途中のものも残す');
  t.state.game = 'StreetFighter6.exe';
  await waitFor(() => !t.book.job && /SF6/.test(t.book.waiting));
  assert.deepEqual([t.book.queue, t.book.last, saved().length], [[t.file], null, 1], '失敗とは数えない');
  t.state.game = null;
  await waitFor(() => t.book.job);
  t.book.close();
  await t.book.finished;
  assert.deepEqual(saved(), [{ file: t.file, auto: true }], '閉じても残る');

  // 開き直し。ボタンで始めたものも、なくなった録画も混ざっている
  const hand = path.join(path.dirname(t.file), '2026-02-02 10-20-30.mkv');
  fs.writeFileSync(hand, '');
  fs.writeFileSync(path.join(t.book.dir, 'queue.json'), JSON.stringify([{ file: t.file, auto: true }, { file: hand, auto: false }, { file: `${hand}.gone`, auto: true }]));
  hold.on = false;
  const again = new SceneBook({ config: t.config, bus: t.bus, matches: t.matches, timelines: t.book.timelines, dir: t.book.dir, resolveFile: async (file) => ({ file }), findGame: async () => t.state.game && { exe: t.state.game }, tools: t.book.tools, checkMs: 20 });
  again.restore();
  assert.deepEqual([again.queue, again.job], [[t.file, hand], null], '開いてすぐには始めない');
  await waitFor(() => again.all().length === 2 && !again.job);
  assert.deepEqual([again.last.state, saved()], ['done', []]);

  // ボタンで始めたものは、ゲームが始まっても続ける。中止したら順番に残さない
  hold.on = true;
  const file = path.join(path.dirname(t.file), '2026-03-02 10-20-30.mkv');
  fs.writeFileSync(file, '');
  await again.start(file);
  t.state.game = 'StreetFighter6.exe';
  await new Promise((ok) => setTimeout(ok, 80));
  assert.equal(again.job?.auto, false);
  again.cancel();
  await again.finished;
  assert.deepEqual([again.last.state, saved()], ['stopped', []]);
  again.close();
  t.close();
});

test('状態: 進み具合は戻らず、残り時間のめやすが出る。終わると前回の結果が残る', async () => {
  const slow = async (rows, onProgress) => {
    for (const r of [0.1, 0.5, 1]) {
      await new Promise((ok) => setTimeout(ok, 15));
      onProgress(r);
    }
    return rows;
  };
  const t = makeBook('status', { tools: { readHealth: (a, b, c, d, { onProgress }) => slow(makeRows([GONE, ...lose, ...lose]), onProgress) } });
  assert.deepEqual([t.book.status().job, t.book.status().last], [null, null]);
  const before = Date.now();
  await t.book.start(t.file);
  await t.book.finished;
  const jobs = t.events.map((e) => e.job).filter(Boolean);
  assert.ok(jobs.every((j, i) => !i || j.ratio >= jobs[i - 1].ratio) && jobs.at(-1).ratio === 1, JSON.stringify(jobs.map((j) => j.ratio)));
  assert.ok(jobs.every((j) => j.startedAt >= before));
  const reading = jobs.filter((j) => /棒/.test(j.message) && j.endsAt);
  assert.ok(reading.length >= 2 && reading.every((j) => j.endsAt > before), '読んでいる途中から出る');
  const { job, last } = t.book.status();
  assert.deepEqual([job, last.state, last.name], [null, 'done', path.basename(t.file)]);
  t.close();
});

test('やめる・失敗: 作りかけの動画を残さない', async () => {
  const t = makeBook('stop', { tools: { makeClip: async (_, { video }) => {
    fs.writeFileSync(video, 'x');
    throw new Error('ffmpeg が止まりました');
  } } });
  await t.book.start(t.file);
  await t.book.finished;
  assert.match(t.events.at(-1).error, /ffmpeg が止まりました/);
  assert.deepEqual(fs.readdirSync(path.join(path.dirname(t.file), 'scenes')), ['queue.json']);
  assert.equal(fs.readFileSync(path.join(t.book.dir, 'queue.json'), 'utf8'), '[]', '失敗したものは、開き直してもくり返さない');
  assert.equal(t.book.job, null);
  assert.deepEqual([t.book.last.state, t.book.last.message], ['error', 'ffmpeg が止まりました']);
  t.close();
});
