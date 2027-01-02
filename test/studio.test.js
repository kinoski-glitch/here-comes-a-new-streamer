// かんたん配信。本物のブラウザ・Twitch は使わず、偽物の受け口で確かめる
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findBack } from '../public/studio/face.js';
import { learnBase, SoundPace, Ways } from '../public/studio/encoder.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { FakeRtmp } from './helpers/fake-rtmp.js';
import { waitFor } from './helpers/wait.js';
import { amf, parseRtmp, readAmf, RtmpConnection } from '../src/studio/rtmp.js';
import { Publisher } from '../src/studio/publisher.js';
import { box, isOwnRecording, Mp4Writer } from '../src/studio/mp4.js';
import { browserArgs, findBrowser, parseScreens } from '../src/studio/windows.js';
import { defaultRecordDir, readPackets, StudioSoftware, recordName, studioScene, TWITCH_URL, YOUTUBE_URL } from '../src/studio/studio.js';
import { setBase } from '../src/names.js';
import { layoutWant } from '../src/layouts/layouts.js';
import { Config } from '../src/config.js';
import { StreamControl } from '../src/stream/control.js';
import { Bus } from '../src/bus.js';
import { fromXinput, readPad } from '../public/shared/controller.js';

process.env.HUB_QUIET = '1';
const avcC = Buffer.from([1, 0x64, 0, 0x2a, 0xff, 0xe1, 0, 2, 0x67, 0x64, 1, 0, 2, 0x68, 0xee]);
const asc = Buffer.from([0x11, 0x90]);
const HEAD = { width: 1920, height: 1080, fps: 60, videoKbps: 6000, avcC, asc, bytesPerSec: 770000 };
const pack = (kind, key, ts, data) => {
  const b = Buffer.alloc(14);
  b.write(kind);
  b[1] = key ? 1 : 0;
  b.writeDoubleLE(ts, 2);
  b.writeUInt32LE(data.length, 10);
  return Buffer.concat([b, data]);
};
const packet = (kind, key, ts, size = 10) => ({ kind, key, ts, data: Buffer.alloc(size, key ? 7 : 3) });

test('届いたかたまりを分ける。こわれた形は断る', () => {
  const two = Buffer.concat([pack('v', true, 1.5e6, Buffer.from('abc')), pack('a', false, 2e6, Buffer.from('de'))]);
  assert.deepEqual(readPackets(two).map((p) => [p.kind, p.key, p.ts, p.data.toString()]), [['v', true, 1.5e6, 'abc'], ['a', false, 2e6, 'de']]);
  assert.throws(() => readPackets(two.subarray(0, two.length - 1)), /正しくありません/);
  assert.throws(() => readPackets(pack('x', false, 0, Buffer.alloc(1))), /正しくありません/);
  assert.throws(() => readPackets(Buffer.concat(Array.from({ length: 300 }, () => pack('a', false, 0, Buffer.alloc(1))))), /正しくありません/);
});

test('RTMP の命令と、送り先の住所を読み書きする', () => {
  assert.deepEqual(readAmf(amf('connect', 1, null, { app: 'app', ok: true })), ['connect', 1, null, { app: 'app', ok: true }]);
  assert.equal(parseRtmp(TWITCH_URL).port, 443);
  assert.equal(parseRtmp('rtmp://a.example/live/x/').app, 'live/x');
  for (const bad of ['', 'http://a.example/app', 'rtmp://a.example', 'rtmp://a b/app']) assert.throws(() => parseRtmp(bad), /rtmp/);
});

test('送り先: キーフレームから 0 秒で始め、切れたらつなぎ直す', async (t) => {
  const site = await new FakeRtmp().start();
  t.after(() => site.stop());
  const p = new Publisher({ target: { id: 'x', name: '見本', url: site.url }, getKey: async () => 'good-key', timing: { retryMs: [10] } });
  t.after(() => p.stop());
  let asked = 0;
  p.on('need-key', () => (asked += 1));
  p.start(HEAD);
  await waitFor(() => p.state === 'live');
  p.write(packet('a', false, 900));
  p.write(packet('v', false, 1000));
  p.write(packet('v', true, 5_000_000, 9000)); // 何回かに分けて送る大きさ
  p.write(packet('a', false, 5_010_000));
  p.write(packet('v', false, 5_016_667));
  await waitFor(() => site.last.media.length === 5);
  assert.deepEqual(site.last.media.map((m) => [m.kind, m.ts, m.body[0], m.body[1]]), [['v', 0, 0x17, 0], ['a', 0, 0xaf, 0], ['v', 0, 0x17, 1], ['a', 10, 0xaf, 1], ['v', 17, 0x27, 1]]);
  assert.equal(site.last.media[2].body.length, 9005);
  assert.equal(site.last.meta.width, 1920);

  site.cut();
  await waitFor(() => site.sessions.length === 2 && p.state === 'live');
  assert.equal(asked, 2);
  p.write(packet('v', true, 9_000_000));
  await waitFor(() => site.last.media.length === 3);
  assert.equal(site.last.media[2].ts, 0);
  // 配信の画面を開き直しても、時刻は続きから
  p.write(packet('v', false, 9_100_000));
  p.reconfigure(HEAD);
  p.write(packet('v', true, 50));
  await waitFor(() => site.last.media.length === 7);
  assert.equal(site.last.media.at(-1).ts, 140);
  p.stop();
  await waitFor(() => site.last.ended);
});

test('送り先: つないでも、すぐ切られるのが続いたら知らせ、続きすぎたらやめる。落ち着いたら元に戻す', async (t) => {
  const site = await new FakeRtmp().start();
  t.after(() => site.stop());
  const make = (timing) => {
    const p = new Publisher({ target: { id: 'x', name: '見本', url: site.url }, getKey: async () => 'good-key', timing: { retryMs: [5], ...timing } });
    t.after(() => p.stop());
    p.start(HEAD);
    return p;
  };
  const cut = async (p) => {
    const n = site.sessions.length;
    site.cut();
    await waitFor(() => p.state === 'failed' || (site.sessions.length > n && p.state === 'live'));
  };
  const p = make({ giveUp: 5 });
  await waitFor(() => p.state === 'live');
  await cut(p);
  await cut(p);
  assert.deepEqual([p.view().shaky, p.view().error], [false, null]);
  await cut(p);
  assert.equal(p.state, 'live');
  assert.equal(p.view().shaky, true);
  assert.match(p.view().error, /すぐ切られています/);
  for (let i = 0; i < 3; i++) await cut(p);
  assert.equal(p.state, 'failed');

  const q = make({ steadyMs: 150 });
  await waitFor(() => q.state === 'live');
  for (let i = 0; i < 3; i++) await cut(q);
  assert.equal(q.view().shaky, true);
  await waitFor(() => !q.view().shaky);
  assert.deepEqual([q.state, q.tries, q.error], ['live', 0, null]);
});

