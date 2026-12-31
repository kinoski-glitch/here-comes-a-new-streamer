// 配信の画面(シーン「配信者現る」)を作るところと、視聴者数を、偽物で確かめる(本物にはつながない)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FakeStreamlabs } from './helpers/fake-streamlabs.js';
import { waitFor } from './helpers/wait.js';
import { StreamlabsClient } from '../src/streamlabs/client.js';
import { SceneBuilder, SCENE_NAME, AFK_SCENE_NAME, LAYOUT, AFK_LAYOUT, placeIn } from '../src/streamlabs/scene.js';
import { backupScenes } from '../src/streamlabs/files.js';
import { Viewers } from '../src/stream/viewers.js';
import { Bus } from '../src/bus.js';

process.env.HUB_QUIET = '1';
const PUBLIC = path.resolve(import.meta.dirname, '..', 'public', 'overlay');

async function setup(t, prepare = () => {}, avatar) {
  const fake = await new FakeStreamlabs().start();
  prepare(fake);
  const bus = new Bus();
  const streamlabs = new StreamlabsClient(fake.options());
  t.after(async () => {
    streamlabs.stop();
    bus.close();
    await fake.stop();
  });
  streamlabs.start();
  await waitFor(() => streamlabs.connected);
  const saved = [];
  const afk = [];
  const builder = new SceneBuilder({ streamlabs, bus, port: 8910, avatar, backup: async () => (saved.push(1), 'data/backups/x'), onAfkScene: (name) => afk.push(name), sizeWaitMs: 40, stepMs: 5 });
  const sceneOf = (name) => fake.scenes.find((s) => s.name === name);
  const itemOf = (name, display, scene = SCENE_NAME) => {
    const src = fake.videoSources.find((s) => s.name === name);
    return fake.items.get(sceneOf(scene).id).find((i) => i.sourceId === src.sourceId && i.display === display);
  };
  return { fake, bus, builder, saved, afk, sceneOf, itemOf };
}

const near = (a, b) => assert.ok(Math.abs(a - b) < 0.01, `${a} は ${b} のはず`);

test('枠に合わせる: 中におさめて中央に / 枠いっぱいに広げて左右を切る', () => {
  const inside = placeIn([0, 0, 200, 100], { w: 100, h: 100 }, 2);
  assert.deepEqual(inside.position, { x: 100, y: 0 });
  assert.equal(inside.scale.x, 2);
  const cover = placeIn([10, 20, 400, 400], { w: 1600, h: 800 }, 1, true);
  assert.equal(cover.scale.x, 0.5);
  assert.deepEqual(cover.crop, { top: 0, bottom: 0, left: 400, right: 400 });
  assert.deepEqual(cover.position, { x: 10, y: 20 });
  // 縦に長いときは、頭ではなく下を切る
  assert.deepEqual(placeIn([0, 0, 100, 100], { w: 100, h: 300 }, 1, true).crop, { top: 0, bottom: 200, left: 0, right: 0 });
});

test('並べ方: ページがあり、枠は画面からはみ出さない', () => {
  for (const item of [...LAYOUT, ...AFK_LAYOUT]) {
    if (item.page) assert.ok(fs.existsSync(path.join(PUBLIC, item.page.split('?')[0])), item.page);
    assert.ok(item.h || item.v, item.name);
    for (const [box, w, h] of [[item.h, 1920, 1080], [item.v, 1080, 1920]]) if (box) assert.ok(box[0] >= 0 && box[1] >= 0 && box[0] + box[2] <= w && box[1] + box[3] <= h, `${item.name || item.have}`);
  }
});

