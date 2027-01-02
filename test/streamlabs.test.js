// Streamlabs とのつなぎ方と、配信の状態・マイク・離席を、偽物の Streamlabs で確かめる(本物にはつながない)
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FakeStreamlabs } from './helpers/fake-streamlabs.js';
import { waitFor } from './helpers/wait.js';
import { StreamlabsClient } from '../src/streamlabs/client.js';
import { parseRecordDir } from '../src/streamlabs/files.js';
import { StreamControl } from '../src/stream/control.js';
import { Software } from '../src/broadcast/software.js';
import { StreamlabsSoftware, summarizeStatus } from '../src/broadcast/streamlabs.js';
import { Sessions } from '../src/stream/sessions.js';
import { Config } from '../src/config.js';
import { Bus } from '../src/bus.js';

process.env.HUB_QUIET = '1';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function setup(t, { settings = {}, prepare = () => {}, dir, timing = {}, webhook = false, twitchTitle } = {}) {
  const fake = await new FakeStreamlabs().start();
  prepare(fake);
  const dataDir = dir || fs.mkdtempSync(path.join(os.tmpdir(), 'hub-sl-'));
  const config = new Config(dataDir).load();
  config.update(settings);
  if (webhook) config.setSecret('discordWebhookUrl', 'https://discord.com/api/webhooks/1/abc');
  const bus = new Bus();
  const sessions = new Sessions(dataDir);
  const discord = { posts: [], async post(p) { this.posts.push(p); return { ok: true }; } };
  const streamlabs = new StreamlabsClient(fake.options());
  const control = new StreamControl({
    config, bus, discord, sessions, twitchTitle,
    software: new Software({ list: [new StreamlabsSoftware({ client: streamlabs })], choose: () => 'streamlabs' }),
    gameDetector: async () => ({ exe: 'StreetFighter6.exe', name: 'スト6', category: 'Street Fighter 6' }),
    timing: { noRecordingMs: 40, afterEndMs: 20, recordingWaitMs: 2000, ...timing },
  });
  config.on('change', () => control.settingsChanged());
  t.after(async () => {
    streamlabs.stop();
    await fake.stop().catch(() => {});
  });
  streamlabs.start();
  await waitFor(() => bus.state.software.connected);
  return { fake, config, bus, sessions, discord, streamlabs, control, dataDir };
}

// ---- つなぎ方 ----
test('つなぐ: 返事・あとから来る返事・断られた理由を受け取る(理由に PC の中の場所を出さない)', async (t) => {
  const { streamlabs } = await setup(t);
  assert.equal(await streamlabs.call('Test', 'later', 'できた'), 'できた');
  await assert.rejects(streamlabs.call('Test', 'refuse'), (e) => /だめでした/.test(e.message) && !e.message.includes('someone'));
  await assert.rejects(streamlabs.call('Nope', 'nope'), (e) => /断りました/.test(e.message) && !e.message.includes('someone'));
});

test('つなぐ: 起動の途中(busy・返事なし)は「つながった」とせず、用意ができたらつながる', async (t) => {
  const fake = await new FakeStreamlabs().start();
  fake.busy = true;
  const sl = new StreamlabsClient(fake.options({ helloMs: 30 }));
  t.after(async () => {
    sl.stop();
    await fake.stop();
  });
  sl.start();
  await waitFor(() => fake.log.length >= 2);
  assert.equal(sl.connected, false);
  fake.busy = false;
  fake.silent = true;
  await wait(60);
  assert.equal(sl.connected, false);
  fake.silent = false;
  await waitFor(() => sl.connected);
});

test('つなぐ: Streamlabs が動いていなければ操作は断り、起動したら自動でつながる。止めたらつなぎ直さない', async (t) => {
  const fake = new FakeStreamlabs();
  const sl = new StreamlabsClient(fake.options());
  sl.start();
  await assert.rejects(sl.call('AudioService', 'getSources'), /Streamlabs を起動してください/);
  await wait(30);
  await fake.start();
  t.after(() => fake.stop());
  await waitFor(() => sl.connected);
  sl.stop();
  await wait(60);
  assert.equal(sl.connected, false);
  assert.equal(fake.sockets.size, 0);
});