test('送り先: 鍵がちがうときはくり返さず、鍵を文に出さない。詰まったら次のキーフレームまで捨てる', async (t) => {
  const site = await new FakeRtmp().start();
  t.after(() => site.stop());
  const p = new Publisher({ target: { id: 'x', name: '見本', url: site.url }, getKey: async () => 'himitsu-no-kagi', timing: { retryMs: [5] } });
  p.start(HEAD);
  await waitFor(() => p.state === 'failed');
  assert.equal(site.sessions.length, 3);
  assert.match(p.view().error, /断られました/);
  assert.ok(!JSON.stringify(p.view()).includes('himitsu'));

  const sent = [];
  const q = new Publisher({ target: { id: 'y', name: '見本', url: site.url }, getKey: async () => '' });
  q.config = HEAD;
  q.state = 'live';
  q.base = null;
  q.offset = q.last = 0;
  q.conn = { live: true, waiting: 0, meta() {}, video: (ts, b) => sent.push(b[0]), audio() {}, close() {} };
  q.write(packet('v', true, 0));
  q.conn.waiting = HEAD.bytesPerSec * 4;
  q.write(packet('v', false, 1e4));
  q.conn.waiting = 0;
  q.write(packet('v', false, 2e4)); // すいても、キーフレームまでは送らない
  q.write(packet('v', true, 3e4));
  assert.deepEqual(sent, [0x17, 0x17, 0x17]);
  assert.equal(q.dropped, 2);
});

// MP4 の、いちばん外の箱の名前
const boxes = (file) => {
  const b = fs.readFileSync(file);
  const out = [];
  for (let at = 0; at < b.length;) {
    const n = b.readUInt32BE(at);
    out.push(b.toString('latin1', at + 4, at + 8));
    at += n === 1 ? Number(b.readBigUInt64BE(at + 8)) : n;
  }
  return out;
};

test('録画: キーフレームから書き、閉じると全体の目次が付く。映像がなければファイルを残さない', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-studio-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'a.mp4');
  const w = new Mp4Writer(file, HEAD);
  for (let i = 0; i < 300; i++) {
    w.write(packet('v', i % 120 === 0, 1e6 + i * 16667, 50));
    w.write(packet('a', false, 1e6 + i * 21333, 20));
  }
  assert.ok(boxes(file).includes('moof'), '途中で落ちても見られる形で書いている');
  assert.equal(w.close(), file);
  assert.deepEqual(boxes(file).slice(0, 1), ['ftyp']);
  assert.equal(boxes(file).at(-1), 'moov');
  assert.ok(w.seconds > 4.9 && w.seconds < 7);

  const none = path.join(dir, 'b.mp4');
  assert.equal(new Mp4Writer(none, HEAD).close(), null);
  assert.ok(!fs.existsSync(none));

  assert.ok(isOwnRecording(file));
  const other = path.join(dir, 'other.mp4');
  fs.writeFileSync(other, Buffer.concat([box('ftyp', Buffer.from('isom\0\0\x02\0isomiso2avc1mp41', 'latin1')), box('free')]));
  assert.ok(!isOwnRecording(other) && !isOwnRecording(none), 'ほかのソフトの動画や、ないファイル');
});