test('作る: 前のシーンはそのまま、横と縦が全部組になり、使わない側は隠れる', async (t) => {
  const { fake, builder, saved, sceneOf, itemOf } = await setup(t);
  const before = structuredClone(fake.scenes);
  const r = await builder.build();
  assert.deepEqual([r.missing, r.unseen, saved.length], [[], [], 1]);
  assert.deepEqual(fake.scenes.slice(0, 3), before);
  const scene = sceneOf(SCENE_NAME);
  assert.equal(fake.active, scene.id);

  const items = fake.items.get(scene.id);
  assert.equal(items.length, LAYOUT.length * 2);
  const map = fake.nodeMaps[scene.id];
  assert.equal(Object.keys(map).length, LAYOUT.length);
  for (const [h, v] of Object.entries(map)) {
    const a = items.find((i) => i.id === h);
    const b = items.find((i) => i.id === v);
    assert.deepEqual([a.display, b.display], ['horizontal', 'vertical']);
    assert.equal(a.sourceId, b.sourceId);
  }
  // 横を全部、縦を全部。いちばん奥(最後)は背景
  assert.ok(items.slice(0, LAYOUT.length).every((i) => i.display === 'horizontal'));
  const nameOf = (i) => fake.videoSources.find((s) => s.sourceId === i.sourceId).name;
  assert.equal(nameOf(items[LAYOUT.length - 1]), '配信者現る 背景');

  assert.equal(itemOf('配信者現る 背景', 'vertical').visible, false);
  assert.equal(itemOf('配信者現る チャット(Twitch・縦)', 'horizontal').visible, false);
  assert.equal(itemOf('配信者現る チャット(Twitch・縦)', 'vertical').visible, true);
  // 横は 2560×1440 なので 4/3 倍
  near(itemOf('配信者現る 時計', 'horizontal').transform.position.x, 1984);
  // ゲームは SF6 の窓だけ。モニター全体は置かない(通知が映らないように)
  near(itemOf('配信者現る ゲーム画面', 'horizontal').transform.scale.x, 0.75);
  near(itemOf('配信者現る ゲーム画面', 'vertical').transform.scale.x, 1080 / 2560);
  assert.match(fake.videoSources.find((s) => s.type === 'game_capture' && s.settings).settings.window, /:StreetFighter6\.exe$/);
  assert.equal(itemOf('画面キャプチャ', 'horizontal'), undefined);
  // 映ってから大きさがわかる VSeeFace も合っている
  near(itemOf('VSeeFace', 'vertical').transform.scale.y, 540 / 720);
  // つなげる数の上限を分けあわないよう、名前は全部ちがう
  const hosts = fake.videoSources.filter((x) => x.settings?.url).map((x) => new URL(x.settings.url).host);
  assert.equal(new Set(hosts).size, hosts.length);
  // 見出しのないチャットは作らない(出どころを示すため)
  for (const s of fake.videoSources.filter((x) => /チャット/.test(x.name))) assert.match(s.settings.url, /^http:\/\/ov-\d+\.localhost:8910\/overlay\/chat\.html\?platforms=twitch&label=1$/);
});

test('離席中の画面: 時計などは同じソースを同じ場所に。もうあるシーンは触らず、ないほうだけを作る', async (t) => {
  const { fake, builder, afk, sceneOf, itemOf } = await setup(t);
  assert.deepEqual((await builder.build()).made, [SCENE_NAME, AFK_SCENE_NAME]);
  assert.deepEqual(afk, [AFK_SCENE_NAME]);
  const names = fake.videoSources.map((s) => s.name);
  assert.equal(new Set(names).size, names.length);
  for (const d of ['horizontal', 'vertical']) {
    assert.deepEqual(itemOf('配信者現る 時計', d, AFK_SCENE_NAME).transform, itemOf('配信者現る 時計', d).transform);
    for (const n of ['配信者現る ゲーム画面', 'VSeeFace', '画面キャプチャ']) assert.equal(itemOf(n, d, AFK_SCENE_NAME), undefined);
  }
  assert.equal(Object.keys(fake.nodeMaps[sceneOf(AFK_SCENE_NAME).id]).length, AFK_LAYOUT.length);

  // 使う人が離席中のほうだけを消して、作り直す
  const main = structuredClone(fake.items.get(sceneOf(SCENE_NAME).id));
  const sources = fake.videoSources.length;
  fake.items.delete(sceneOf(AFK_SCENE_NAME).id);
  fake.scenes = fake.scenes.filter((s) => s.name !== AFK_SCENE_NAME);
  fake.switchScene('s1');
  assert.deepEqual((await builder.build()).made, [AFK_SCENE_NAME]);
  assert.deepEqual(fake.items.get(sceneOf(SCENE_NAME).id), main);
  assert.equal(fake.videoSources.length, sources);
  assert.equal(fake.active, 's1'); // 出しているシーンは変えない
});

test('作る: SF6 が動いていなければ、横画面と同じ大きさとみなして置く', async (t) => {
  const { builder, itemOf } = await setup(t, (f) => (f.gameSize = null));
  assert.deepEqual((await builder.build()).unseen, ['ゲーム画面(SF6)']);
  near(itemOf('配信者現る ゲーム画面', 'horizontal').transform.scale.x, 0.75);
});

test('作る: 同じ名前のシーンがある・縦画面がない・配信中・バックアップが取れないときは、何も変えない', async (t) => {
  const { fake, bus, builder } = await setup(t);
  const count = () => [fake.scenes.length, fake.videoSources.length, fake.active].join();
  const was = count();
  fake.setStreaming('live');
  await assert.rejects(builder.build(), /配信中/);
  fake.setStreaming('offline');
  fake.setRecording('recording', { display: 'vertical' });
  await assert.rejects(builder.build(), /録画中/);
  fake.setRecording('offline', { display: 'vertical' });
  bus.setState({ streaming: true });
  await assert.rejects(builder.build(), /配信中/);
  bus.setState({ streaming: false });
  const maps = fake.nodeMaps;
  fake.nodeMaps = {};
  await assert.rejects(builder.build(), /デュアル出力/);
  fake.nodeMaps = maps;
  const backup = builder.backup;
  builder.backup = async () => { throw new Error('写せない'); };
  await assert.rejects(builder.build(), /写せない/);
  builder.backup = backup;
  assert.equal(count(), was);
  await builder.build();
  await assert.rejects(builder.build(), /もうあります/);
});