test('つなぐ: 返事を待っているあいだに切れたら、待ち続けずに失敗にする', async (t) => {
  const { fake, streamlabs, bus } = await setup(t);
  fake.silent = true;
  const p = streamlabs.call('AudioService', 'getSources');
  for (const s of fake.sockets.keys()) s.destroy();
  await assert.rejects(p, /切れました/);
  fake.silent = false;
  await waitFor(() => bus.state.software.connected);
});

test('録画のフォルダを Streamlabs の設定から読む', () => {
  assert.equal(parseRecordDir('\uFEFF[Output]\r\nMode=Simple\r\n[SimpleOutput]\r\nFilePath=D:\\\\Videos\r\n[AdvOut]\r\nRecFilePath=E:\\\\Rec\r\n'), 'D:\\Videos');
  assert.equal(parseRecordDir('[Output]\nMode=Advanced\n[AdvOut]\nRecFilePath=E:\\Rec\n'), 'E:\\Rec');
  assert.equal(parseRecordDir(''), null);
});

// ---- 配信の状態 ----
test('配信の状態: 横と縦の片方でも配信していれば配信中。始める途中・終える途中は決めない', () => {
  const m = (h, v) => summarizeStatus({ status: { horizontal: { streaming: h }, vertical: { streaming: v } } }).streaming;
  assert.equal(m('live', 'offline'), true);
  assert.equal(m('offline', 'live'), true);
  assert.equal(m('reconnecting', 'offline'), true);
  assert.equal(m('starting', 'offline'), null);
  assert.equal(m('ending', 'offline'), null);
  assert.equal(m('offline', 'offline'), false);
});

test('Streamlabs で配信を始めて終えると、記録・Discord・録画の場所・配信後の仕事が1回ずつ', async (t) => {
  const x = await setup(t, { webhook: true, settings: { stream: { title: 'ランクマ' }, mr: { current: 1500, wins: 9, losses: 9, otherWins: 9 }, discord: { notifyOnLive: true }, twitch: { login: 'kino' } } });
  const done = [];
  x.control.onStreamEnded = (s) => done.push(s);
  x.fake.setStreaming('starting');
  x.fake.setStreaming('live');
  x.fake.setStreaming('live', { display: 'vertical' });
  x.fake.setRecording('recording');
  await waitFor(() => x.bus.state.streaming && x.bus.state.recording && x.sessions.current);
  assert.equal(x.sessions.current.titles.twitch, '【スト6】ランクマ');
  assert.deepEqual([x.config.settings.mr.wins, x.config.settings.mr.otherWins], [0, 0], '勝ち負けは配信ごとに数え直す');
  x.config.update({ mr: { wins: 3, losses: 1, otherLosses: 2, current: 1530 } });

  // 横だけ先に終わっても、縦が続いていれば配信中
  x.fake.setStreaming('offline');
  await wait(30);
  assert.equal(x.bus.state.streaming, true);
  x.fake.setStreaming('offline', { display: 'vertical' });
  await waitFor(() => !x.bus.state.streaming);
  assert.equal(done.length, 0, '録画が閉じるまで、配信後の仕事を始めない');
  await wait(50);
  assert.equal(done.length, 0);
  x.fake.setRecording('offline', { file: 'D:/Videos\\a.mkv' });
  await waitFor(() => done.length === 1);

  assert.equal(x.sessions.list.length, 1);
  assert.deepEqual(done[0].recordings, ['D:\\Videos\\a.mkv']);
  assert.deepEqual([done[0].mrStart, done[0].mrEnd, done[0].wins, done[0].losses, done[0].otherWins, done[0].otherLosses], [1500, 1530, 3, 1, 0, 2]);
  assert.equal(x.discord.posts.length, 1);
  assert.equal(x.discord.posts[0].content, '配信を始めました！ スト6「ランクマ」\nhttps://www.twitch.tv/kino');

  // 配信していないときの録画は、終わった配信に結びつけない
  x.fake.setRecording('recording');
  await waitFor(() => x.bus.state.recording);
  x.fake.setRecording('offline', { file: 'D:\\Videos\\b.mkv' });
  await waitFor(() => x.bus.state.lastRecording === 'D:\\Videos\\b.mkv' && !x.bus.state.recording);
  assert.equal(x.sessions.list[0].recordings.length, 1);
});