// 30分くらいより長い録画が閉じられず、一覧に出なかったことがある(2026年12月31日)
test('録画: 1時間を超えても閉じられる。仕上げに失敗しても、書けた所までのファイルとして返す', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-long-'));
  const file = path.join(dir, 'long.mp4');
  const w = new Mp4Writer(file, HEAD);
  const frames = 65 * 3600;
  for (let i = 0; i < frames; i++) {
    w.write({ kind: 'v', key: i % 120 === 0, ts: i * 16667, data: Buffer.alloc(4) });
    w.write({ kind: 'a', key: true, ts: i * 16667, data: Buffer.alloc(4) });
  }
  assert.ok(isOwnRecording(file), '途中で落ちた録画も見分けられる');
  assert.equal(w.close(), file);
  assert.equal(w.error, undefined);
  assert.deepEqual(boxes(file), ['ftyp', 'mdat', 'moov']);

  const bad = new Mp4Writer(path.join(dir, 'bad.mp4'), HEAD);
  for (let i = 0; i < 240; i++) bad.write({ kind: 'v', key: i % 120 === 0, ts: i * 16667, data: Buffer.alloc(4) });
  const put = bad.put.bind(bad);
  bad.put = (b) => {
    if (b.toString('latin1', 4, 8) !== 'moov') return put(b);
    put(b.subarray(0, 100));
    throw new Error('空きがありません');
  };
  assert.equal(bad.close(), bad.file);
  assert.match(bad.error.message, /空き/);
  assert.equal(boxes(bad.file).at(-1), 'mdat', '書きかけの目次を残さない');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('ブラウザ: Edge を先に探し、専用のプロフィールで開く', () => {
  const env = { 'ProgramFiles(x86)': 'C:\\P86', ProgramFiles: 'C:\\P', LOCALAPPDATA: 'C:\\L' };
  assert.equal(findBrowser(env, (p) => p.includes('chrome')), 'C:\\P86\\Google\\Chrome\\Application\\chrome.exe');
  assert.match(findBrowser(env, () => true), /msedge/);
  assert.equal(findBrowser(env, () => false), null);
  const args = browserArgs({ url: 'http://127.0.0.1:1/studio/', profile: 'C:\\x', title: 'スト6' });
  assert.ok(args.includes('--user-data-dir=C:\\x') && args.includes('--auto-select-window-capture-source-by-title=スト6'));
  assert.ok(!browserArgs({ url: 'a', profile: 'b' }).some((a) => a.includes('auto-select')));
});

const SF6 = { pid: 10, exe: 'StreetFighter6.exe', title: 'Street Fighter 6' };
const WINDOWS = [SF6, { pid: 20, exe: 'Other.exe', title: 'ほか' }];
const SCREENS = [{ id: 1, no: 1, title: 'メインの画面(2560×1440)' }, { id: 0, no: 2, title: '右の画面(2560×1440)' }];
async function setup(t, { studio = {}, secrets = {}, twitchKey = async () => 'good-key', twitchTitle, timing = {}, freeBytes = async () => 1e12 } = {}) {
  const site = await new FakeRtmp().start();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-studio-'));
  const bus = new Bus();
  bus.setState({ game: { current: { exe: 'StreetFighter6.exe', category: 'Street Fighter 6' } } });
  const settings = { studio: { toTwitch: false, toSecond: true, secondName: 'X', secondUrl: site.url, quality: '1080p60', record: true, recordDir: dir, micDevice: '', micVolume: 1, gameVolume: 1, face: 'none', camera: '', cameraKey: 'none', audioDelayMs: 0, ...studio } };
  const opened = [];
  const clock = { now: 1e12 };
  const pads = [];
  const pages = []; // いつものブラウザで開いたページ
  const windows = []; // 開いたブラウザ
  const asks = []; // 出した小さな窓
  const kid = () => Object.assign(new EventEmitter(), { stdout: new EventEmitter(), killed: false, kill() { this.killed = true; } });
  const s = new StudioSoftware({
    config: { settings, getSecret: (k) => ({ secondStreamKey: 'good-key', ...secrets })[k] || '' }, bus, port: 8910, dataDir: dir, twitchKey, twitchTitle,
    layout: () => ({ game: [0, 0, 1920, 1080], avatar: null, cut: false }),
    tools: { openPage: async (...a) => void pages.push(a), freeBytes, listWindows: async () => WINDOWS, listScreens: async () => SCREENS, openBrowser: (o) => (opened.push(o), windows.push(kid()), windows.at(-1)), appAudio: (pid) => Object.assign(kid(), { pid }), minimize: async () => {}, ask: (o) => (asks.push(Object.assign(kid(), o)), asks.at(-1)), padInput: () => (pads.push(kid()), pads.at(-1)), now: () => clock.now },
    timing: { checkMs: 1e6, configMs: 200, blurMs: 200, shotMs: 50, ...timing },
  });
  const seen = { status: 0, recorded: [], events: [] };
  await s.watch({ onStatus: () => (seen.status += 1), onScene: () => {}, onAudio: () => {}, onRecorded: (f) => seen.recorded.push(f) });
  for (const e of ['connected', 'disconnected', 'failed']) s.on(e, (m) => seen.events.push([e, m]));
  s.start();
  t.after(async () => {
    s.stop();
    await site.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const head = (session = 'one') => s.setHead({ avcC: avcC.toString('base64'), asc: asc.toString('base64'), session });
  return { s, site, dir, windows, asks, pads, pages, bus, settings, opened, clock, seen, head };
}

test('ゲームの窓を選んで開き、準備ができたら配信と録画をする', async (t) => {
  const { s, site, seen, opened, head, bus } = await setup(t);
  assert.deepEqual(await s.open(), { game: { exe: 'StreetFighter6.exe', title: 'Street Fighter 6' } });
  assert.equal(opened[0].title, 'Street Fighter 6');
  assert.equal(s.audio.pid, 10);
  await assert.rejects(s.startStream(), /先に/);
  s.hello({ ready: false });
  assert.equal(s.state().ready, false);
  s.hello({ ready: true, video: true, mics: ['マイク', 5], level: { mic: 9 } });
  assert.deepEqual(seen.events.at(-1), ['connected', undefined]);
  assert.deepEqual(s.state().page.mics, ['マイク']);
  assert.equal(s.state().page.level.mic, 1);

  const asks = [];
  bus.on('studio', (v) => asks.push(v.key ? 'key' : v.encode));
  const going = s.startStream();
  head();
  await going;
  await waitFor(() => s.outs[0].state === 'live');
  assert.ok(asks.includes(true) && asks.includes('key'));
  const st = await s.status();
  assert.ok(st.streaming && st.recording && st.since);
  s.push(Buffer.concat([pack('v', true, 1e6, Buffer.alloc(100)), pack('a', false, 1.01e6, Buffer.alloc(20)), pack('v', false, 1.016e6, Buffer.alloc(50))]));
  await waitFor(() => site.last.media.length === 5);
  assert.ok(!JSON.stringify(s.state()).includes('good-key'));

  await s.stopStream();
  assert.deepEqual(await s.status(), { streaming: false, recording: false, since: null });
  assert.equal(seen.recorded.length, 1);
  assert.ok(fs.statSync(seen.recorded[0]).size > 500);
  await waitFor(() => site.last.ended);
});

test('コントローラー: 配信の画面が開いているあいだ、こちらで読んで入力表示に渡す', async (t) => {
  const { s, bus, pads } = await setup(t, { timing: { audioRetryMs: 5 } });
  const got = [];
  bus.on('pad', (v) => got.push(v));
  assert.equal(pads.length, 0);
  s.hello({ ready: false });
  s.hello({ ready: true });
  assert.equal(pads.length, 1, '何度知らせが来ても、1つだけ動かす');
  pads[0].stdout.emit('data', Buffer.from('4096 0 0 0 0 0 0\n0 0 25'));
  pads[0].stdout.emit('data', Buffer.from('5 -32 0 0 0\r\nこわれた行\n-\n'));
  assert.deepEqual(got, [[4096, 0, 0, 0, 0, 0, 0], [0, 0, 255, -32, 0, 0, 0], null]);
  pads[0].emit('exit');
  await waitFor(() => pads.length === 2); // 止まったら、動かし直す
  s.lost('閉じた');
  assert.ok(pads[1].killed);
  pads[1].emit('exit');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(pads.length, 2, '閉じたあとは動かさない');
});

test('コントローラー: 読んだ値を、ブラウザのコントローラーと同じ形にする', () => {
  const cfg = { layout: 'leverless', scheme: 'classic' };
  const read = (v) => {
    const r = readPad(fromXinput(v), cfg);
    return [r.dir, r.history.map((k) => k.label)];
  };
  assert.deepEqual(read([0, 0, 0, 0, 0, 0, 0]), [5, []]);
  assert.deepEqual(read([0x4000 | 0x1000, 0, 0, 0, 0, 0, 0]), [5, ['LP', 'LK']]);
  assert.deepEqual(read([0x100 | 2 | 8, 0, 255, 0, 0, 0, 0]), [3, ['HP', 'HK']]);
  assert.deepEqual(read([1, 255, 10, 0, 0, 0, 0]), [8, ['MP', 'MK']]);
  assert.deepEqual(read([0, 0, 0, -32, 32, 0, 0]), [7, []]); // スティックの上は、上
  assert.equal(fromXinput(null), null);
});

test('始める前に、足りないものを伝える', async (t) => {
  const { s, settings } = await setup(t, { twitchKey: async () => { throw new Error('Twitch にログインしていません'); } });
  await assert.rejects(s.open({ pid: 999 }), /もうありません/);
  s.hello({ ready: true });
  settings.studio.toSecond = false;
  await assert.rejects(s.startStream(), /送り先が選ばれていません/);
  settings.studio.toTwitch = true;
  await assert.rejects(s.startStream(), /ログイン/);
  assert.equal(s.view().encode, false);
  await assert.rejects(s.startRecord(), /映像が届きません/);
  assert.equal(s.view().encode, false);
});

test('YouTube は、鍵だけで送り先になる。Twitch なしでも、ほかと一緒でもよい', async (t) => {
  const { s, settings } = await setup(t, { studio: { toYoutube: true, toSecond: false } });
  s.hello({ ready: true });
  await assert.rejects(s.startStream(), /YouTube の鍵/);
  assert.equal(s.want.stream, false);
  const { getSecret } = s.config;
  s.config.getSecret = (k) => (k === 'youtubeStreamKey' ? 'yt-key' : getSecret(k));
  const [only, ...rest] = s.targets();
  assert.deepEqual([only.target, rest.length], [{ id: 'youtube', name: 'YouTube', url: YOUTUBE_URL }, 0]);
  assert.equal(await only.getKey(), 'yt-key');
  assert.deepEqual(parseRtmp(YOUTUBE_URL), { secure: true, host: 'a.rtmps.youtube.com', port: 443, app: 'live2', tcUrl: 'rtmps://a.rtmps.youtube.com:443/live2' });
  Object.assign(settings.studio, { toTwitch: true, toSecond: true });
  assert.deepEqual(s.targets().map((x) => x.target.id), ['twitch', 'youtube', 'second']);
});

test('1つだけ断られても、ほかは続ける。鍵を直したら、そこだけつなぎ直せる', async (t) => {
  const { s, site, head } = await setup(t, { studio: { toYoutube: true } });
  const yt = await new FakeRtmp({ key: 'yt-good', silent: true }).start();
  t.after(() => yt.stop());
  let key = 'yt-bad';
  const targets = s.targets.bind(s);
  s.targets = () => targets().map((x) => (x.target.id === 'youtube' ? { target: { ...x.target, url: yt.url }, getKey: async () => key } : x));
  s.config.getSecret = (k) => ({ secondStreamKey: 'good-key', youtubeStreamKey: key })[k] || '';
  s.hello({ ready: true });
  await assert.rejects(s.retryOut('youtube'), /ありません/);
  const going = s.startStream();
  head();
  await going;
  const out = (id) => s.state().outs.find((o) => o.id === id);
  await waitFor(() => out('youtube').state === 'failed', { timeoutMs: 6000 });
  assert.match(out('youtube').error, /鍵.*コピーし直して/);
  assert.equal(out('second').state, 'live');
  await assert.rejects(s.retryOut('second'), /ありません/);
  key = 'yt-good';
  await s.retryOut('youtube');
  await waitFor(() => out('youtube').state === 'live');
  s.push(pack('v', true, 1e6, Buffer.alloc(100)));
  await waitFor(() => yt.last.media.length > 0 && site.last.media.length > 0);
  assert.equal(site.sessions.length, 1, 'ほかの送り先は切らない');
  assert.ok(!JSON.stringify(s.state()).includes('yt-'));
});

test('Twitch に送るときは、タイトルを入れてから始める。入れられなくても始める', async (t) => {
  const did = [];
  const { s, settings, head } = await setup(t, { twitchTitle: async () => { did.push('title'); throw new Error('だめ'); } });
  s.hello({ ready: true });
  head();
  await s.startStream();
  assert.deepEqual(did, [], 'Twitch に送らないときは変えない');
  s.stopStream();
  settings.studio.toTwitch = true;
  settings.studio.toSecond = false;
  s.connect = () => { throw new Error('外にはつながない'); };
  await s.startStream();
  assert.deepEqual(did, ['title']);
  assert.equal(s.want.stream, true);
  s.stopStream();
});

test('配信中に画面が閉じたら開き直して続け、配信していなければ切れたと伝える', async (t) => {
  const { s, site, seen, opened, head, clock } = await setup(t);
  await s.open();
  s.hello({ ready: true });
  head();
  await s.startStream();
  await waitFor(() => s.outs[0].state === 'live');
  s.push(pack('v', true, 1e6, Buffer.alloc(100)));
  clock.now += 20000;
  s.check();
  await waitFor(() => opened.length === 2);
  s.hello({ ready: false }); // 新しい画面の準備中も、配信は続いている
  assert.ok(s.liveSince);
  s.hello({ ready: true });
  head('two');
  s.push(pack('v', true, 5, Buffer.alloc(100)));
  await waitFor(() => site.last.media.length >= 6);
  assert.equal(site.sessions.length, 1);
  assert.equal(seen.recorded.length, 1, '録画は次のファイルに続く');
  assert.ok(s.writer);

  s.stopStream();
  clock.now += 20000;
  s.check();
  assert.equal(seen.events.at(-1)[0], 'disconnected');
  // 前の画面が残ったまま、新しい画面が開いても、返事ができる
  s.hello({ ready: true });
  assert.equal(s.hello({ ready: false }).scene, 'main');
  assert.equal(s.state().open, true);
});

test('開き直すあいだに、前の画面から返事が届いても、配信を止めない', async (t) => {
  const { s, site, opened, head } = await setup(t);
  await s.open();
  s.hello({ ready: false });
  s.hello({ ready: true });
  head();
  await s.startStream();
  await waitFor(() => s.outs[0].state === 'live');
  const list = s.tools.listWindows;
  s.tools.listWindows = async () => {
    s.hello({ ready: true }); // 窓の一覧を待つあいだ、前の画面はまだ動いている
    return list();
  };
  await s.reopen();
  s.hello({ ready: true }); // 閉じる直前に送った返事が、あとから届く
  assert.equal(opened.length, 2);
  s.hello({ ready: false });
  assert.ok(s.liveSince, '配信は続いている');
  s.hello({ ready: true });
  assert.equal(s.again, null);
  head('two');
  assert.equal(site.sessions.length, 1);
  await assert.rejects(s.reopen({ pid: 999 }), /もうありません/);
  assert.equal(s.again, null, '開き直せなければ、前の画面のまま続ける');
  s.hello({ ready: true });
  assert.ok(s.liveSince);
});

test('窓を × で閉じたら: 録画だけなら止めて保存する。落ちたときは、開き直して続ける', async (t) => {
  const { s, seen, opened, windows, asks, head, clock } = await setup(t);
  const start = async (session) => {
    s.hello({ ready: false });
    s.hello({ ready: true });
    head(session);
    if (!s.writer) await s.startRecord();
    s.push(pack('v', true, 1e6, Buffer.alloc(100)));
  };
  await s.open({ pid: 20 });
  await start('one');
  WINDOWS.shift(); // 遊んでいるゲームの窓はない
  t.after(() => WINDOWS.unshift(SF6));
  windows[0].emit('exit', 1); // 落ちた
  assert.ok(s.writer);
  clock.now += 20000;
  s.check();
  await waitFor(() => opened.length === 2);
  assert.equal(opened[1].title, 'ほか', '手で選んだ窓を、そのまま映す');
  await start('two');
  assert.equal(seen.recorded.length, 1);
  windows[1].emit('exit', 0); // × で閉じた
  assert.deepEqual([s.state().record, s.state().open, s.state().closed, s.want.record], [false, false, 'record', false]);
  assert.equal(seen.recorded.length, 2, '保存する');
  assert.deepEqual(seen.events.at(-1), ['disconnected', null], 'エラーにはしない');
  clock.now += 20000;
  s.check();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(opened.length, 2, '開き直さない');
  // 小さな窓は、× で閉じたときだけ出す。「続きを録画する」で、同じ窓を別のファイルに録る
  assert.equal(asks.length, 1);
  assert.match(asks[0].text, /保存しました/);
  asks[0].emit('exit', 10);
  await waitFor(() => opened.length === 3);
  assert.equal(opened[2].title, 'ほか');
  s.hello({ ready: false });
  s.hello({ ready: true });
  await waitFor(() => s.want.record);
  head('three');
  await waitFor(() => s.writer);
  s.push(pack('v', true, 1e6, Buffer.alloc(100)));
  windows[2].emit('exit', 0);
  assert.equal(seen.recorded.length, 3);
  asks[1].emit('exit', 0); // OK
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(opened.length, 3);
  // 何もしていないときに閉じるのは、ふつうのこと
  await s.open();
  s.hello({ ready: false });
  windows[3].emit('exit', 0);
  assert.deepEqual([s.state().open, s.state().closed, asks.length], [false, null, 2]);
});

test('窓を × で閉じたら: 配信中は1回だけ開き直し、すぐまた閉じたら止める', async (t) => {
  const { s, site, seen, opened, windows, asks, head, clock } = await setup(t);
  const ready = (session) => {
    s.hello({ ready: false });
    s.hello({ ready: true });
    head(session);
  };
  await s.open();
  ready('one');
  await s.startStream();
  await waitFor(() => s.outs[0].state === 'live');
  s.push(pack('v', true, 1e6, Buffer.alloc(100)));
  windows[0].emit('exit', 0);
  await waitFor(() => opened.length === 2);
  ready('two');
  assert.ok(s.liveSince && s.writer, '続ける');
  assert.match(asks[0].text, /配信は続いています/);
  asks[0].emit('exit', 0); // このまま続ける
  assert.ok(s.want.stream);
  clock.now += 90000; // しばらくたってから閉じたのは、またうっかりかもしれない
  windows[1].emit('exit', 0);
  await waitFor(() => opened.length === 3);
  s.hello({ ready: false });
  clock.now += 5000;
  windows[2].emit('exit', 0); // 準備のとちゅうでも、閉じたら止める
  assert.deepEqual([s.want.stream, s.want.record, s.state().closed, s.liveSince], [false, false, 'stream', null]);
  await waitFor(() => site.last.ended);
  assert.equal(seen.events.at(-1)[0], 'disconnected');
  assert.ok(asks.length === 2 && asks[1].killed, '出ていた窓は消す');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(opened.length, 3);
  // 小さな窓の「配信を止める」
  await s.open();
  ready('four');
  await s.startStream();
  windows[3].emit('exit', 0);
  await waitFor(() => opened.length === 5);
  asks[2].emit('exit', 10);
  await waitFor(() => !s.want.stream);
  assert.equal(s.state().open, false);
  // 前の窓が残っていて、新しいプログラムがすぐ終わったときは、閉じたとはみなさない
  await s.open();
  s.hello({ ready: true });
  windows.at(-1).emit('exit', 0);
  assert.equal(s.state().open, true);
});

test('ゲームが変わったら、映す窓を変える。手で選んだ窓は、ゲームが変わるまでそのまま', async (t) => {
  const { s, opened, bus, clock } = await setup(t);
  const tick = async () => {
    clock.now += 6000;
    s.check();
    await new Promise((r) => setTimeout(r, 5));
  };
  await s.open({ pid: 20 });
  await tick();
  await tick();
  assert.equal(opened.length, 1);
  bus.setState({ game: { current: { exe: 'Next.exe', category: 'Next' } } });
  await tick();
  assert.equal(opened.length, 1, 'まだ窓が出ていない');
  WINDOWS.push({ pid: 30, exe: 'Next-Win64-Shipping.exe', title: 'Next' });
  await tick();
  WINDOWS.pop();
  assert.equal(opened.at(-1).title, 'Next');
  await tick();
  assert.equal(opened.length, 2);
});

test('シーン・ミュート・ネタバレ隠し。隠せたと画面が言うまで、隠したことにしない', async (t) => {
  const { s, bus } = await setup(t);
  s.hello({ ready: true });
  await s.setScene('afk');
  assert.equal(await s.activeScene(), 'afk');
  await assert.rejects(s.setScene('zz'), /ありません/);
  await s.setMuted('mic', true);
  assert.equal(s.view().muted.mic, true);
  const scene = studioScene(s);
  assert.equal(await scene.setBlur(null, true), false, '返事がない');
  bus.on('studio', (v) => setTimeout(() => s.hello({ ready: true, blur: v.blur })));
  assert.equal(await scene.setBlur(null, true), true);
  assert.equal(await scene.setBlur(null, false), false);
});

test('回線が細いときは画質を下げ、落ち着いたら戻す', async (t) => {
  const { s, clock } = await setup(t);
  s.liveSince = 'x';
  s.outs = [{ waitingSec: 2, stop() {}, view: () => ({}), target: {} }];
  s.check();
  assert.equal(s.view().quality.videoKbps, 4500);
  s.check(); // すぐには、くり返さない
  assert.equal(s.rate, 0.75);
  s.outs[0].waitingSec = 0;
  clock.now += 6000;
  s.check();
  assert.equal(s.rate, 0.8);
});

test('フォルダとシーン: 名前が決まる前から使っている人も「配信者現る」。Streamlabs・OBS のシーンの名前は変えない', async (t) => {
  const { s } = await setup(t);
  setBase('配信ハブ'); // Streamlabs・OBS に作ったシーンの名前
  t.after(() => setBase('配信者現る'));
  assert.equal(defaultRecordDir('家'), path.join('家', 'Videos', '配信者現る'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-name-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const old = { sceneMain: '配信ハブ', sceneAfk: '配信ハブ 離席中' };
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ broadcast: { software: 'studio', sceneBase: '配信ハブ' }, studio: old, streamlabs: old, obs: old }));
  const { settings } = new Config(home).load();
  assert.deepEqual((await s.getScenes()).map((x) => x.name), [settings.studio.sceneMain, settings.studio.sceneAfk], '離席のボタンは、この名前でシーンを探す');
  assert.equal(settings.studio.sceneAfk, '配信者現る 離席中');
  assert.equal(studioScene(s).sceneName, '配信者現る');
  for (const k of ['streamlabs', 'obs']) assert.deepEqual([settings[k].sceneMain, settings[k].sceneAfk], ['配信ハブ', '配信ハブ 離席中']);
});

test('録画のファイル名', () => assert.equal(recordName(new Date(2026, 0, 2, 3, 4, 5)), '2026-01-02 03-04-05.mp4'));

test('スマホから始める: 画面がまだなら開いて、準備ができたら最小化してから録る', async (t) => {
  const { s, opened, head } = await setup(t, { timing: { readyMs: 300, micMs: 60, stepMs: 5, configMs: 1000 } });
  const hidden = [];
  s.tools.minimize = async (pid) => hidden.push(pid);
  await assert.rejects(s.output('record', true), /準備ができていません/);
  assert.equal(opened.length, 1);
  s.child.pid = 77;
  s.hello({ ready: true, micAsk: true });
  s.lost('試し');
  const waiting = s.output('record', true);
  s.hello({ ready: true, micAsk: true });
  await assert.rejects(waiting, /「許可」/, 'マイクの許可を待っているあいだは、隠さない');
  assert.deepEqual(hidden, []);
  s.lost('試し');
  const going = s.output('record', true);
  s.hello({ ready: true });
  await waitFor(() => s.want.record);
  head();
  await going;
  assert.deepEqual([hidden, opened.length, (await s.status()).recording], [[77], 1, true]);
  await s.output('record', false);
  assert.equal((await s.status()).recording, false);
});

test('スマホから配信を始める: つながるまで待つ。断られたら、理由を返す', async (t) => {
  const { s, head } = await setup(t, { timing: { stepMs: 5 } });
  s.hello({ ready: true });
  head();
  await s.output('stream', true);
  assert.equal((await s.status()).streaming, true);
  await s.output('stream', false);
  s.config.getSecret = () => 'bad-key';
  await assert.rejects(s.output('stream', true), /X: /);
  assert.equal(s.want.stream, false);
});

test('配信のお知らせの URL は、本当に送っている所だけ', () => {
  const links = (software, studio, youtube = { channelId: 'UCabc' }) => StreamControl.prototype.liveLinks.call({ s: { broadcast: { software }, studio, twitch: { enabled: true, login: 'me' }, youtube } });
  const [tw, yt] = ['https://www.twitch.tv/me', 'https://www.youtube.com/channel/UCabc/live'];
  assert.deepEqual(links('studio', { toTwitch: true, toYoutube: true }), [tw, yt]);
  assert.deepEqual(links('studio', { toTwitch: false, toYoutube: true }), [yt]);
  assert.deepEqual(links('studio', { toTwitch: false, toYoutube: true }, { channelId: '' }), []);
  assert.deepEqual(links('obs', { toTwitch: false, toYoutube: true }), [tw], 'ほかの配信ソフトでは、かんたん配信の送り先を見ない');
});

test('止めたら配信の画面を閉じ、送り先の結果は、うまくいった所も全部残す', async (t) => {
  const { s, bus, opened, head } = await setup(t, { studio: { toYoutube: true }, secrets: { youtubeStreamKey: 'yt-bad' } });
  const yt = await new FakeRtmp({ key: 'yt-good', silent: true }).start();
  t.after(() => yt.stop());
  const targets = s.targets.bind(s);
  s.targets = () => targets().map((x) => (x.target.id === 'youtube' ? { ...x, target: { ...x.target, url: yt.url } } : x));
  const told = [];
  const publish = bus.publish.bind(bus);
  bus.publish = (topic, v) => (topic === 'studio-state' && told.push(v), publish(topic, v));
  await s.open();
  const child = s.child;
  s.hello({ ready: true });
  head();
  await s.startStream();
  await s.startRecord().catch(() => {}); // 設定で、もう始まっている
  const state = (id) => s.state().outs.find((o) => o.id === id)?.state;
  await waitFor(() => state('youtube') === 'failed' && state('second') === 'live', { timeoutMs: 6000 });
  s.stopStream();
  assert.ok(child.killed);
  assert.deepEqual(s.state().outs.map((o) => [o.id, o.state, Boolean(o.error)]), [['youtube', 'failed', true], ['second', 'stopped', false]]);
  assert.ok(told.every((v) => !v.ready || v.page), '画面がないのに「準備ができた」と伝えない');
  assert.deepEqual([told.at(-1).open, told.at(-1).ready], [false, false]);

  // 録画だけが続いているあいだは閉じない
  s.config.settings.studio.toYoutube = false;
  s.config.settings.studio.record = false;
  await s.open();
  s.hello({ ready: true });
  head('two');
  await s.startStream();
  assert.deepEqual(s.state().outs.map((o) => o.id), ['second'], '前の結果は消える');
  await s.startRecord();
  s.stopStream();
  assert.equal(s.child.killed, false);
  const last = s.child;
  s.stopRecord();
  assert.ok(last.killed);
  assert.equal(opened.length, 2);
});

test('パネルの小窓: 見ているあいだだけ絵をもらい、古い絵は出さない', async (t) => {
  const { s, clock } = await setup(t);
  s.hello({ ready: true });
  assert.equal(s.view().preview, false);
  assert.equal(s.seePreview(), null);
  assert.equal(s.view().preview, true);
  const jpeg = Buffer.from([0xff, 0xd8, 1, 2]);
  s.setPreview(jpeg);
  assert.equal((await s.nextPreview(0)).data, jpeg);
  // 同じ絵は渡さず、次の絵を待つ
  const next = s.nextPreview(1);
  s.setPreview(Buffer.from([0xff, 0xd8, 3]));
  assert.equal((await next).n, 2);
  assert.equal(await s.nextPreview(2), null, '待っても来なければ、中身なし');
  assert.throws(() => s.setPreview(Buffer.from('<svg>')), /正しくありません/);
  clock.now += 6000;
  assert.equal(s.view().preview, false);
  assert.equal(s.seePreview(), null);
});

test('手で選んだ並びは、そのゲームのあいだだけ使う', () => {
  const game = (category) => ({ current: category ? { category } : null });
  const layoutPick = { kind: 'title', id: 'street-fighter-6', category: '' };
  assert.deepEqual(layoutWant({ layoutPick, game: game() }), { title: 'street-fighter-6', category: undefined });
  assert.deepEqual(layoutWant({ layoutPick, game: game('Minecraft') }), { category: 'Minecraft' });
  assert.deepEqual(layoutWant({ layoutPick: null, game: game('Minecraft') }), { category: 'Minecraft' });
  assert.deepEqual(layoutWant({ layoutPick: null, screenShare: true, game: game('Minecraft') }), { genre: 'screen', category: 'Minecraft' });
  assert.equal(layoutWant({ layoutPick, screenShare: true, game: game() }).title, 'street-fighter-6', '手で選んだ並びのほうを使う');
});

test('背景を消す「自動」: ふちからつながった1色と、囲まれた同じ色だけ。アバターの中の似た色は残す', () => {
  const [w, h] = [160, 90];
  const px = new Uint8Array(w * h * 4).fill(255);
  const box = (x0, y0, x1, y1, c) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) px.set(c, (y * w + x) * 4); };
  box(0, 0, w, h, [128, 128, 128]);
  box(50, 20, 110, 90, [200, 90, 60]); // 体(下のはしまで)
  box(60, 30, 66, 34, [128, 128, 128]); // 目のような、小さい灰色(24)
  box(80, 50, 100, 60, [128, 128, 128]); // 腕と体のあいだ(200)
  box(70, 40, 76, 48, [150, 150, 150]); // 服の、少し明るい灰色
  const { color, mask } = findBack(px, w, h);
  const at = (x, y) => mask[y * w + x] > 0;
  assert.deepEqual(color, [128, 128, 128]);
  assert.ok(at(2, 2) && at(5, 88) && at(90, 55));
  assert.ok(!at(63, 32) && !at(73, 44) && !at(55, 25));
  for (let i = 0; i < w * h; i++) px.set([i % 256, (i * 7) % 256, (i * 13) % 256], i * 4);
  assert.equal(findBack(px, w, h), null, '部屋を映すふつうのカメラは、そのまま');
});

