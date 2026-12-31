// 試し用のシーン「配信者現る 試し」とネタバレ隠しを、偽物の Streamlabs と OBS で確かめる
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeStreamlabs } from './helpers/fake-streamlabs.js';
import { FakeObs } from './helpers/fake-obs.js';
import { waitFor } from './helpers/wait.js';
import { StreamlabsClient } from '../src/streamlabs/client.js';
import { SceneBuilder, placeIn } from '../src/streamlabs/scene.js';
import { ObsClient } from '../src/obs/client.js';
import { ObsSceneBuilder } from '../src/obs/scene.js';
import { Software } from '../src/broadcast/software.js';
import { StreamlabsSoftware } from '../src/broadcast/streamlabs.js';
import { ObsSoftware } from '../src/broadcast/obs.js';
import { TRIAL_NAME, TrialScene, gameCapture, trialItems } from '../src/broadcast/trial.js';
import { StreamControl } from '../src/stream/control.js';
import { Layouts } from '../src/layouts/layouts.js';
import { findGame } from '../src/game/detect.js';
import { TtsReader } from '../src/tts/reader.js';
import { Alerts } from '../src/stream/alerts.js';
import { Bus } from '../src/bus.js';

process.env.HUB_QUIET = '1';
const SF6 = { exe: 'StreetFighter6.exe', name: 'スト6', category: 'Street Fighter 6' };
const RPG = { exe: 'Romancing2.exe', name: 'ロマサガ2', category: 'Romancing SaGa 2: Revenge of the Seven' };
const RETRO = { exe: 'Retro.exe', name: 'レトロ', category: 'Super Mario Bros.' };

async function setup(t, id, prepare = () => {}) {
  const fakeSl = await new FakeStreamlabs().start();
  const fakeObs = new FakeObs();
  prepare(id === 'obs' ? fakeObs : fakeSl);
  const bus = new Bus();
  const settings = { chat: { from: 'auto' }, broadcast: { software: id }, twitch: { login: 'me' }, youtube: { channelId: '' }, game: { mode: 'auto', mappings: [] }, calls: [], streamlabs: {}, obs: {}, afk: {}, tts: { enabled: true, platforms: { twitch: true }, maxLength: 60 }, alerts: { types: { cheer: { enabled: true, template: '{user} さん' } } } };
  const config = { settings };
  const streamlabs = new StreamlabsClient(fakeSl.options());
  const obs = new ObsClient({ WebSocketImpl: fakeObs.WebSocketImpl() });
  const software = new Software({
    list: [new StreamlabsSoftware({ client: streamlabs, recordDir: async () => null }), new ObsSoftware({ client: obs, options: () => ({ port: 4455, password: '' }), savedRecordDir: async () => null })],
    choose: () => id,
  });
  const playing = { now: SF6 };
  const control = new StreamControl({ config, bus, software, sessions: { current: null }, gameDetector: async () => playing.now });
  const layouts = new Layouts();
  const backups = [];
  const backup = async () => (backups.push(1), 'data/backups/x');
  const events = [];
  const trial = new TrialScene({
    config, software, bus, layouts, port: 8910,
    builders: { streamlabs: new SceneBuilder({ streamlabs, bus, port: 8910, backup }), obs: new ObsSceneBuilder({ obs, bus, port: 8910, backup }) },
    findGame: async () => playing.now, refreshGame: () => control.resolveGame(), onSpoiler: () => events.push('spoiler'),
    timing: { seeMs: [5, 10], gameMs: 10 },
  });
  t.after(async () => {
    await trial.close();
    software.stop();
    bus.close();
    await fakeSl.stop();
  });
  await control.resolveGame();
  software.start();
  trial.start();
  await waitFor(() => bus.state.software.connected);
  return { fakeSl, fakeObs, bus, config, layouts, trial, playing, backups, events, control };
}

const slItem = (fake, name, display = 'horizontal') => {
  const scene = fake.scenes.find((s) => s.name === TRIAL_NAME);
  const src = fake.videoSources.find((s) => s.name === name);
  return fake.items.get(scene.id).find((i) => i.sourceId === src.sourceId && i.display === display);
};
const obsItem = (fake, name) => fake.scenes.get(TRIAL_NAME).find((i) => i.source === name);
const at = (t) => [t.position.x, t.position.y, t.scale.x].map((n) => Math.round(n * 1000) / 1000);
const GAME = '配信者現る 試し ゲーム画面';