test('配信しているのに録画していなければ知らせ、録画を始めたら消す', async (t) => {
  const { fake, bus } = await setup(t);
  fake.setStreaming('live');
  await waitFor(() => bus.state.noRecording);
  fake.setRecording('recording');
  await waitFor(() => bus.state.recording && !bus.state.noRecording);
});

test('配信中に接続が切れても、続いていれば記録は1つのまま(知らせも二重にしない)', async (t) => {
  const x = await setup(t, { webhook: true, settings: { discord: { notifyOnLive: true } } });
  x.fake.setStreaming('live');
  await waitFor(() => x.sessions.current);
  const id = x.sessions.current.id;
  await wait(5);
  for (const s of x.fake.sockets.keys()) s.destroy();
  await waitFor(() => !x.bus.state.software.connected);
  await waitFor(() => x.bus.state.software.connected);
  assert.equal(x.bus.state.streaming, true);
  assert.equal(x.sessions.current.id, id);
  assert.equal(x.sessions.list.length, 1);
  assert.equal(x.discord.posts.length, 1);
});

test('切れているあいだに終わった配信は閉じ、新しく始まった配信は別の記録にする', async (t) => {
  const x = await setup(t);
  x.fake.setStreaming('live', { time: new Date(Date.now() - 60000).toISOString() });
  await waitFor(() => x.sessions.current);
  await x.fake.stop();
  await waitFor(() => !x.bus.state.software.connected);
  const lost = x.control.lostAt;
  await wait(10);
  x.fake.status.horizontal = { streaming: 'live', streamingTime: new Date().toISOString(), recording: 'offline' };
  await x.fake.start();
  await waitFor(() => x.bus.state.software.connected);
  assert.equal(x.sessions.list.length, 2);
  assert.equal(x.sessions.list[0].endedAt, lost);

  await x.fake.stop();
  await waitFor(() => !x.bus.state.software.connected);
  x.fake.status.horizontal.streaming = 'offline';
  await x.fake.start();
  await waitFor(() => x.bus.state.software.connected);
  assert.equal(x.sessions.current, null);
  assert.equal(x.sessions.list.length, 2);
});

test('配信ハブだけ起動し直しても、続いている配信は同じ記録。前の日の閉じ忘れは続きにしない', async (t) => {
  const make = (startedAt) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-sl-'));
    new Sessions(dir).start({ startedAt });
    return dir;
  };
  const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
  // 回線が切れてつなぎ直したので、Streamlabs の開始時刻だけ新しい
  const same = await setup(t, { dir: make(ago(90)), prepare: (f) => Object.assign(f.status.horizontal, { streaming: 'live', streamingTime: ago(20) }) });
  assert.equal(same.sessions.list.length, 1);
  assert.equal(same.bus.state.liveSince, same.sessions.current.startedAt);
  const old = await setup(t, { dir: make(ago(60 * 24)), prepare: (f) => Object.assign(f.status.horizontal, { streaming: 'live', streamingTime: ago(1) }) });
  assert.equal(old.sessions.list.length, 2);
  assert.ok(old.sessions.list[0].endedAt);
});

test('録画の場所の知らせがなくなった版でも、ほかは使える', async (t) => {
  const { control } = await setup(t, { prepare: (f) => { f.noRecordingPath = true; } });
  assert.equal((await control.toggleMic()).micMuted, true);
});

// ---- マイク・通話・離席 ----
test('マイク: 自動で見つけて切りかえ、Streamlabs の画面で切りかえたときも追いかける', async (t) => {
  const { fake, bus, control, config } = await setup(t);
  assert.equal(bus.state.software.mic, 'Mic/Aux');
  assert.equal((await control.toggleMic()).micMuted, true);
  assert.equal(fake.mic.muted, true);
  fake.setMuted(fake.mic, false);
  await waitFor(() => !bus.state.micMuted);

  config.update({ streamlabs: { micSource: 'ない名前' } });
  assert.equal(bus.state.software.mic, null);
  await assert.rejects(control.toggleMic(), /マイクが見つかりません/);
});

test('通話の声: ソースがあれば切りかえ、なければ理由を伝える', async (t) => {
  const { fake, bus, control, config } = await setup(t);
  assert.deepEqual(bus.state.calls, { discord: false, line: null });
  await control.setCall('discord', true);
  assert.equal(fake.call.muted, false);
  assert.equal(bus.state.calls.discord, true);
  assert.equal(config.settings.calls.find((c) => c.id === 'discord').onStream, true);
  await assert.rejects(control.setCall('line', true), /通話: LINE/);
});