test('圧縮のしかた: すぐ止まったやり方は飛ばして次へ。長く動いていたら同じやり方で。全部だめなら、休んではじめから', () => {
  const w = new Ways();
  assert.equal(w.left[0], 'prefer-hardware');
  assert.equal(w.fail('prefer-hardware', 60000), 1000);
  assert.equal(w.left[0], 'prefer-hardware', '長く動いていた');
  assert.equal(w.fail('prefer-hardware', 50), 100);
  assert.deepEqual(w.left, ['no-preference', 'prefer-software']);
  w.fail('no-preference', 50);
  assert.equal(w.fail('prefer-software', 50), 5000);
  assert.equal(w.left.length, 3);
});

test('時刻合わせ: はじめに古い絵が届いても、いちばん遅れずに届いたものを基準にする', () => {
  let now = 10_000_000;
  const base = learnBase(() => now);
  const shot = 9_750_000 - 3_000_000; // 0.25 秒前の絵。届くほうの時計は、手もとより 3 秒遅い
  assert.equal(base(shot), null);
  now += 250_000;
  assert.equal(base(now - 5_000 - 3_000_000), null); // 5 ミリ秒で届いた
  now += 400_000;
  const learned = base(now - 90_000 - 3_000_000); // 覚え終わったあとの遅れでは、動かさない
  assert.equal(learned, 3_005_000);
  now += 1_000_000;
  assert.equal(base(now - 1_000 - 3_000_000), learned);
  // 0.6 秒のあいだ何も届かなくても、次の1枚から始められる
  const late = learnBase(() => now);
  now += 5_000_000;
  assert.equal(late(now - 7_000), 7_000);
});