test('Streamlabs: 試し用のシーンだけを足し、SF6 の並びで置く。ゲームが変わる・並びを直すと、その場で動く', async (t) => {
  const { fakeSl: fake, trial, playing, layouts, bus, backups } = await setup(t, 'streamlabs');
  const before = structuredClone(fake.scenes);
  const r = await trial.build();
  assert.deepEqual([r.made, backups.length, r.missing], [[TRIAL_NAME], 1, []]);
  assert.deepEqual(fake.scenes.slice(0, before.length), before);
  await waitFor(() => bus.state.spoiler.ready);
  // 2560×1440 の画面なので、1920×1080 の並びの 4/3 倍
  await waitFor(() => at(slItem(fake, GAME).transform)[2] === 0.75);
  assert.deepEqual(at(slItem(fake, GAME).transform), [32, 32, 0.75]);
  const maps = fake.nodeMaps[fake.scenes.at(-1).id];
  assert.equal(Object.keys(maps).length, 8, '横と縦が全部組になっている');

  playing.now = RPG;
  await waitFor(() => at(slItem(fake, GAME).transform)[2] === 1);
  assert.equal(fake.videoSources.find((s) => s.name === GAME).settings.window, '::Romancing2.exe');
  await waitFor(() => slItem(fake, 'Hyperate').visible === false, '没入型では心拍を出さない');
  assert.ok(slItem(fake, 'VSeeFace').visible);

  // 閉じただけでは変えない
  playing.now = null;
  await new Promise((res) => setTimeout(res, 60));
  assert.equal(bus.state.game.current.exe, RPG.exe);

  const one = layouts.one({ kind: 'genre', id: 'rpg' });
  one.now.horizontal.avatar = null;
  layouts.save({ kind: 'genre', id: 'rpg', horizontal: one.now.horizontal, vertical: one.now.vertical });
  bus.publish('layout', {});
  await waitFor(() => slItem(fake, 'VSeeFace').visible === false);

  // もう1回押しても、増えない
  const count = fake.videoSources.length;
  await trial.build();
  assert.deepEqual([fake.scenes.length, fake.videoSources.length], [before.length + 1, count]);
});

test('Streamlabs: レトロ(4:3)は両わきを切って枠いっぱいに。配信中でも、並びは合わせる', async (t) => {
  const { fakeSl: fake, trial, playing, bus } = await setup(t, 'streamlabs');
  await trial.build();
  await waitFor(() => bus.state.spoiler.ready);
  fake.setStreaming('live');
  await waitFor(() => bus.state.streaming);
  playing.now = RETRO;
  await waitFor(() => slItem(fake, GAME).transform.crop.left > 0);
  const { crop, position, scale } = slItem(fake, GAME).transform;
  assert.equal(crop.left, crop.right);
  assert.ok(Math.abs((2560 - crop.left * 2) * scale.x - (1376 * 4) / 3) < 2, '枠の幅ちょうど');
  assert.equal(position.x, 32);
});

test('Streamlabs: 配信中・録画中は作らない。途中で失敗したら、足したものだけを消す', async (t) => {
  const { fakeSl: fake, trial, bus } = await setup(t, 'streamlabs');
  const names = () => [fake.scenes.map((s) => s.name), fake.videoSources.map((s) => s.name)];
  const before = names();
  fake.setRecording('recording');
  await waitFor(() => bus.state.recording);
  await assert.rejects(trial.build(), /配信中・録画中/);
  fake.setRecording('offline');
  await waitFor(() => !bus.state.recording);
  fake.failOn = 'createNodeMapEntry';
  await assert.rejects(trial.build(), /こわれています/);
  assert.deepEqual(names(), before);
});

test('Streamlabs: まだ起動していないゲームは、映ってから合わせる', async (t) => {
  const { fakeSl: fake, trial, bus } = await setup(t, 'streamlabs', (f) => (f.gameSize = null));
  await trial.build();
  await waitFor(() => bus.state.spoiler.ready);
  Object.assign(fake.videoSources.find((s) => s.name === GAME), { width: 1280, height: 720 });
  await waitFor(() => at(slItem(fake, GAME).transform)[2] === 1.5);
});

