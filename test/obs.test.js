// OBS とのつなぎ方・配信の状態・マイク・離席・シーン作りを、偽物の OBS で確かめる(本物にはつながない)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FakeObs } from './helpers/fake-obs.js';
import { FakeStreamlabs } from './helpers/fake-streamlabs.js';
import { waitFor } from './helpers/wait.js';
import { ObsClient } from '../src/obs/client.js';
import { ObsSceneBuilder, boundsOf } from '../src/obs/scene.js';
import { backupObsScenes, obsRecordDir } from '../src/obs/files.js';
import { StreamlabsClient } from '../src/streamlabs/client.js';
import { AFK_SCENE_NAME, SCENE_NAME } from '../src/streamlabs/scene.js';
import { Software } from '../src/broadcast/software.js';
import { StreamlabsSoftware } from '../src/broadcast/streamlabs.js';
import { ObsSoftware } from '../src/broadcast/obs.js';
import { StreamControl } from '../src/stream/control.js';
import { Sessions } from '../src/stream/sessions.js';
import { Config } from '../src/config.js';
import { Bus } from '../src/bus.js';

process.env.HUB_QUIET = '1';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hub-obs-'));

async function setup(t, { settings = {}, password = '', saved = password, prepare = () => {}, link = true } = {}) {
  const fake = new FakeObs({ password });
  prepare(fake);
  const sl = await new FakeStreamlabs().start();
  const config = new Config(tmp()).load();
  config.update({ broadcast: { software: 'obs' }, obs: { sceneMain: 'シーン', sceneAfk: '休けい' }, ...settings });
  if (saved) config.setSecret('obsPassword', saved);
  const bus = new Bus();
  const sessions = new Sessions(config.dataDir);
  const discord = { posts: [], async post(p) { this.posts.push(p); } };
  const obs = new ObsClient({ WebSocketImpl: fake.WebSocketImpl() });
  const software = new Software({
    list: [
      new StreamlabsSoftware({ client: new StreamlabsClient(sl.options()) }),
      new ObsSoftware({ client: obs, options: () => ({ port: config.settings.obs.port, password: config.getSecret('obsPassword') }), savedRecordDir: async () => 'E:\\saved' }),
    ],
    choose: () => config.settings.broadcast.software,
  });
  const control = new StreamControl({
    config, bus, software, discord, sessions,
    gameDetector: async () => ({ exe: 'StreetFighter6.exe', name: 'スト6', category: 'Street Fighter 6' }),
    timing: { noRecordingMs: 40, afterEndMs: 20, recordingWaitMs: 2000 },
  });
  config.on('change', () => {
    software.refresh();
    control.settingsChanged();
  });
  t.after(async () => {
    software.stop();
    bus.close();
    await sl.stop();
  });
  software.start();
  if (link) await waitFor(() => bus.state.software.connected);
  return { fake, sl, config, bus, sessions, obs, software, control };
}

const withAfk = (f) => f.scenes.set('休けい', []);
const act = (fake, type, data) => fake.request(type, data || {}); // OBS の画面で操作したとき

// ---- つなぎ方 ----
test('OBS: この PC の中だけに、パスワードでつながる。シーンと音の一覧が出る', async (t) => {
  const { fake, bus, software } = await setup(t, {
    password: 'himitsu-1',
    prepare: (f) => {
      withAfk(f);
      f.inputs.set('絵', { kind: 'image_source', settings: {}, muted: false });
      f.inputs.set('ページ', { kind: 'browser_source', settings: {}, muted: false });
      f.inputs.set('通話: Discord', { kind: 'wasapi_process_output_capture', settings: {}, muted: true });
    },
  });
  assert.equal([...fake.sockets][0].url, 'ws://127.0.0.1:4455');
  const s = bus.state.software;
  assert.deepEqual([s.id, s.name, s.mic, s.error], ['obs', 'OBS', 'マイク/AUX', null]);
  assert.deepEqual([...s.scenes].sort(), ['シーン', '休けい'].sort());
  assert.deepEqual([...s.audio].sort(), ['マイク/AUX', 'デスクトップ音声', '通話: Discord'].sort(), '音のないもの・オーバーレイは出さない');
  assert.equal(bus.state.calls.discord, false);
  assert.equal(await software.recordDir(), 'C:\\Users\\test\\Videos');
  assert.ok(!JSON.stringify(bus.state).includes('himitsu'));
});