test('離席: シーンを変えてマイクと通話を切り、戻ると前のシーンと音に戻す', async (t) => {
  const { fake, bus, control } = await setup(t, { prepare: (f) => { f.active = 's3'; f.call.muted = false; } });
  const a = await control.toggleAfk(5);
  assert.ok(Date.parse(a.afkUntil) > Date.now() + 4 * 60000);
  assert.deepEqual([fake.active, fake.mic.muted, fake.call.muted, bus.state.afk], ['s2', true, true, true]);
  await control.toggleAfk();
  assert.deepEqual([fake.active, fake.mic.muted, fake.call.muted, bus.state.afk], ['s3', false, false, false]);
  assert.equal(bus.state.afkUntil, null);

  // 離席の前から切っていたマイクは、戻っても切ったまま
  await control.setMic(true);
  await control.toggleAfk(0);
  await control.toggleAfk();
  assert.equal(fake.mic.muted, true);
});

test('離席: Streamlabs の画面でシーンを戻しても、切ったマイクが戻る', async (t) => {
  const { fake, bus, control } = await setup(t);
  await control.toggleAfk(5);
  assert.equal(fake.mic.muted, true);
  fake.switchScene('s1');
  await waitFor(() => !bus.state.afk && !fake.mic.muted);
});

test('離席: マイクを切れなかったら黙って進めず、はっきり伝える。シーンがないときも伝える', async (t) => {
  const { fake, control, config } = await setup(t);
  fake.failMute = fake.mic.sourceId;
  await assert.rejects(control.toggleAfk(5), /Mic\/Aux.*切れませんでした/);
  fake.failMute = null;
  await control.toggleAfk();
  config.update({ streamlabs: { sceneAfk: 'ない' } });
  await assert.rejects(control.toggleAfk(5), /「ない」というシーンがありません/);
  assert.equal(fake.mic.muted, false);
});

test('MR の手入力', async (t) => {
  const { control, config } = await setup(t);
  control.updateMr('set', 1600);
  control.updateMr('win');
  control.updateMr('win');
  control.updateMr('lose');
  control.updateMr('undo-win');
  control.updateMr('set', 1620);
  const mr = config.settings.mr;
  assert.deepEqual([mr.start, mr.current, mr.wins, mr.losses], [1600, 1620, 1, 1]);
  for (const a of ['other-win', 'other-win', 'undo-other-win', 'other-lose', 'undo-other-lose', 'undo-other-lose']) control.updateMr(a);
  assert.deepEqual([config.settings.mr.wins, config.settings.mr.otherWins, config.settings.mr.otherLosses], [1, 1, 0], 'ランクマッチ以外は別に数える');
  for (const a of ['casual-win', 'hub-lose', 'undo-hub-win']) control.updateMr(a);
  assert.deepEqual([config.settings.mr.casualWins, config.settings.mr.hubWins, config.settings.mr.hubLosses, config.settings.mr.lastKind], [1, 0, 1, 'hub']);
  assert.throws(() => control.updateMr('set', 'abc'), /0〜9999/);
  assert.throws(() => control.updateMr('constructor'), /知らない操作/);
  assert.throws(() => control.updateMr('nope'), /知らない操作/);
  control.updateMr('reset');
  assert.deepEqual([config.settings.mr.start, config.settings.mr.wins, config.settings.mr.otherWins, config.settings.mr.casualWins, config.settings.mr.hubLosses], [1620, 0, 0, 0, 0]);
});

test('スマホから始める・止める: 本当に変わってから返す。二重に押しても、切りかえは1回だけ', async (t) => {
  const { control, fake, bus } = await setup(t, { timing: { outputMs: 300, outputCheckMs: 5 } });
  const toggles = () => fake.log.filter((x) => x.includes('.toggle')).length;
  const first = control.output('record', true);
  await assert.rejects(control.output('record', true), /切りかえているところ/);
  assert.deepEqual(await first, { recording: true });
  assert.equal(bus.state.recording, true);
  await control.output('record', true);
  assert.equal(toggles(), 1, 'もう録画しているときは、何も送らない');
  await control.output('stream', true);
  assert.equal(bus.state.streaming, true);
  fake.askStop = true;
  await assert.rejects(control.output('stream', false), /確認の窓/);
  assert.equal(bus.state.streaming, true);
  fake.askStop = false;
  await control.output('stream', false);
  assert.equal(bus.state.streaming, false);
  fake.status.horizontal.recording = 'stopping';
  await assert.rejects(control.output('record', true), /途中/);
});