test('回数の上限で断られたら、待ってやり直す。続けて断られたらあきらめる', async (t) => {
  const { fake, builder } = await setup(t);
  fake.limited = 2;
  assert.equal((await builder.build()).made.length, 2);
  fake.limited = 9;
  await assert.rejects(builder.fit(), /limit of calls/);
  assert.equal(fake.limited, 5); // はじめの1回と、やり直しの3回
});

test('作る: 途中で失敗したら、足しかけたものだけを消す', async (t) => {
  const { fake, builder } = await setup(t, (f) => (f.failOn = 'createNodeMapEntry'));
  await assert.rejects(builder.build(), /こわれています/);
  assert.deepEqual(fake.scenes.map((s) => s.name), ['シーン', 'シーン (1)', 'VTuber']);
  assert.equal(fake.videoSources.length, 3);
  assert.equal(fake.active, 's1');
  fake.failOn = null;
  await builder.build(); // やり直せる
});

test('ないソースは飛ばして伝える。VSeeFace をあとから起動したら、合わせ直せる', async (t) => {
  const { fake, builder, itemOf } = await setup(t, (f) => {
    f.avatarSize = null;
    f.videoSources = f.videoSources.filter((s) => s.name !== 'Hyperate');
  });
  await assert.rejects(builder.fit(), /シーンがありません/);
  const r = await builder.build();
  assert.deepEqual([r.missing, r.unseen], [['心拍(Hyperate)'], ['アバター(VSeeFace)']]);
  fake.avatarSize = { width: 800, height: 600 };
  assert.deepEqual((await builder.fit()).unseen, []);
  near(itemOf('VSeeFace', 'vertical').transform.scale.y, 540 / 600);
});

test('VTube Studio を選んでいるときは、それを置く。ソースがなければ、その窓だけを映すものを作る', async (t) => {
  const { fake, builder, itemOf } = await setup(t, undefined, () => 'vts');
  const r = await builder.build();
  assert.deepEqual([r.missing, r.unseen], [[], ['アバター(VTube Studio)']]);
  const src = fake.videoSources.find((s) => s.name === 'VTube Studio');
  assert.deepEqual([src.type, src.settings.window, src.settings.allow_transparency], ['game_capture', 'VTube Studio:UnityWndClass:VTube Studio.exe', true]);
  assert.equal(itemOf('VSeeFace', 'horizontal'), undefined);
  Object.assign(src, { width: 1280, height: 720 });
  assert.deepEqual((await builder.fit()).unseen, []);
  near(itemOf('VTube Studio', 'vertical').transform.scale.y, 540 / 720);
});

test('アバターを使わない人には、NO IMAGE のシルエットを横と縦に置く', async (t) => {
  const { fake, builder, itemOf } = await setup(t, undefined, () => 'silhouette');
  const r = await builder.build();
  assert.deepEqual([r.missing, r.unseen], [[], []]);
  const src = fake.videoSources.find((s) => s.name === '配信者現る シルエット');
  assert.equal(src.type, 'browser_source');
  assert.match(src.settings.url, /\/overlay\/silhouette\.html$/);
  near(itemOf('配信者現る シルエット', 'horizontal').transform.scale.y, (404 / 400) * (2560 / 1920));
  near(itemOf('配信者現る シルエット', 'vertical').transform.scale.y, 530 / 400);
  assert.equal(itemOf('VSeeFace', 'horizontal'), undefined);
});

test('シーンの保存ファイルを写す。見つからなければ失敗にする', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-bk-'));
  const from = path.join(dir, 'slobs-client', 'SceneCollections');
  fs.mkdirSync(from, { recursive: true });
  await assert.rejects(backupScenes(dir, { APPDATA: dir }), /バックアップ/);
  await assert.rejects(backupScenes(dir, {}), /バックアップ/);
  fs.writeFileSync(path.join(from, 'manifest.json'), '{}');
  fs.writeFileSync(path.join(from, 'a.json'), '{"x":1}');
  const to = await backupScenes(path.join(dir, 'data'), { APPDATA: dir }, new Date('2026-12-25T01:02:03Z'));
  assert.equal(path.basename(to), 'streamlabs-20261225010203');
  assert.equal(fs.readFileSync(path.join(to, 'a.json'), 'utf8'), '{"x":1}');
});

test('視聴者数: 配信中だけ聞き、失敗したら古い数を残さない', async (t) => {
  const bus = new Bus();
  t.after(() => bus.close());
  let answer = async () => 7;
  let asked = 0;
  new Viewers({ bus, twitch: { viewerCount: () => (asked++, answer()) }, intervalMs: 10 });
  bus.setState({ recording: true });
  assert.equal(asked, 0);
  bus.setState({ streaming: true });
  await waitFor(() => bus.state.viewers.twitch === 7);
  answer = async () => { throw new Error('だめ'); };
  await waitFor(() => bus.state.viewers.twitch === null);
  answer = async () => 9;
  await waitFor(() => bus.state.viewers.twitch === 9);
  bus.setState({ streaming: false });
  assert.equal(bus.state.viewers.twitch, null);
  const n = asked;
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(asked, n);
});