test('OBS: パスワードちがいは理由を伝え、入れ直すとつながる', async (t) => {
  const { bus, config, software } = await setup(t, { password: 'right-pass', saved: 'wrong-pass', link: false });
  await waitFor(() => /パスワードがちがいます/.test(bus.state.software.error || ''));
  assert.ok(!JSON.stringify(bus.state).includes('wrong-pass'));
  config.setSecret('obsPassword', 'right-pass');
  software.reconnect('obs');
  await waitFor(() => bus.state.software.connected);
  assert.equal(bus.state.software.error, null);
});

test('OBS: 起動していなければ理由を出し、操作は断る。あとから起動すればつながる', async (t) => {
  const { fake, bus, control, software } = await setup(t, { link: false, prepare: (f) => { f.down = true; } });
  await waitFor(() => /OBS につながりません/.test(bus.state.software.error || ''));
  await assert.rejects(control.toggleMic(), /OBS を起動してください/);
  assert.equal(await software.recordDir(), 'E:\\saved');
  fake.down = false;
  await waitFor(() => bus.state.software.connected);
});

test('OBS: つなぐ番号がおかしくても、配信者現るは止まらない', async () => {
  const client = new ObsClient();
  const reasons = [];
  client.on('connect-failed', (r) => reasons.push(r));
  client.start('ws://127.0.0.1:99999', '');
  await waitFor(() => reasons.length);
  client.stop();
  assert.match(reasons[0], /接続先が正しくありません/);
});

// ---- 配信の状態 ----
test('OBS で配信を始めて終えると、記録・録画の場所・配信後の仕事が1回ずつ', async (t) => {
  const x = await setup(t);
  const done = [];
  x.control.onStreamEnded = (s) => done.push(s);
  act(x.fake, 'StartStream');
  await waitFor(() => x.sessions.current && x.bus.state.noRecording);
  act(x.fake, 'StartRecord');
  await waitFor(() => x.bus.state.recording && !x.bus.state.noRecording);
  assert.equal(x.sessions.current.source, 'obs');
  act(x.fake, 'StopStream');
  await waitFor(() => !x.bus.state.streaming);
  await wait(50);
  assert.equal(done.length, 0, '録画が閉じるまで、配信後の仕事を始めない');
  act(x.fake, 'StopRecord');
  await waitFor(() => done.length === 1);
  await waitFor(() => !x.bus.state.recording);
  assert.deepEqual(done[0].recordings, ['C:\\Users\\test\\Videos\\2026-12-20 20-00-00.mkv']);
  await wait(1700); // 少しあとの見直しでも、記録は増えない
  assert.equal(x.sessions.list.length, 1);
  assert.equal(done.length, 1);
});

test('OBS: 配信中に接続が切れても、続いていれば記録は1つのまま', async (t) => {
  const x = await setup(t);
  act(x.fake, 'StartStream');
  await waitFor(() => x.sessions.current);
  const { id } = x.sessions.current;
  await wait(20);
  x.fake.streamMs = 60000;
  for (const s of [...x.fake.sockets]) s.close(1006);
  await waitFor(() => !x.bus.state.software.connected);
  await waitFor(() => x.bus.state.software.connected);
  assert.equal(x.bus.state.streaming, true);
  assert.equal(x.sessions.current.id, id);
  assert.equal(x.sessions.list.length, 1);
});

