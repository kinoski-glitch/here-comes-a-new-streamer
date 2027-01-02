// 並びを、Streamlabs・OBS のシーンとして書き出す。偽物の配信ソフトで確かめる
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { FakeStreamlabs } from './helpers/fake-streamlabs.js';
import { FakeObs } from './helpers/fake-obs.js';
import { StreamlabsClient } from '../src/streamlabs/client.js';
import { SceneBuilder } from '../src/streamlabs/scene.js';
import { ObsClient } from '../src/obs/client.js';
import { ObsSceneBuilder } from '../src/obs/scene.js';
import { Software } from '../src/broadcast/software.js';
import { StreamlabsSoftware } from '../src/broadcast/streamlabs.js';
import { ObsSoftware } from '../src/broadcast/obs.js';
import { SceneExport } from '../src/broadcast/export.js';
import { Layouts } from '../src/layouts/layouts.js';
import { Bus } from '../src/bus.js';

process.env.HUB_QUIET = '1';
const SF6 = { exe: 'StreetFighter6.exe', name: 'スト6', category: 'Street Fighter 6' };

// かんたん配信を使っている人が、ほかの配信ソフトへ書き出す
async function setup(t, { use = 'studio', game = SF6, off = false, connectMs = 1000 } = {}) {
  const fakeSl = await new FakeStreamlabs().start();
  const fakeObs = new FakeObs();
  const bus = new Bus();
  bus.setState({ game: { current: game } });
  const streamlabs = new StreamlabsClient(fakeSl.options());
  const obs = new ObsClient({ WebSocketImpl: fakeObs.WebSocketImpl() });
  const studio = Object.assign(new EventEmitter(), { id: 'studio', name: 'かんたん配信', connected: false, start() {}, stop() {} });
  const software = new Software({
    list: [new StreamlabsSoftware({ client: streamlabs, recordDir: async () => null }), new ObsSoftware({ client: obs, options: () => ({ port: 4455, password: '' }), savedRecordDir: async () => null }), studio],
    choose: () => use,
  });
  const heard = [];
  for (const ev of ['connected', 'disconnected', 'failed']) software.on(ev, () => heard.push(ev));
  const layouts = new Layouts();
  const backups = [];
  const backup = async () => (backups.push(1), 'data/backups/x');
  const out = new SceneExport({
    software, bus, layouts, port: 8910, off,
    builders: { streamlabs: new SceneBuilder({ streamlabs, bus, port: 8910, backup }), obs: new ObsSceneBuilder({ obs, bus, port: 8910, backup }) },
    exe: () => game?.exe || null,
    exeFor: (c) => (c.includes(SF6.category) ? SF6.exe : null),
    timing: { connectMs, seeMs: 60, stepMs: 10 },
  });
  software.start();
  t.after(async () => {
    software.stop();
    streamlabs.stop();
    obs.stop();
    bus.close();
    await fakeSl.stop();
  });
  return { fakeSl, fakeObs, bus, out, layouts, backups, streamlabs, obs, heard };
}

const urlOf = (src) => src?.settings.url;

test('Streamlabs: かんたん配信のままで書き出せる。つなぐのは作るあいだだけで、今あるシーンは変えない', async (t) => {
  const { fakeSl: fake, out, backups, streamlabs, heard } = await setup(t);
  const before = structuredClone(fake.scenes);
  const r = await out.run({ software: 'streamlabs', kind: 'genre', id: 'fighting', afk: true });
  assert.deepEqual([r.made, r.fitted, r.pick, backups.length], [['配信者現る 格闘ゲーム 離席中', '配信者現る 格闘ゲーム'], [], null, 1]);
  assert.deepEqual(fake.scenes.slice(0, before.length), before);
  assert.equal(fake.scenes.find((s) => s.id === fake.active)?.name, '配信者現る 格闘ゲーム', 'ふだんのほうを画面に出す');
  const src = (name) => fake.videoSources.find((s) => s.name === `配信者現る 格闘ゲーム ${name}`);
  assert.equal(urlOf(src('下地')), 'http://ov-e1.localhost:8910/overlay/stage.html?layer=back&genre=fighting');
  assert.match(urlOf(src('部品(縦)')), /display=vertical&quiet=1&genre=fighting$/);
  assert.match(urlOf(src('離席')), /scene=afk&genre=fighting$/);
  assert.match(src('ゲーム画面').settings.window, /StreetFighter6\.exe$/);
  assert.equal(streamlabs.connected, false, '終わったら切る');
  assert.deepEqual(heard, [], '使っている配信ソフトの知らせには混ざらない');

  // もう一度押しても増えず、選びなおした窓も変えない
  src('ゲーム画面').settings.window = '自分で選んだ窓';
  const count = [fake.scenes.length, fake.videoSources.length];
  const again = await out.run({ software: 'streamlabs', kind: 'genre', id: 'fighting', afk: true });
  assert.deepEqual([again.made, again.fitted.length, [fake.scenes.length, fake.videoSources.length]], [[], 2, count]);
  assert.equal(src('ゲーム画面').settings.window, '自分で選んだ窓');
});

