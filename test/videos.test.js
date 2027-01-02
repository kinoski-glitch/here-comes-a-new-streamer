// YouTube への投稿(続きから送る・待つ・止める)と、動画の整理(一覧・ごみ箱・消してはいけないもの)。
// YouTube は偽物のサーバー、ごみ箱は偽物の入れ物で確かめる
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { Config } from '../src/config.js';
import { Bus } from '../src/bus.js';
import { YouTube } from '../src/platforms/youtube.js';
import { VideoStore } from '../src/videos/store.js';
import { Uploader, toMp4 } from '../src/videos/uploader.js';
import { Shelf } from '../src/videos/shelf.js';
import { Editor } from '../src/videos/editor.js';
import { chapterLines, checkText, makeDraft } from '../src/videos/draft.js';
import { SceneBook } from '../src/game/scenes/book.js';
import { Timelines, VERSION } from '../src/game/scenes/timeline.js';
import { MatchLog } from '../src/game/matches.js';
import { Mp4Writer } from '../src/studio/mp4.js';
import { FakeYouTube } from './helpers/fake-youtube.js';
import { waitFor } from './helpers/wait.js';

process.env.HUB_QUIET = '1';
const MB = 1024 * 1024;

let dir;
let config;
let bus;
let yt;
let site;
let store;
let playing; // 動いているゲーム
const uploaders = [];

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-videos-'));
  fs.mkdirSync(path.join(dir, 'rec'));
  config = new Config(path.join(dir, 'data')).load();
  bus = new Bus();
  site = await new FakeYouTube().start();
  yt = new YouTube({ config, bus, port: 8910, urls: site.urls });
  config.update({ youtube: { clientId: 'gid' } });
  config.setSecret('youtubeClientSecret', 'gsecret');
  config.setSecret('youtubeRefreshToken', 'R');
  store = new VideoStore(path.join(dir, 'data', 'videos.json'));
  playing = null;
});