test('ネタバレ隠し: 板で隠してからぼかす。チャットの読み上げと視聴者の文も止める。外すと元に戻る', async (t) => {
  for (const id of ['streamlabs', 'obs']) {
    const { fakeSl, fakeObs, trial, bus, config, events } = await setup(t, id);
    await assert.rejects(trial.setSpoiler(true), /試し/);
    await trial.build();
    await waitFor(() => bus.state.spoiler.ready);
    await trial.follow();
    const seen = [];
    bus.on('state', (s) => seen.push(`${s.spoiler.on}/${s.spoiler.blurred}`));
    await trial.toggleSpoiler();
    assert.deepEqual([...new Set(seen)].slice(-2), ['true/false', 'true/true'], id);
    assert.deepEqual(events, ['spoiler']);
    const filters = () => (id === 'obs' ? fakeObs.inputs.get(GAME).filters.map((f) => [f.filterSettings.resolution, f.filterEnabled]) : fakeSl.filters.get(fakeSl.videoSources.find((s) => s.name === GAME).sourceId).map((f) => [f.settings.resolution, f.visible]));
    assert.deepEqual(filters(), [['32x18', true], [id === 'obs' ? '1920x1080' : '2560x1440', true]]);
    const tts = new TtsReader({ config, bus, engineFactory: () => ({ synthesize: async () => Buffer.alloc(0) }) });
    tts.onChat({ platform: 'twitch', text: '犯人は…', user: { name: 'a' } });
    assert.equal(tts.queue.length, 0);
    assert.equal(new Alerts({ config, bus }).handle({ type: 'cheer', platform: 'twitch', user: 'b', message: '犯人は…' }).message, '');
    await trial.toggleSpoiler();
    assert.deepEqual([bus.state.spoiler.on, filters().every(([, on]) => !on)], [false, true]);
    await trial.toggleSpoiler();
    assert.deepEqual([bus.state.spoiler.blurred, filters().length], [true, 2], 'フィルターは増えない');
  }
});

test('ネタバレ隠し: ぼかせなければ板のまま。配信者現るを開き直しても、ぼけていれば「隠している」に戻る', async (t) => {
  const a = await setup(t, 'obs', (f) => (f.failOn = (type) => type === 'CreateSourceFilter'));
  await a.trial.build();
  await waitFor(() => a.bus.state.spoiler.ready);
  await a.trial.setSpoiler(true);
  assert.deepEqual([a.bus.state.spoiler.on, a.bus.state.spoiler.blurred], [true, false]);
  const b = await setup(t, 'obs', (f) => {
    f.scenes.set(TRIAL_NAME, []);
    f.inputs.set(GAME, { kind: 'game_capture', settings: {}, muted: false, filters: ['ネタバレ隠し 1', 'ネタバレ隠し 2'].map((filterName) => ({ filterName, filterEnabled: true })) });
  });
  await waitFor(() => b.bus.state.spoiler.on && b.bus.state.spoiler.blurred);
});

test('OBS: 横だけの試し用のシーンを足し、使わないものは隠しておく。ゲームが変わると動く', async (t) => {
  const { fakeObs: fake, trial, playing, bus } = await setup(t, 'obs');
  const before = [...fake.scenes.keys()];
  const r = await trial.build();
  assert.deepEqual(r.missing, ['心拍(Hyperate)']);
  assert.deepEqual([...fake.scenes.keys()], [...before, TRIAL_NAME]);
  assert.deepEqual(fake.scenes.get(TRIAL_NAME).map((i) => i.source), ['配信者現る 試し 下地', GAME, 'VSeeFace', '配信者現る 試し 部品', '配信者現る 読み上げ音声']);
  assert.match(fake.inputs.get('配信者現る 試し 部品').settings.url, /^http:\/\/ov-t3\.localhost:8910\/overlay\/stage\.html\?layer=front$/);
  await waitFor(() => bus.state.spoiler.ready);
  playing.now = RPG;
  await waitFor(() => obsItem(fake, GAME).transform.boundsWidth === 1920);
  playing.now = { exe: null, name: '雑談', category: 'Just Chatting' };
  await waitFor(() => obsItem(fake, GAME).enabled === false);
  playing.now = RETRO;
  await waitFor(() => obsItem(fake, GAME).enabled && obsItem(fake, GAME).transform.cropToBounds === true);
  assert.equal(obsItem(fake, GAME).transform.boundsAlignment, 0, '真ん中から切る');
});

test('映す窓: SF6 は今と同じ。ほかは実行ファイルの名前だけ。Unreal Engine のゲームは本体の名前で合わせる', () => {
  assert.equal(gameCapture('StreetFighter6.exe').window, 'Street Fighter 6:via:StreetFighter6.exe');
  assert.equal(gameCapture('a#b.exe').window, '::a#22b.exe');
  assert.equal(findGame(new Set(['tropico6.exe', 'tropico6-win64-shipping.exe'])).process, 'Tropico6-Win64-Shipping.exe');
  assert.equal(findGame(new Set(['streetfighter6.exe'])).process, undefined);
  assert.deepEqual(placeIn([0, 0, 100, 100], { w: 100, h: 300 }, 1, 'middle').crop, { top: 100, bottom: 100, left: 0, right: 0 });
  const layouts = new Layouts();
  for (const id of layouts.ids('genre')) assert.equal(trialItems(layouts.resolve({ genre: id }), null).length, 8);
});