// ---- マイク・通話・離席・シーン ----
test('OBS: マイク・通話・離席・シーンを切りかえ、OBS の画面で変えたときも追いかける', async (t) => {
  const { fake, bus, control, config } = await setup(t, {
    prepare: (f) => {
      withAfk(f);
      f.scenes.set('雑談', []);
      f.programScene = '雑談';
      f.inputs.set('通話: Discord', { kind: 'wasapi_process_output_capture', settings: {}, muted: true });
    },
  });
  const muted = (n) => fake.inputs.get(n).muted;
  assert.equal((await control.toggleMic()).micMuted, true);
  assert.equal(muted('マイク/AUX'), true);
  act(fake, 'SetInputMute', { inputName: 'マイク/AUX', inputMuted: false });
  await waitFor(() => !bus.state.micMuted);
  await control.setCall('discord', true);
  assert.equal(muted('通話: Discord'), false);
  await assert.rejects(control.setCall('line', true), /OBS に「通話: LINE」/);

  await control.toggleAfk(5);
  assert.deepEqual([fake.programScene, muted('マイク/AUX'), muted('通話: Discord'), bus.state.afk], ['休けい', true, true, true]);
  await control.toggleAfk();
  assert.deepEqual([fake.programScene, muted('マイク/AUX'), muted('通話: Discord'), bus.state.afk], ['雑談', false, false, false]);

  await control.toggleAfk(5);
  act(fake, 'SetCurrentProgramScene', { sceneName: 'シーン' });
  await waitFor(() => !bus.state.afk && !muted('マイク/AUX'));
  await control.setScene('雑談');
  assert.equal(fake.programScene, '雑談');

  fake.failOn = (type, d) => type === 'SetInputMute' && d.inputName === 'マイク/AUX';
  await assert.rejects(control.toggleAfk(5), /音を切れませんでした。OBS で切ってください/);
  config.update({ obs: { micSource: 'ない' } });
  await assert.rejects(control.setMic(true), /OBS にマイクが見つかりません.*設定 → 音声/);
});

test('OBS: ソースがあとから増えたら、音の一覧に出る', async (t) => {
  const { fake, bus } = await setup(t);
  fake.inputs.set('通話: LINE', { kind: 'wasapi_process_output_capture', settings: {}, muted: true });
  fake.emitEvent('InputCreated', { inputName: '通話: LINE' });
  await waitFor(() => bus.state.calls.line === false);
});

test('配信ソフトを変えると、その場でつなぎかえ、前のソフトのシーンや知らせは混ざらない', async (t) => {
  const { fake, sl, bus, config, control } = await setup(t, { prepare: withAfk });
  config.update({ broadcast: { software: 'streamlabs' } });
  await waitFor(() => bus.state.software.connected && bus.state.software.id === 'streamlabs');
  assert.equal(fake.sockets.size, 0);
  assert.equal(bus.state.software.mic, 'Mic/Aux');
  assert.ok(!bus.state.software.scenes.includes('休けい'));
  await control.toggleMic();
  assert.equal(sl.mic.muted, true);
  assert.equal(fake.inputs.get('マイク/AUX').muted, false);
  config.update({ broadcast: { software: 'obs' } });
  await waitFor(() => bus.state.software.connected && bus.state.software.id === 'obs');
  assert.equal(bus.state.software.mic, 'マイク/AUX');
  assert.equal(config.settings.obs.sceneAfk, '休けい', '選んだシーンは、ソフトごとに残る');
});

// ---- 配信の画面 ----
async function scenes(t, prepare = () => {}, avatar) {
  const fake = new FakeObs();
  prepare(fake);
  const bus = new Bus();
  const obs = new ObsClient({ WebSocketImpl: fake.WebSocketImpl() });
  t.after(() => {
    obs.stop();
    bus.close();
  });
  obs.start('ws://127.0.0.1:4455', '');
  await waitFor(() => obs.connected);
  const saved = [];
  const named = [];
  const builder = new ObsSceneBuilder({ obs, bus, port: 8910, avatar, backup: async () => (saved.push(1), 'data/backups/x'), onScenes: (n) => named.push(n) });
  const item = (source, scene = SCENE_NAME) => fake.scenes.get(scene).find((i) => i.source === source);
  return { fake, bus, builder, saved, named, item };
}