test('PC が追いつかないとき: 捨てたコマが多ければ伝え、落ち着いたら消す', async (t) => {
  const { s, clock, head } = await setup(t);
  s.hello({ ready: true });
  const going = s.startRecord();
  head();
  await going;
  const beat = (frames, drops) => {
    clock.now += 2000;
    s.hello({ ready: true, work: { frames, drops, way: 'prefer-software' } });
    return s.state().heavy;
  };
  assert.equal(beat(30, 30), false, '数が少ないうちは決めない');
  assert.equal(beat(90, 30), true);
  assert.equal(s.state().way, 'prefer-software');
  for (let i = 0; i < 4; i++) beat(120, 0);
  assert.equal(beat(120, 0), false);
  s.hello({ ready: true, work: { frames: 'x', drops: -5, way: '<b>' } }); // おかしな形でも、こわれない
  assert.equal(s.state().way, null);
  s.hello({ ready: true, work: null });
});

test('録画先の空き: 少なければ始めない。録画中になくなりそうなら、録画だけを止めて保存する', async (t) => {
  let free = 100e6;
  const { s, seen, clock, head } = await setup(t, { freeBytes: async () => free });
  s.hello({ ready: true });
  await assert.rejects(s.startRecord(), /空きがほとんどありません/);
  assert.equal(s.view().encode, false);

  free = 1e12;
  const going = s.startStream();
  head();
  await going;
  await waitFor(() => s.outs[0].state === 'live');
  s.push(pack('v', true, 1e6, Buffer.alloc(100)));
  assert.equal(s.state().diskMinutes, null, '十分あるときは出さない');
  free = 762e6; // 残り 462 MB = 6160kbps で 10 分
  clock.now += 11000;
  s.check();
  await waitFor(() => s.state().diskMinutes === 10);
  free = 200e6;
  clock.now += 11000;
  const before = seen.status;
  s.check();
  await waitFor(() => !s.state().record);
  assert.match(s.state().recordNote, /保存しました/);
  assert.equal(seen.recorded.length, 1);
  assert.ok(seen.status > before, '録画が止まったことを、ほかの画面にも伝える');
  assert.equal(s.state().stream, true, '配信は続ける');
});