test('題名: 始める前に、送り先でオンのサイトの題名を差しかえる(前の題名で始まらないように)', async (t) => {
  const sent = [];
  const { control, fake, config, sessions } = await setup(t, {
    timing: { outputMs: 300, outputCheckMs: 5 },
    twitchTitle: async (want) => (sent.push(want), { category: 'Street Fighter 6', categoryId: '55' }),
  });
  const look = await control.previewTitles('まだ保存していない');
  assert.deepEqual(look.sites.map((s) => [s.site, s.title]), [['twitch', '【スト6】まだ保存していない'], ['x', '【スト6】まだ保存していない']]);
  assert.notEqual(config.settings.stream.title, 'まだ保存していない', '見るだけでは保存しない');

  const r = await control.output('stream', true, { title: '新しい題名' });
  assert.deepEqual(r.titles.map((x) => [x.name, x.ok]), [['Twitch', true], ['X', true]]);
  assert.deepEqual(sent, [{ title: '【スト6】新しい題名', category: 'Street Fighter 6' }]);
  const tw = fake.titles.TwitchService.settings;
  assert.deepEqual([tw.title, tw.gameId, tw.gameName, tw.tags], ['【スト6】新しい題名', '55', 'Street Fighter 6', ['a']], 'ほかの項目は変えない');
  assert.deepEqual(fake.titles.TwitterPlatformService.settings, { title: '【スト6】新しい題名', chatType: 1 });
  assert.equal(fake.titles.YoutubeService.settings.title, '前の題名', '送り先でオフのサイトには触れない');
  assert.ok(fake.log.lastIndexOf('TwitterPlatformService.UPDATE_STREAM_SETTINGS') < fake.log.indexOf('StreamingService.toggleStreaming'), '始めるより先に入れる');
  assert.equal(sessions.current.title, '新しい題名');

  const live = await control.sendTitle('配信中に変える');
  assert.deepEqual(live.map((x) => [x.site, x.ok]), [['twitch', true], ['x', false]]);
  assert.equal(fake.titles.TwitterPlatformService.settings.title, '【スト6】新しい題名');
});

test('題名: 入れられなくても配信は始め、どのサイトがだめだったかを返す。空なら何も変えない', async (t) => {
  const { control, fake, bus } = await setup(t, { timing: { outputMs: 300, outputCheckMs: 5 }, prepare: (f) => { f.titles.TwitchService.isPrepopulated = false; } });
  await control.output('stream', true);
  assert.equal(fake.log.some((x) => x.includes('UPDATE_STREAM_SETTINGS')), false);
  await control.output('stream', false);

  fake.keepTitles = true;
  control.twitchTitle = async () => null; // ログインしていない
  const r = await control.output('stream', true, { title: 'だめな題名' });
  assert.equal(bus.state.streaming, true);
  assert.deepEqual(r.titles.map((x) => x.ok), [false, false]);
  assert.match(r.titles[0].error, /ログインしていません/);
  assert.match(r.titles[1].error, /入りませんでした/);
  assert.ok(fake.log.indexOf('TwitchService.prepopulateInfo') < fake.log.indexOf('TwitchService.UPDATE_STREAM_SETTINGS'), 'タグなどを受け取ってから入れる');
});

test('かんたん配信: 配信したまま画面が閉じたら、その場で配信の記録を閉じる。ほかの配信ソフトは、開いたままにする', (t) => {
  for (const [id, closed] of [['studio', true], ['streamlabs', false]]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-over-'));
    const config = new Config(dir).load();
    const bus = new Bus();
    t.after(() => bus.close());
    const sessions = new Sessions(dir);
    const software = Object.assign(new EventEmitter(), { id, name: id });
    new StreamControl({ config, bus, software, sessions, timing: { afterEndMs: 5 } });
    sessions.start({});
    bus.setState({ streaming: true });
    software.emit('disconnected', 'x');
    assert.equal(Boolean(sessions.list[0].endedAt), closed, id);
    assert.equal(bus.state.streaming, false);
  }
});