test('OBS の配信の画面: 横画面だけを枠どおりに作り、今あるシーン・プロファイル・配信キーは変えない', async (t) => {
  const { fake, builder, saved, named, item } = await scenes(t);
  const before = JSON.stringify(fake.scenes.get('シーン'));
  const r = await builder.build();
  assert.deepEqual(r.made, [SCENE_NAME, AFK_SCENE_NAME]);
  assert.deepEqual(r.missing, ['心拍(Hyperate)']);
  assert.equal(saved.length, 1);
  assert.deepEqual(named, [{ sceneMain: SCENE_NAME, sceneAfk: AFK_SCENE_NAME }]);
  assert.equal(fake.programScene, SCENE_NAME);
  assert.equal(JSON.stringify(fake.scenes.get('シーン')), before);

  const names = fake.scenes.get(SCENE_NAME).map((i) => i.source);
  assert.equal(names[0], '配信者現る 背景');
  assert.ok(names.includes('VSeeFace'));
  assert.ok(![...fake.inputs.keys()].some((n) => n.includes('縦')), '縦画面のものは作らない');
  const game = item('配信者現る ゲーム画面').transform;
  assert.deepEqual([game.positionX, game.positionY, game.boundsWidth, game.boundsHeight, game.boundsType], [24, 24, 1440, 810, 'OBS_BOUNDS_SCALE_INNER']);
  assert.equal(item('VSeeFace').transform.cropToBounds, true);
  assert.match(fake.inputs.get('配信者現る 時計').settings.url, /^http:\/\/ov-\d+\.localhost:8910\/overlay\/clock\.html$/);
  // 時計は1つのソースを、両方のシーンに置く
  assert.ok(item('配信者現る 時計', AFK_SCENE_NAME));
  assert.equal(fake.calls('CreateInput').filter((d) => d.inputName === '配信者現る 時計').length, 1);
  for (const type of ['CreateProfile', 'SetCurrentProfile', 'SetProfileParameter', 'SetVideoSettings', 'SetStreamServiceSettings', 'SetCurrentSceneCollection', 'CreateSceneCollection', 'SetInputSettings']) {
    assert.equal(fake.calls(type).length, 0, type);
  }

  await assert.rejects(builder.build(), /もうあります/);
  Object.assign(item('配信者現る ゲーム画面').transform, { positionX: 500, boundsWidth: 10 });
  await builder.fit();
  assert.deepEqual([item('配信者現る ゲーム画面').transform.positionX, item('配信者現る ゲーム画面').transform.boundsWidth], [24, 1440]);
});

test('OBS の配信の画面: 選んだアバターのソフトを置く。なければ、その窓だけを映すものを作る', async (t) => {
  const { fake, builder, item } = await scenes(t, undefined, () => 'vts');
  await builder.build();
  const { kind, settings } = fake.inputs.get('VTube Studio');
  assert.deepEqual([kind, settings.window, settings.allow_transparency], ['game_capture', 'VTube Studio:UnityWndClass:VTube Studio.exe', true]);
  assert.equal(item('VTube Studio').transform.cropToBounds, true);
  assert.equal(item('VSeeFace'), undefined);
});

test('OBS の配信の画面: アバターを使わない人には、NO IMAGE のシルエットを置く', async (t) => {
  const { fake, builder, item } = await scenes(t, undefined, () => 'silhouette');
  assert.deepEqual((await builder.build()).missing.filter((x) => /アバター/.test(x)), []);
  const { kind, settings } = fake.inputs.get('配信者現る シルエット');
  assert.equal(kind, 'browser_source');
  assert.match(settings.url, /^http:\/\/ov-face\.localhost:\d+\/overlay\/silhouette\.html$/);
  assert.ok(item('配信者現る シルエット'));
  assert.equal(item('VSeeFace'), undefined);
  await builder.fit();
});

test('OBS の配信の画面: 途中で失敗したら、足したものだけを消す。配信中・録画中は作らない', async (t) => {
  const { fake, builder, saved } = await scenes(t, (f) => { f.inputs.set('VSeeFace', { kind: 'game_capture', settings: { mine: 1 }, muted: false }); });
  const inputs = [...fake.inputs.keys()];
  fake.failOn = (type, d) => type === 'CreateInput' && d.inputName === '配信者現る アラート';
  await assert.rejects(builder.build(), /CreateInput/);
  assert.deepEqual([...fake.scenes.keys()], ['シーン']);
  assert.deepEqual([...fake.inputs.keys()], inputs);
  assert.deepEqual(fake.inputs.get('VSeeFace').settings, { mine: 1 });
  fake.failOn = null;
  fake.recording = true;
  await assert.rejects(builder.build(), /配信中・録画中は/);
  assert.equal(saved.length, 1);
});