test('録画を書けなくなったら、そこまでで止めて、わけを出す', async (t) => {
  const { s, seen, head } = await setup(t);
  s.hello({ ready: true });
  const going = s.startRecord();
  head();
  await going;
  s.push(pack('v', true, 1e6, Buffer.alloc(100)));
  s.push(pack('v', true, 3e6, Buffer.alloc(100)));
  s.writer.write = () => { throw new Error('ENOSPC'); };
  s.push(pack('v', false, 3.1e6, Buffer.alloc(100)));
  assert.equal(s.state().record, false);
  assert.match(s.state().recordNote, /空きを確かめて/);
  assert.equal(seen.recorded.length, 1);
});

test('RTMP: 返事が来ないとき、どこで止まったかを伝える(鍵は出さない)', async (t) => {
  for (const [mute, want] of [['hello', /つながりましたが、返事がありません/], ['key', /鍵.*を渡しましたが、返事がありません/]]) {
    const site = await new FakeRtmp({ mute }).start();
    t.after(() => site.stop());
    const c = new RtmpConnection({ url: site.url, key: 'good-key', waitMs: 300 });
    c.on('closed', () => {});
    await assert.rejects(c.open(), (e) => want.test(e.message) && !e.message.includes('good-key'));
  }
});

test('配信を始めるときに、YouTube と X の画面を開く。YouTube へは、枠ができてから送る', async (t) => {
  const YT = 'https://www.youtube.com/livestreaming';
  const X = 'https://x.com/i/live-studio';
  const begin = async (studio, { ready = async () => true } = {}) => {
    const x = await setup(t, { studio: { toYoutube: true, openYoutube: true, openX: true, secondUrl: 'rtmps://b.live.x.com/x', record: false, ...studio }, secrets: { youtubeStreamKey: 'yt-key' }, timing: { slotMs: 400, slotBlindMs: 60, slotStepMs: 20, renewMs: 50 } });
    const targets = x.s.targets.bind(x.s);
    x.s.targets = () => targets().map((y) => ({ target: { ...y.target, url: x.site.url }, getKey: async () => 'good-key' })); // 本物の YouTube と X につながない
    x.s.youtubeReady = ready;
    await x.s.open();
    x.s.hello({ ready: true, video: true });
    x.head();
    x.out = (id) => x.s.outs.find((o) => o.target.id === id);
    x.urls = () => x.pages.map((p) => p[0]);
    return x;
  };
  let made = false;
  const a = await begin({}, { ready: async () => made });
  await a.s.startRecord();
  assert.deepEqual(a.pages, [], '録画だけでは開かない');
  await a.s.startStream();
  await waitFor(() => a.out('second').state === 'live');
  assert.deepEqual(a.pages, [[YT, 10]]);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(a.out('youtube').state, 'connecting', '枠ができるまで、YouTube にだけ送らない');
  made = true;
  await waitFor(() => a.out('youtube').state === 'live');
  assert.deepEqual(a.urls(), [YT, X], 'X の画面は、あとから前に出す');
  await a.s.reopen();
  assert.equal(a.pages.length, 2, '配信の画面を開き直しても、もう開かない');

  const before = a.out('youtube');
  const sessions = a.site.sessions.length;
  a.s.renewYoutube();
  assert.equal(before.state, 'stopped');
  await waitFor(() => a.out('youtube') !== before && a.out('youtube').state === 'live');
  assert.equal(a.site.sessions.length, sessions + 1, 'つなぎ直すのは YouTube だけ');

  for (const [studio, want] of [[{ openYoutube: false }, [X]], [{ toYoutube: false }, [X]], [{ toYoutube: false, openX: false }, []], [{ toYoutube: false, secondUrl: 'rtmp://live.example.com/x.com' }, []], [{ toYoutube: false, toTwitch: true, toSecond: false }, []]]) {
    const b = await begin(studio);
    await b.s.startStream();
    await waitFor(() => b.s.outs.every((o) => o.state === 'live'));
    assert.deepEqual(b.urls(), want);
  }

  for (const ready of [async () => null, async () => false, async () => { throw new Error('だめ'); }]) {
    const c = await begin({ openX: false }, { ready });
    await c.s.startStream();
    await waitFor(() => c.out('youtube').state === 'live', { timeoutMs: 3000 }); // 枠が見えなくても、待ちすぎずに送る
  }

  const d = await begin({}, { ready: async () => false });
  d.s.tools.openPage = async () => { throw new Error('だめ'); };
  await d.s.startStream();
  await waitFor(() => d.out('youtube').state === 'live', { timeoutMs: 300 }); // 開けなければ、待たない

  const e = await begin({}, { ready: async () => false });
  await e.s.startStream();
  e.s.stopStream();
  await new Promise((r) => setTimeout(r, 80));
  assert.deepEqual(e.urls(), [YT], '待っているあいだに止めたら、X は開かない');
  assert.equal(e.s.outs.length, 0);
});