test('OBS: 別の並びを2つ書き出せる。ちがうジャンルのゲームは、窓を空のままにして知らせる', async (t) => {
  const { fakeObs: fake, out, obs, layouts } = await setup(t);
  const a = await out.run({ software: 'obs', kind: 'genre', id: 'rpg' });
  const b = await out.run({ software: 'obs', kind: 'title', id: 'street-fighter-6' });
  assert.deepEqual([a.pick, a.source, b.pick], ['game', '配信者現る RPG ゲーム画面', null]);
  assert.equal(fake.inputs.get('配信者現る RPG ゲーム画面').settings.window, '');
  const [name] = b.made;
  assert.ok(fake.scenes.has(name) && fake.scenes.has('配信者現る RPG'));
  assert.match(fake.inputs.get(`${name} ゲーム画面`).settings.window, /StreetFighter6\.exe$/);
  assert.ok(![...fake.inputs.keys()].some((k) => k.includes('(縦)')), '縦のものは作らない');
  assert.equal(obs.connected, false);

  // 並びを直して、もう一度押すと動く
  const one = layouts.one({ kind: 'genre', id: 'rpg' });
  one.now.horizontal.avatar = [100, 200, 300, 300];
  layouts.save({ kind: 'genre', id: 'rpg', horizontal: one.now.horizontal, vertical: one.now.vertical });
  await out.run({ software: 'obs', kind: 'genre', id: 'rpg' });
  const at = fake.scenes.get('配信者現る RPG').find((i) => i.source === 'VSeeFace').transform;
  assert.deepEqual([at.positionX, at.positionY, at.boundsWidth], [100, 200, 300]);
});

test('画面の共有の並びは、画面キャプチャを置いて、どの画面かを選んでもらう', async (t) => {
  for (const id of ['streamlabs', 'obs']) {
    const { fakeSl, fakeObs, out } = await setup(t);
    const r = await out.run({ software: id, kind: 'genre', id: 'screen' });
    assert.deepEqual([r.pick, r.source], ['screen', '配信者現る 画面の共有 映す画面']);
    const kind = id === 'obs' ? fakeObs.inputs.get(r.source).kind : fakeSl.videoSources.find((s) => s.name === r.source).type;
    assert.equal(kind, 'monitor_capture');
  }
});

test('どの並びも、両方の配信ソフトに書き出せる', async (t) => {
  const { out, layouts, fakeObs, fakeSl } = await setup(t);
  const ids = layouts.ids('genre');
  for (const software of ['obs', 'streamlabs']) for (const id of ids) assert.equal((await out.run({ software, kind: 'genre', id })).made.length, 1, `${software} ${id}`);
  assert.equal(fakeObs.scenes.size, ids.length + 1);
  assert.equal(new Set(fakeSl.scenes.map((s) => s.name)).size, ids.length + 3);
});

test('使っている配信ソフトへ書き出したときは、つないだままにする', async (t) => {
  const { out, obs } = await setup(t, { use: 'obs' });
  await out.run({ software: 'obs', kind: 'genre', id: 'rpg' });
  assert.equal(obs.connected, true);
});

test('作れないとき: 起動していない・配信中・お試し・知らない並び。途中で失敗したら、2つとも残さない', async (t) => {
  const { out, fakeObs, fakeSl, bus, obs } = await setup(t, { connectMs: 150 });
  fakeObs.down = true;
  await assert.rejects(out.run({ software: 'obs', kind: 'genre', id: 'rpg' }), /OBS/);
  fakeObs.down = false;
  await assert.rejects(out.run({ software: 'studio', kind: 'genre', id: 'rpg' }), /書き出す先/);
  await assert.rejects(out.run({ software: 'obs', kind: 'genre', id: '../secrets' }), /見つかりません/);
  bus.setState({ streaming: true });
  await assert.rejects(out.run({ software: 'obs', kind: 'genre', id: 'rpg' }), /配信中/);
  assert.equal(obs.connected, false, '断ったときも切る');
  bus.setState({ streaming: false });

  const before = [fakeSl.scenes.length, fakeSl.videoSources.length];
  let n = 0;
  Object.defineProperty(fakeSl, 'failOn', { get: () => (n > 3 ? 'createSource' : null), configurable: true });
  const answer = fakeSl.answerScene.bind(fakeSl);
  fakeSl.answerScene = (r, method, a) => (method === 'createSource' && n++, answer(r, method, a));
  await assert.rejects(out.run({ software: 'streamlabs', kind: 'genre', id: 'rpg', afk: true }), /こわれています/);
  assert.deepEqual([fakeSl.scenes.length, fakeSl.videoSources.length], before);

  const demo = await setup(t, { off: true });
  await assert.rejects(demo.out.run({ software: 'obs', kind: 'genre', id: 'rpg' }), /お試し/);
});