afterEach(async () => {
  for (const u of uploaders.splice(0)) await u.close();
  bus.close();
  await site.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

function makeUploader({ duration = 600, ...options } = {}) {
  const u = new Uploader({
    config, bus, youtube: yt, store, tmpDir: path.join(dir, 'data', 'tmp'), findGame: async () => playing,
    timing: { quietMs: 20, retryMs: 5, retryMaxMs: 20, checkMs: 30, retries: 5 },
    ...options,
    tools: { probeVideo: async () => ({ duration }), ...options.tools },
  });
  uploaders.push(u);
  return u;
}

// 中身がどこも同じにならないファイル
function video(name = 'a.mp4', size = 20 * MB + 123) {
  const file = path.join(dir, 'rec', name);
  const data = Buffer.alloc(size);
  for (let i = 0; i < size; i += 4) data.writeUInt32LE((i * 2654435761) >>> 0, Math.min(i, size - 4));
  fs.writeFileSync(file, data);
  return file;
}
const sha = (data) => createHash('sha1').update(data).digest('hex');
const ask = (file, extra = {}) => ({ file, title: '題名', description: '説明', privacy: 'unlisted', ...extra });
const finished = (u) => waitFor(() => !u.job, { timeoutMs: 8000 });
const arrived = (file, id = 'S1') => sha(site.sessions.get(id).data) === sha(fs.readFileSync(file));
const puts = () => site.log.filter((l) => l.method === 'PUT').map((l) => l.headers['content-range']);

// ---------------- 投稿 ----------------

test('投稿: 8MB ずつ送り、題名・公開のしかた・申告が正しく届く。処理が終わってから「投稿ずみ」になる', async () => {
  const u = makeUploader();
  const file = video();
  await u.start(ask(file, { title: 'A<b> ', description: '0:00 はじめ' }));
  await finished(u);
  assert.ok(arrived(file), '中身がそのまま届く');
  const s = site.sessions.get('S1');
  assert.deepEqual(s.meta.status, { privacyStatus: 'unlisted', selfDeclaredMadeForKids: false });
  assert.deepEqual(s.meta.paidProductPlacementDetails, { hasPaidProductPlacement: false });
  assert.equal(s.meta.snippet.title, 'A＜b＞');
  assert.equal(s.type, 'video/mp4');
  assert.equal(site.log.find((l) => l.method === 'POST' && l.path === '/upload').query.part, 'snippet,status,paidProductPlacementDetails');
  assert.equal(puts().length, 3);
  const e = store.uploadOf(file);
  assert.equal(e.url, 'https://youtu.be/VS1');
  assert.equal(e.check.state, 'processing');
  assert.equal(config.getSecret('youtubeUploadUrl'), '', '送り先は、終わったら消す');
  site.videos.set('VS1', { uploadStatus: 'processed', privacyStatus: 'private' });
  await waitFor(() => e.check.state === 'ok');
  assert.equal(e.check.privacy, 'private', '本当の公開のしかたを残す');
  assert.equal(u.checkTimer !== null, u.pending().length > 0);
  assert.ok(!fs.readFileSync(store.file, 'utf8').includes('upload_id'), '送り先の URL は videos.json に書かない');
});

test('投稿: 回線が切れても、500 が返っても、半分しか届かなくても、返事がなくなっても、続きから送る', async () => {
  const u = makeUploader();
  const file = video('b.mp4', 40 * MB + 5);
  site.trouble = ['cut', 503, 'half', null, 'lost', null, 'lost'];
  await u.start(ask(file));
  await finished(u);
  assert.equal(store.uploadOf(file).state, 'done', store.uploadOf(file).error);
  assert.ok(arrived(file));
  assert.equal(site.sessions.size, 1, '初めから送り直さない');
  assert.equal(site.videos.size, 1, '2本にならない');
});

test('投稿: 送り先の期限が切れたら初めから送り直す。最後まで送ったあとなら、2本にならないよう止まる', async () => {
  const u = makeUploader();
  const file = video();
  site.trouble = [null, 404];
  await u.start(ask(file));
  await finished(u);
  assert.equal(store.uploadOf(file).state, 'done');
  assert.ok(arrived(file, 'S2'));

  const second = video('c.mp4', 9 * MB);
  site.trouble = [null, 404];
  await u.start(ask(second));
  await finished(u);
  assert.equal(store.uploadOf(second).state, 'error');
  assert.match(store.uploadOf(second).error, /YouTube Studio で確かめて/);
});

test('投稿: 断られたら止まって理由を出し、「続きから送る」で続ける。鍵の期限切れは自分で作り直す', async () => {
  const u = makeUploader();
  const file = video();
  site.startError = { status: 403, reason: 'quotaExceeded' };
  await u.start(ask(file));
  await finished(u);
  assert.match(store.uploadOf(file).error, /1日の上限/);
  await assert.rejects(u.start(ask(video('d.mp4', 100))), /終わっていない投稿/);
  site.startError = null;
  site.goodToken = `A${site.refreshed + 1}`; // いまの鍵は使えなくなる
  await u.resume();
  await finished(u);
  assert.equal(store.uploadOf(file).state, 'done', store.uploadOf(file).error);
  assert.ok(arrived(file));
});

test('投稿: サーバーにまったくつながらないときは、決めた回数でやめて、あとから続けられる', async () => {
  const u = makeUploader();
  const file = video();
  const good = yt.urls;
  yt.urls = { ...good, upload: 'http://127.0.0.1:9/upload' };
  config.update({ youtube: { tokenExpiresAt: Date.now() + 3600e3 } });
  config.setSecret('youtubeAccessToken', 'A');
  await u.start(ask(file));
  await finished(u);
  assert.equal(store.uploadOf(file).state, 'error');
  assert.match(store.uploadOf(file).error, /つながりません/);
  yt.urls = good;
  await u.resume();
  await finished(u);
  assert.ok(arrived(file));
});

test('投稿: 配信中・録画中・SF6 のあいだは待ち、終わると続ける', async () => {
  const u = makeUploader();
  const file = video();
  bus.setState({ streaming: true });
  await u.start(ask(file));
  await waitFor(() => /配信が終わると/.test(u.view().waiting));
  bus.setState({ streaming: false });
  playing = { exe: 'StreetFighter6.exe' };
  bus.setState({ recording: true });
  await waitFor(() => /録画が終わると/.test(u.view().waiting));
  bus.setState({ recording: false });
  await waitFor(() => /SF6 を閉じると/.test(u.view().waiting));
  assert.equal(site.log.filter((l) => l.path === '/upload').length, 0, '待っているあいだは何も送らない');
  playing = { exe: 'Exit8.exe' };
  await finished(u);
  assert.ok(arrived(file));
});

test('投稿: 止める・続ける・取り消す。配信ハブを開き直しても続きから送る', async () => {
  const u = makeUploader();
  const file = video('e.mp4', 60 * MB);
  await u.start(ask(file));
  await waitFor(() => u.open?.sent > 0);
  u.stop();
  await finished(u);
  assert.equal(u.view().state, 'stopped');
  const had = site.sessions.get('S1').data.length;
  assert.ok(had > 0 && had < 60 * MB);
  await u.resume();
  await waitFor(() => u.open?.sent > had || !u.open);
  await u.close(); // 配信ハブを閉じる
  const saved = new VideoStore(store.file);
  if (saved.uploadOf(file).state !== 'done') {
    assert.equal(saved.uploadOf(file).state, 'sending');
    store = saved;
    const next = makeUploader();
    next.resumeSaved();
    await finished(next);
  }
  assert.equal(store.uploadOf(file).state, 'done');
  assert.ok(arrived(file));
  assert.equal(site.sessions.size, 1);

  playing = { exe: 'StreetFighter6.exe' };
  const last = makeUploader();
  const other = video('f.mp4', MB);
  await last.start(ask(other));
  await last.cancel();
  assert.equal(store.uploadOf(other), null);
  assert.ok(fs.existsSync(other), '録画は消さない');
});

test('投稿: 送る前に断るもの(ログイン・長さ・題名・公開のしかた・2回目・途中で変わった録画)', async () => {
  const file = video('g.mp4', MB);
  const u = makeUploader({ duration: 3600 });
  for (const [long, word] of [['eligible', /youtube\.com\/verify/], ['disallowed', /止められています/]]) {
    site.long = long;
    await assert.rejects(u.start(ask(file)), word);
  }
  site.long = 'allowed';
  await assert.rejects(u.start(ask(file, { title: ' ' })), /題名を入れて/);
  await assert.rejects(u.start(ask(file, { title: 'あ'.repeat(101) })), /100 文字まで/);
  await assert.rejects(u.start(ask(file, { privacy: 'x' })), /公開のしかた/);
  await assert.rejects(makeUploader({ duration: 13 * 3600 }).start(ask(file)), /12時間/);
  await u.start(ask(file));
  await finished(u);
  await assert.rejects(u.start(ask(file)), /もう投稿してあります/);
  await u.start(ask(file, { again: true }));
  await finished(u);
  assert.equal(store.data.uploads.length, 2);
  playing = { exe: 'StreetFighter6.exe' };
  const changed = video('h.mp4', MB);
  await u.start(ask(changed));
  u.stop();
  fs.appendFileSync(changed, 'x');
  playing = null;
  await u.resume();
  await finished(u);
  assert.match(u.view().error, /変わっています/);
  await u.cancel();
  config.setSecret('youtubeRefreshToken', '');
  await assert.rejects(u.start(ask(video('i.mp4', MB))), /ログインしていません/);
});

test('投稿: MKV は MP4 に入れ替えて送り、終わったら一時ファイルを消す。空きが足りなければ止まる', async () => {
  const made = [];
  const tools = { toMp4: async (_, input, output) => (made.push(output), fs.writeFileSync(output, `mp4:${fs.statSync(input).size}`)) };
  const file = video('j.mkv', MB);
  const tight = makeUploader({ tools: { ...tools, freeBytes: () => MB } });
  await tight.start(ask(file));
  await finished(tight);
  assert.match(tight.view().error, /空きが足りません/);
  await tight.cancel();
  const u = makeUploader({ tools });
  await u.start(ask(file));
  await finished(u);
  assert.equal(site.sessions.get('S1').data.toString(), `mp4:${MB}`);
  assert.equal(made.length, 1);
  assert.ok(!fs.existsSync(made[0]));
  assert.ok(fs.existsSync(file), '元の録画は残す');
});

let hasFfmpeg = true;
try {
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
} catch {
  hasFfmpeg = false;
}
test('投稿: MP4 への入れ替えで、映像と音は変わらない', { skip: !hasFfmpeg && 'ffmpeg がないので飛ばす' }, async () => {
  const [mkv, mp4] = [path.join(dir, 'x.mkv'), path.join(dir, 'x.mp4')];
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=320x180:d=2', '-f', 'lavfi', '-i', 'sine=d=2', '-c:v', 'libx264', '-c:a', 'aac', mkv]);
  await toMp4('ffmpeg', mkv, mp4);
  const hash = (f, s) => execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-map', `0:${s}`, '-c', 'copy', '-f', 'md5', '-']).toString();
  assert.equal(hash(mkv, 'v'), hash(mp4, 'v'));
  assert.equal(hash(mkv, 'a'), hash(mp4, 'a'));
});

test('YouTube: ログインの権限が足りないと断る。鍵を Google のほかへは送らない', async () => {
  const login = () => {
    const u = new URL(yt.beginLogin().authUrl);
    assert.equal(u.searchParams.get('scope'), 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly');
    return yt.finishLogin({ state: u.searchParams.get('state'), code: 'C' });
  };
  const all = site.scope;
  site.scope = all.split(' ')[0];
  await assert.rejects(login(), /印を2つとも/);
  site.scope = all;
  await login();
  assert.equal(config.settings.youtube.channelTitle, 'テストch');
  await assert.rejects(yt.sendPart('https://example.com/upload', { size: 1, type: 'video/mp4' }), /送り先を受け取れません/);
});

// ---------------- 下書き ----------------

const match = (from, extra = {}) => ({ from, to: from + 90, kind: 'ranked', me: 'リリー', opp: 'ケン', outcome: 'win', rounds: [], ...extra });

test('下書き: 頭出しは 0:00 から、10秒以上あけて、3つ以上。相手の名前は入らない', () => {
  const lines = chapterLines([match(52.7), match(180, { outcome: 'lose', opp: 'JP' }), match(4000, { kind: 'cpu' }), match(4005), match(5000, { opp: null, outcome: null })]);
  assert.deepEqual(lines, ['0:00 はじめ', '0:52 1. リリー 対 ケン ○ 勝ち', '3:00 2. リリー 対 JP × 負け', '1:06:40 3. 練習(CPU 戦)', '1:23:20 5. 対戦']);
  assert.equal(chapterLines([match(3), match(200), match(400)])[0], '0:00 1. リリー 対 ケン ○ 勝ち');
  assert.ok(!chapterLines([match(52), match(200)], { results: false }).join().includes('勝ち'));
  assert.deepEqual(chapterLines([match(3)]), [], '3つなければ付けない');
  const d = makeDraft({ template: '【{game}】{title}', title: '配信<1>', game: 'スト6', startedAt: '2026-12-27T14:00:00', matches: Array.from({ length: 400 }, (_, i) => match(i * 100)), results: true, voice: 'VOICEVOX:ずんだもん', hashtags: '#スト6' });
  assert.equal(d.title, '【スト6】配信＜1＞ 2026/12/27');
  assert.ok([...d.description].length <= 5000 && d.chapters < 400);
  assert.match(d.description, /VOICEVOX:ずんだもん\n\n#スト6$/);
  assert.doesNotThrow(() => checkText(d));
  const none = makeDraft({ template: '【{game}】{title}', title: 'あ'.repeat(200), game: '', startedAt: '2026-12-27T14:00:00', matches: null });
  assert.equal([...none.title].length, 100);
  assert.deepEqual([none.read, none.chapters], [false, 0]);
});

// ---------------- 整理 ----------------

function makeShelf({ max = 100 * MB, used = 0 } = {}) {
  const bin = [];
  const matches = new MatchLog({ dir: null });
  const timelines = new Timelines({ config, matches, dir: path.join(dir, 'data', 'timelines') });
  const scenes = new SceneBook({ config, bus, matches, timelines, dir: path.join(dir, 'data', 'scenes'), resolveFile: async (f) => ({ file: f }) });
  const analyzer = { job: null, listResults: () => [{ file: 'known.mkv' }] };
  const sessions = { recent: () => [] };
  const trash = {
    binInfo: async () => ({ max, used }),
    putInBin: async (p) => {
      bin.push({ name: path.basename(p), files: fs.statSync(p).isDirectory() ? fs.readdirSync(p).sort() : null });
      fs.rmSync(p, { recursive: true });
    },
  };
  const uploader = makeUploader();
  const editor = new Editor({
    config, bus, store, busy: async () => '',
    tools: { findFont: () => 'f.ttc', pickEncoder: async () => [], freeBytes: () => 1e15, scanScreens: async () => ({ result: [], vs: [] }), makeCheck: async (_, o) => fs.writeFileSync(o.output, 'jpg'), hasAudio: async () => true, makePart: async (_, o) => (fs.writeFileSync(o.output, 'p'), fs.writeFileSync(o.sound, 's')), joinParts: async (_, o) => fs.writeFileSync(o.output, 'つないだ動画') },
  });
  const voice = { rows: [], load: (from, to) => voice.rows.filter((r) => r.time >= from && r.time <= to) };
  const shown = [];
  const shelf = new Shelf({ config, bus, sessions, timelines, scenes, analyzer, youtube: yt, store, uploader, editor, voice, recordDirs: async () => [path.join(dir, 'rec')], trash, show: (f) => shown.push(f) });
  return { shelf, bin, editor, voice, shown, scenes, timelines, analyzer, uploader, sessions };
}
const rec = (file) => ({ kind: 'recording', id: file });

test('整理: 配信ハブと関係のある録画だけを出し、ほかの動画は消せない', async () => {
  const { shelf, timelines, sessions } = makeShelf();
  const known = video('known.mkv', MB);
  const streamed = video('2026-12-27 22-58-58.mkv', MB);
  const read = video('read.mkv', MB);
  const family = video('family.mp4', MB);
  const sameName = video('changed.mkv', MB);
  shelf.onRecorded(known);
  sessions.recent = () => [{ title: '夜の配信', game: { name: 'スト6' }, recordings: [streamed, path.join(dir, 'gone.mkv')] }];
  const t = { version: VERSION, day: '2026-12-26', info: { duration: 500 }, matches: [match(20), match(200), match(400)] };
  timelines.save({ ...t, id: 't1', name: 'read.mkv', size: MB, startedAt: '2026-12-26T01:00:00.000Z' });
  timelines.save({ ...t, id: 't2', name: 'changed.mkv', size: MB + 1, startedAt: '2026-12-26T01:00:00.000Z' });
  const v = await shelf.view();
  assert.deepEqual(v.recordings.map((r) => r.name).sort(), ['2026-12-27 22-58-58.mkv', 'known.mkv', 'read.mkv']);
  assert.equal(v.recordings.find((r) => r.name === 'known.mkv').analyzed, true);
  assert.equal(v.recordings.find((r) => r.name === 'read.mkv').matches, 3);
  assert.equal(new VideoStore(store.file).data.recordings[0], known, '開き直しても覚えている');
  for (const f of [family, sameName, path.join(dir, 'data', 'secrets.json')]) {
    await assert.rejects(shelf.remove([rec(f)], [f]), /一覧にありません/);
    await assert.rejects(shelf.upload(ask(f)), /一覧にありません/);
    assert.ok(fs.existsSync(f));
  }
  const d = await shelf.draft(streamed);
  assert.equal(d.title, '【スト6】夜の配信 2026/12/27');
  assert.equal(d.read, false);
  assert.equal((await shelf.draft(read)).chapters, 4);
});

test('整理: 終わりの知らせがなかった録画も、このツールが書いたものなら出す。録画中のものは出さない', async () => {
  const { shelf } = makeShelf();
  const write = (name) => {
    const w = new Mp4Writer(path.join(dir, 'rec', name), { width: 640, height: 360, avcC: Buffer.alloc(7, 1), asc: Buffer.from([0x11, 0x90]) });
    for (let i = 0; i < 4; i++) w.write({ kind: 'v', key: i % 2 === 0, ts: i * 16667, data: Buffer.alloc(8) });
    return w;
  };
  const [cut, now] = [write('2026-12-31 09-00-55.mp4'), write('2026-12-31 11-00-00.mp4')];
  fs.closeSync(cut.fd); // 電源が切れたときと同じ
  video('family.mp4', MB);
  shelf.recordingNow = () => now.file;
  const names = async () => (await shelf.view()).recordings.map((r) => r.name);
  assert.deepEqual(await names(), ['2026-12-31 09-00-55.mp4']);
  now.close();
  shelf.recordingNow = () => null;
  assert.deepEqual(await names(), ['2026-12-31 11-00-00.mp4', '2026-12-31 09-00-55.mp4']);
});

test('整理: ごみ箱に入るものだけ入れる。入らないものは、別にはいと答えたときだけ完全に消す', async () => {
  const { shelf, bin } = makeShelf({ max: 5 * MB, used: 2 * MB });
  const [a, b, big] = [video('a.mkv', 2 * MB), video('b.mkv', 2 * MB), video('big.mkv', 6 * MB)];
  for (const f of [a, b, big]) shelf.onRecorded(f);
  const i = await shelf.inspect([a, b, big].map(rec));
  assert.deepEqual(i.items.map((x) => [x.fits, x.youtube.state]), [[true, 'none'], [true, 'none'], [false, 'none']]);
  assert.equal(i.bins[0].pushes, true, '2 + 2 + 2 は 5 をこえる');
  assert.equal((await shelf.inspect([rec(a)])).bins[0].pushes, false);
  const r = await shelf.remove([a, big].map(rec));
  assert.deepEqual([r.done.map((x) => x.name), r.failed.map((x) => x.name)], [['a.mkv'], ['big.mkv']]);
  assert.ok(fs.existsSync(big));
  assert.deepEqual(bin.map((x) => x.name), ['a.mkv']);
  const r2 = await shelf.remove([rec(big)], [big]);
  assert.equal(r2.done[0].bin, false);
  assert.ok(!fs.existsSync(big) && bin.length === 1);
  assert.ok(fs.existsSync(b));
});

test('整理: ごみ箱の大きさがわからないときは、入らないものとして扱う', async () => {
  const { shelf } = makeShelf({ max: null });
  const a = video('a.mkv', MB);
  shelf.onRecorded(a);
  assert.equal((await shelf.inspect([rec(a)])).items[0].fits, false);
  assert.match((await shelf.remove([rec(a)])).failed[0].error, /入らない大きさ/);
  assert.ok(fs.existsSync(a));
});

test('自分で投稿した印: 付け外しでき、開き直しても残る。片づけでは「投稿できている」とは扱わない', async () => {
  const { shelf } = makeShelf();
  const a = video('a.mp4', MB);
  shelf.onRecorded(a);
  await assert.rejects(shelf.posted(path.join(dir, 'data', 'secrets.json'), true), /一覧にありません/);
  await shelf.posted(a, true);
  assert.equal((await shelf.view()).recordings[0].posted, true);
  assert.equal(new VideoStore(store.file).isPosted(a), true);
  assert.equal((await shelf.inspect([rec(a)])).items[0].youtube.state, 'hand');
  await shelf.posted(a, false);
  assert.equal((await shelf.inspect([rec(a)])).items[0].youtube.state, 'none');
});

test('下書き: 録画だけの人・スト6 をしない人には、配信の題名やスト6 のタグを入れない', async () => {
  const { shelf } = makeShelf();
  const a = video('2026-12-30 20-00-00.mp4', MB);
  shelf.onRecorded(a);
  config.update({ guide: { use: 'record', sf6: false } });
  const d = await shelf.draft(a);
  assert.deepEqual([d.title, d.description], ['ゲームの録画 2026/12/30', '']);
});

test('整理: 使っている最中の録画は消さない', async () => {
  const { shelf, scenes, analyzer, uploader } = makeShelf();
  const a = video('a.mkv', MB);
  shelf.onRecorded(a);
  const refused = async (word) => {
    assert.match((await shelf.inspect([rec(a)])).items[0].using, word);
    assert.match((await shelf.remove([rec(a)], [a])).failed[0].error, word);
    assert.ok(fs.existsSync(a));
  };
  analyzer.job = { file: a };
  await refused(/分析している/);
  analyzer.job = null;
  scenes.queue = [a];
  await refused(/順番を待って/);
  scenes.queue = [];
  bus.setState({ recording: true });
  await refused(/録画している/);
  await assert.rejects(shelf.upload(ask(a)), /録画の途中/);
  bus.setState({ lastRecording: a }); // 録画が終わったと知らせが来た
  await shelf.upload(ask(a));
  await refused(/投稿が終わっていません/);
  await uploader.cancel();
});

test('整理: 「残す」の印を付けた録画は、「完全に消す」と答えても消さない。印は開き直しても残る', async () => {
  const { shelf } = makeShelf();
  const a = video('a.mkv', MB);
  shelf.onRecorded(a);
  await shelf.keep(a, true);
  assert.equal((await shelf.view()).recordings[0].keep, true);
  const saved = new VideoStore(store.file);
  assert.ok(saved.isKept(a) && saved.isKept(a.toUpperCase().replaceAll('\\', '/')), '書き方がちがっても同じ録画とみなす');
  assert.match((await shelf.inspect([rec(a)])).items[0].using, /残す/);
  assert.match((await shelf.remove([rec(a)], [a])).failed[0].error, /残す/);
  assert.ok(fs.existsSync(a));
  await assert.rejects(shelf.keep(path.join(dir, 'x.mkv'), true), /一覧にありません/);
  await shelf.keep(a, false);
  assert.equal((await shelf.remove([rec(a)])).done.length, 1);
});

test('整理: 待ち時間を切った動画を作り、チャプターつきの下書き・投稿・フォルダを開く・片づけができる', async () => {
  const { shelf, bin, editor, voice, shown, timelines } = makeShelf();
  const a = video('a.mkv', MB);
  shelf.onRecorded(a);
  await assert.rejects(shelf.preview(a), /試合に分けていません/);
  const start = Date.parse('2026-12-27T14:00:00.000Z');
  const m = (from, to) => ({ kind: 'ranked', from, to, me: 'リリー', opp: 'ケン', outcome: 'win', mrBefore: null, mr: null });
  const list = [m(60, 120), m(200, 260), m(400, 460)];
  const { find } = shelf;
  shelf.find = async (f) => ({ ...(await find.call(shelf, f)), startedAt: new Date(start).toISOString(), timeline: { place: 'hub', info: { width: 1920, height: 1080, duration: 600 } } });
  timelines.matchesOf = () => list;

  assert.deepEqual([(await shelf.preview(a)).length, (await shelf.preview(a)).unknownSec], [600, 600], '記録がなければ、切らない');
  await assert.rejects(shelf.edit(a), /切れる所がありません/);
  assert.equal((await shelf.preview(a, true)).length, 67 * 3);
  voice.rows = Array.from({ length: 601 }, (_, s) => ({ time: start + s * 1000 + 300, mic: -62, call: s === 330 ? -30 : -100 }));
  const p = await shelf.preview(a);
  assert.ok(p.voiceSec >= 1 && p.length > 201 && p.length < 212, '声のある所だけ、余分に残す');

  await shelf.edit(a);
  assert.match(shelf.using(a), /作っているところ/);
  await editor.running;
  const [made] = (await shelf.view()).edits;
  assert.deepEqual([made.matches, made.was, made.name], [3, 600, 'a 待ち時間なし.mp4']);
  const d = await shelf.draft(made.file, { results: true });
  assert.match(d.description, /^0:00 1\. リリー 対 ケン ○ 勝ち\n1:09 2\. /m);
  await shelf.openFolder(made.file);
  await assert.rejects(shelf.openFolder(path.join(dir, 'x.mp4')), /一覧にありません/);
  assert.deepEqual(shown, [made.file]);
  await shelf.upload(ask(made.file));
  await finished(shelf.uploader);
  assert.equal((await shelf.view()).edits[0].upload.state, 'done');
  site.videos.set('VS1', { uploadStatus: 'processed', privacyStatus: 'unlisted' });
  assert.equal((await shelf.remove([{ kind: 'edit', id: made.file }])).done.length, 1);
  assert.equal(bin[0].name, made.name);
  assert.deepEqual((await shelf.view()).edits, []);
  assert.ok(fs.existsSync(a), '元の録画は残る');
});

test('整理: 消す直前に、投稿した動画が今も YouTube にあるかを確かめる', async () => {
  const { shelf, uploader } = makeShelf();
  const a = video('a.mp4', MB);
  shelf.onRecorded(a);
  await shelf.upload(ask(a));
  await finished(uploader);
  const state = async () => (await shelf.inspect([rec(a)])).items[0].youtube.state;
  assert.equal(await state(), 'processing');
  site.videos.set('VS1', { uploadStatus: 'processed', privacyStatus: 'unlisted' });
  assert.equal(await state(), 'ok');
  site.videos.delete('VS1');
  assert.equal(await state(), 'missing');
  site.videos.set('VS1', { uploadStatus: 'rejected', rejectionReason: 'copyright' });
  assert.equal(await state(), 'failed');
  await site.stop();
  assert.equal(await state(), 'unknown', '確かめられないときは、そう言う');
  site = await new FakeYouTube().start();
});

test('中身を見る: 一覧にあるものだけに、1本ずつの札を渡す。録画中のものと、期限切れの札では見られない', async () => {
  const { shelf, scenes } = makeShelf();
  const known = video('watch.mp4', MB);
  const family = video('family-watch.mp4', MB);
  shelf.onRecorded(known);
  const { ticket } = await shelf.watch(rec(known));
  assert.equal(shelf.watching(ticket), known);
  assert.equal(shelf.watching('x'), null);
  for (const f of [family, path.join(dir, 'data', 'secrets.json')]) for (const kind of ['recording', 'edit', 'scenes']) await assert.rejects(shelf.watch({ kind, id: f }));
  shelf.recordingNow = () => known;
  await assert.rejects(shelf.watch(rec(known)), /録画の途中/);
  shelf.recordingNow = () => null;
  shelf.tickets.get(ticket).until = Date.now() - 1;
  assert.equal(shelf.watching(ticket), null);
  const first = (await shelf.watch(rec(known))).ticket;
  for (let i = 0; i < 20; i++) await shelf.watch(rec(known));
  assert.equal(shelf.watching(first), null, '札は増え続けない');
  const folder = path.join(dir, 'data', 'scenes', 'watch1');
  fs.mkdirSync(folder, { recursive: true });
  for (const n of ['s1', 's2', 'r1']) fs.writeFileSync(path.join(folder, `${n}.mp4`), n);
  const s = (id, from, more) => ({ id, match: 1, round: 1, from, to: from + 5, before: 90, after: 40, ...more });
  scenes.save({ id: 'watch1', name: '夜.mkv', startedAt: '2026-12-27T14:00:00.000Z', day: '2026-12-27', matches: { total: 1, lost: 1 }, scenes: [s('s2', 300, { match: 2 }), s('s1', 30), s('s3', 400)], rounds: [s('r1', 10)] });
  const got = [];
  for (const index of [0, 1, 2]) {
    const w = await shelf.watch({ kind: 'scenes', id: 'watch1', index });
    got.push([path.basename(shelf.watching(w.ticket)), w.count, w.label]);
  }
  assert.deepEqual(got, [['r1.mp4', 3, '1試合目・ラウンド1 全体'], ['s1.mp4', 3, '1試合目・ラウンド1 体力 90% → 40%'], ['s2.mp4', 3, '2試合目・ラウンド1 体力 90% → 40%']]);
  await assert.rejects(shelf.watch({ kind: 'scenes', id: 'watch1', index: 3 }), /見られる/);
  fs.rmSync(folder, { recursive: true });
});

test('整理: 場面の動画だけを1つにまとめて片づけ、画像・AI の答えは残す。失敗したら元に戻す', async () => {
  const { shelf, scenes, bin } = makeShelf();
  const folder = path.join(dir, 'data', 'scenes', 'run1');
  fs.mkdirSync(folder, { recursive: true });
  for (const n of ['s1.mp4', 's1.jpg', 'r1.mp4']) fs.writeFileSync(path.join(folder, n), 'x');
  scenes.save({ id: 'run1', name: '夜.mkv', startedAt: '2026-12-27T14:00:00.000Z', day: '2026-12-27', matches: { total: 1, lost: 1 }, scenes: [{ id: 's1', from: 0, to: 5, ask: { state: 'done', text: '答え' } }, { id: 's2', from: 5, to: 9 }], rounds: [{ id: 'r1' }] });
  assert.deepEqual((await shelf.view()).scenes.map((s) => [s.id, s.videos, s.size, s.asked]), [['run1', 2, 2, 1]]);
  const item = { kind: 'scenes', id: 'run1' };
  const good = shelf.trash.putInBin;
  shelf.trash.putInBin = async () => {
    throw new Error('だめ');
  };
  assert.equal((await shelf.remove([item])).failed[0].error, 'だめ');
  assert.deepEqual(fs.readdirSync(folder).sort(), ['index.json', 'r1.mp4', 's1.jpg', 's1.mp4']);
  shelf.trash.putInBin = good;
  assert.equal((await shelf.remove([item])).done.length, 1);
  assert.deepEqual(bin, [{ name: '場面の動画 夜', files: ['r1.mp4', 's1.mp4'] }]);
  assert.deepEqual(fs.readdirSync(folder).sort(), ['index.json', 's1.jpg']);
  const run = scenes.view('2026-12-27').runs[0];
  assert.ok(run.cleared);
  assert.equal(run.scenes[0].ask.text, '答え');
  await assert.rejects(scenes.ask('run1', 's2'), /消してある/);
  assert.equal((await shelf.view()).scenes.length, 0);
  for (const id of ['../..', 'nothing']) await assert.rejects(shelf.remove([{ kind: 'scenes', id }]));
});