test('画面の共有: 選んだモニターを映し、並びを変え、開き直しても続ける。やめたら元に戻る', async (t) => {
  const { s, bus, opened, windows, head } = await setup(t);
  const small = [];
  s.tools.minimize = async (pid) => void small.push(pid);
  bus.setState({ layoutPick: { kind: 'genre', id: 'fps', category: 'Street Fighter 6' } });
  await s.open();
  s.hello({ ready: false });
  s.hello({ ready: true });
  assert.equal(small.length, 0);
  assert.deepEqual(await s.screens(), SCREENS.map(({ id, title }) => ({ id, title })));
  await assert.rejects(s.reopen({ screen: 7 }), /もうありません/);
  assert.equal(bus.state.screenShare, false);

  assert.deepEqual(await s.reopen({ screen: 0 }), { game: { exe: '', title: '右の画面(2560×1440)', screen: true } });
  assert.equal(opened.at(-1).screen, 2);
  assert.equal(opened.at(-1).title, undefined);
  assert.equal(s.audio.pid, 10, '遊んでいるゲームの音は入れる');
  windows.at(-1).pid = 77;
  assert.deepEqual(s.hello({ ready: false }).game, { title: '右の画面(2560×1440)', screen: 0, auto: true });
  assert.equal(bus.state.screenShare, true);
  assert.equal(bus.state.layoutPick, null);
  s.hello({ ready: true, micAsk: true });
  assert.equal(small.length, 0, 'マイクを聞いているあいだは、隠さない');
  s.hello({ ready: true });
  s.hello({ ready: true });
  assert.deepEqual(small, [77], '自分が映りこまないように、1回だけ最小化する');

  head();
  await s.startStream();
  await s.reopen({});
  assert.equal(opened.at(-1).screen, 2, '配信中に開き直しても、ゲームに変えない');
  s.hello({ ready: false });
  s.hello({ ready: true });
  await s.reopen({ pid: 10 });
  assert.equal(opened.at(-1).screen, undefined);
  assert.equal(bus.state.screenShare, false);
  s.hello({ ready: false });
  s.hello({ ready: true });

  await s.reopen({ screen: 1 });
  s.hello({ ready: false });
  s.hello({ ready: true });
  s.stopStream();
  assert.equal(bus.state.screenShare, false, '配信が終わったら、共有も終わる');
  assert.equal(s.target, null);
});