test('OBS の配信の画面: 画面が大きいときは割合で合わせ、古い OBS でも位置が決まる', async (t) => {
  const { fake, builder, item } = await scenes(t, (f) => {
    Object.assign(f.video, { baseWidth: 2560, baseHeight: 1440 });
    f.failOn = (type, d) => type === 'SetSceneItemTransform' && 'cropToBounds' in d.sceneItemTransform;
  });
  await builder.build();
  assert.equal(item('配信者現る ゲーム画面').transform.boundsWidth, 1920);
  assert.equal(boundsOf([10, 20, 30, 40], 2).positionY, 40);
  assert.ok(fake.scenes.has(AFK_SCENE_NAME));
});

// ---- 設定ファイル ----
test('OBS の設定ファイル: 今のプロファイルの録画フォルダを読み、シーンの保存ファイルを写す(配信キーのファイルは写さない)', async () => {
  const env = { APPDATA: tmp() };
  const home = path.join(env.APPDATA, 'obs-studio');
  const profile = path.join(home, 'basic', 'profiles', 'Main');
  await assert.rejects(backupObsScenes(tmp(), env), /やめました/);
  assert.equal(await obsRecordDir(env), null);
  fs.mkdirSync(profile, { recursive: true });
  fs.mkdirSync(path.join(home, 'basic', 'scenes'), { recursive: true });
  fs.writeFileSync(path.join(home, 'user.ini'), '\uFEFF[Basic]\nProfile=Main\nProfileDir=Main\n');
  fs.writeFileSync(path.join(profile, 'basic.ini'), '[Output]\nMode=Simple\n[SimpleOutput]\nFilePath=D:\\\\Rec\n');
  fs.writeFileSync(path.join(profile, 'service.json'), '{"key":"x"}');
  fs.writeFileSync(path.join(home, 'basic', 'scenes', 'a.json'), '{}');
  assert.equal(await obsRecordDir(env), 'D:\\Rec');
  const to = await backupObsScenes(tmp(), env);
  assert.deepEqual(fs.readdirSync(to), ['a.json']);
  fs.writeFileSync(path.join(home, 'user.ini'), '[Basic]\nProfileDir=..\\\\..\n');
  assert.equal(await obsRecordDir(env), null, 'プロファイルのフォルダの外は見ない');
});

test('OBS: スマホから、配信と録画を始める・止める', async (t) => {
  const { control, fake, bus } = await setup(t);
  Object.assign(control.timing, { outputMs: 300, outputCheckMs: 5 });
  await control.output('stream', true);
  await control.output('record', true);
  assert.deepEqual([bus.state.streaming, bus.state.recording], [true, true]);
  await control.output('record', false);
  await control.output('stream', false);
  assert.deepEqual([fake.streaming, bus.state.streaming, bus.state.recording], [false, false, false]);
  fake.refuseStart = true;
  await assert.rejects(control.output('stream', true), /確かめられません/);
});

test('OBS: 送り先が Twitch のときだけ、始める前に Twitch の題名を変える', async (t) => {
  const { control, fake } = await setup(t);
  Object.assign(control.timing, { outputMs: 300, outputCheckMs: 5 });
  const sent = [];
  control.twitchTitle = async ({ title }) => (sent.push(title), {});
  const r = await control.output('stream', true, { title: '新しい題名' });
  assert.deepEqual(r.titles.map((x) => [x.site, x.ok]), [['twitch', true]]);
  assert.equal(JSON.stringify(r).includes('secret-key'), false);
  assert.match(sent[0], /新しい題名$/);
  await control.output('stream', false);
  fake.streamService = { streamServiceType: 'rtmp_common', streamServiceSettings: { service: 'YouTube - RTMPS' } };
  assert.equal((await control.output('stream', true, { title: '別の題名' })).titles, undefined);
  assert.equal(sent.length, 1);
});