test('画面の共有中にゲームを始めても、映すものは変えず、音だけ足す', async (t) => {
  const { s, bus, opened, clock } = await setup(t, { timing: { followMs: 0 } });
  bus.setState({ game: { current: null } });
  await s.reopen({ screen: 1 });
  s.hello({ ready: true });
  assert.equal(s.audio ?? null, null);
  bus.setState({ game: { current: { exe: 'StreetFighter6.exe', category: 'Street Fighter 6' } } });
  clock.now += 100;
  await s.followGame();
  assert.equal(s.audio.pid, 10);
  assert.equal(opened.length, 1);
  assert.equal(s.target.screen, 1);
});

test('画面の一覧: メインを先に、ブラウザの番号と場所をつける', () => {
  const at = (n, x, y, main = false) => ({ name: `\\\\.\\DISPLAY${n}`, main, x, y, width: 1920, height: 1080 });
  assert.deepEqual(parseScreens(JSON.stringify([at(1, 1920, 0), at(2, 0, 0, true), at(3, -1920, 0)])), [
    { id: 1, no: 1, title: 'メインの画面(1920×1080)' }, { id: 0, no: 2, title: '右の画面(1920×1080)' }, { id: 2, no: 3, title: '左の画面(1920×1080)' },
  ]);
  assert.deepEqual(parseScreens(JSON.stringify(at(1, 0, 0, true))), [{ id: 0, no: null, title: '画面全体(1920×1080)' }]);
  assert.deepEqual(parseScreens(''), []);
  assert.ok(browserArgs({ url: 'u', profile: 'p', screen: 2 }).includes('--auto-select-desktop-capture-source=2'));
  assert.ok(!browserArgs({ url: 'u', profile: 'p', screen: null }).some((x) => x.includes('auto-select')));
});

test('音の時刻: 音が抜けたら、その分の無音を入れて元の位置に戻す。少しのぶれでは直さない', () => {
  const pace = new SoundPace();
  let sent = 0; // 圧縮に入れた長さ(サンプル)
  const feed = (from, count, wobble = 0) => {
    const fixes = [];
    for (let i = 0; i < count; i++) {
      const s = pace.step(from + i * 10000 + (i % 2 ? wobble : -wobble), 480);
      if (s) fixes.push(s);
      if (s >= 0) sent += s + 480;
    }
    return fixes;
  };
  assert.deepEqual(feed(0, 300, 20000), [], '20 ミリ秒のぶれ');
  // 3 秒から 11 秒まで抜けた
  const fixes = feed(11e6, 300);
  assert.equal(fixes.length, 1);
  assert.ok(Math.abs(fixes[0] - 8 * 48000) < 48 * 25, String(fixes[0]));
  assert.ok(Math.abs(sent / 48000 - 14) < 0.03, `14 秒の所に、音も 14 秒分ある: ${sent / 48000}`);
  // 音が余ったときは、あふれた分だけ入れない
  const over = feed(13.5e6, 200);
  assert.ok(over.every((x) => x === -1) && over.length > 30 && over.length < 60, String(over.length));
  assert.ok(Math.abs(sent / 48000 - 15.5) < 0.1, String(sent / 48000));
});
