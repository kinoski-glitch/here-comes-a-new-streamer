// ゲームごとのレイアウト: 重ね方と、もらったファイルの確かめ
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Layouts, checkLayout, studioView, withoutFace, DISPLAYS } from '../src/layouts/layouts.js';
import { knownGames } from '../src/game/games.js';
import { AFK_LAYOUT, LAYOUT } from '../src/streamlabs/scene.js';

process.env.HUB_QUIET = '1';

test('ゲームのカテゴリーから、型 → ジャンル → タイトルの順に重ねる', () => {
  const l = new Layouts();
  const sf6 = l.resolve({ category: 'street fighter 6' });
  assert.deepEqual([sf6.title, sf6.genre, sf6.names.length], ['street-fighter-6', 'fighting', 3]);
  assert.ok(sf6.horizontal.parts.input && sf6.horizontal.parts.mr);
  assert.equal(sf6.horizontal.parts.title, undefined, 'null は出さない');
  assert.ok(sf6.vertical.parts.title, '縦には影響しない');

  const saga = l.resolve({ category: 'Romancing SaGa 2: Revenge of the Seven' });
  assert.deepEqual([saga.title, saga.genre, saga.type], [null, 'rpg', 'immersive']);
  assert.ok(!saga.horizontal.parts.input && !saga.horizontal.parts.mr);
  assert.deepEqual([saga.horizontal.game, saga.horizontal.look], [[0, 0, 1920, 1080], { chat: { clear: true, sec: 20 } }]);
  assert.deepEqual(saga.horizontal.afk.look, {}, '離席中のチャットは、透明にも、消えるようにもしない');
  assert.deepEqual(sf6.horizontal.look, {});

  const other = l.resolve({ category: '知らないゲーム' });
  assert.deepEqual([other.title, other.genre, other.names], [null, null, ['枠つき']]);
  assert.equal(l.resolve({ category: 'TEKKEN 8' }).horizontal.parts.mr, undefined, 'MR は SF6 だけ');
  assert.equal(l.resolve({ title: '../../package' }).title, null);
});

test('SF6 は、いまのシーン「配信ハブ」と同じ場所に出る', () => {
  const { horizontal: h, vertical: v } = new Layouts().resolve({ title: 'street-fighter-6' });
  const now = (name, d) => LAYOUT.find((x) => x.name === name || x.have === name)[d];
  for (const [part, name] of [['input', '入力表示'], ['clock', '時計'], ['mr', 'MR'], ['viewers', '視聴者数(Twitch)'], ['chat', 'チャット(Twitch)']]) {
    assert.deepEqual(h.parts[part], now(name, 'h'), part);
  }
  for (const [part, name] of [['title', '題名(縦)'], ['input', '入力表示(縦)'], ['clock', '時計'], ['mr', 'MR'], ['viewers', '視聴者数(Twitch)'], ['chat', 'チャット(Twitch・縦)']]) {
    assert.deepEqual(v.parts[part], now(name, 'v'), `縦 ${part}`);
  }
  for (const [slot, name] of [['game', 'ゲーム画面'], ['avatar', 'VSeeFace'], ['heart', 'Hyperate']]) {
    assert.deepEqual([h[slot], v[slot]], [now(name, 'h'), now(name, 'v')], slot);
  }
  // 離席中も、いまの「配信ハブ 離席中」と同じ場所
  const away = (name, d) => AFK_LAYOUT.find((x) => x.name === name)[d];
  assert.deepEqual([h.afk.parts.chat, v.afk.parts.chat], [away('離席のチャット(Twitch)', 'h'), away('離席のチャット(Twitch・縦)', 'v')]);
  for (const [part, name] of [['clock', '時計'], ['mr', 'MR'], ['viewers', '視聴者数(Twitch)']]) assert.deepEqual([h.afk.parts[part], v.afk.parts[part]], [away(name, 'h'), away(name, 'v')], part);
});

test('入っている設定ファイルは、どれも形が正しく、部品が重ならない', () => {
  const l = new Layouts();
  const hit = (a, b) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];
  const all = [{}, ...l.ids('type').map((type) => ({ type })), ...l.ids('genre').map((genre) => ({ genre })), ...l.ids('title').map((title) => ({ title }))];
  assert.ok(all.length >= 27);
  for (const q of all) {
    const got = l.resolve(q);
    assert.equal(got.names.length, 1 + (got.genre ? 1 : 0) + (got.title ? 1 : 0));
    for (const [k, id] of Object.entries(q)) assert.equal(got[k], id);
    for (const display of Object.keys(DISPLAYS)) {
      const { parts, afk, game, avatar, heart } = got[display];
      for (const [scene, all] of [['ふだん', { ...parts, game, avatar, heart }], ['離席', { ...afk.parts, away: afk.away }]]) {
        // 没入型(ゲームが画面いっぱい)では、ゲームの上に部品を重ねる
        const full = scene === 'ふだん' && game && game[2] === DISPLAYS[display][0] && game[3] === DISPLAYS[display][1];
        const boxes = Object.entries(all).filter(([k, r]) => r && k !== 'alerts' && !(full && k === 'game'));
        boxes.forEach(([a, ra], i) => boxes.slice(i + 1).forEach(([b, rb]) => {
          assert.ok(!hit(ra, rb), `${JSON.stringify(q)} ${display} ${scene}: ${a} と ${b}`);
        }));
        assert.ok(all.chat && (all.clock || full), scene);
      }
      assert.equal(afk.parts.input, undefined, '離席中は入力を出さない');
      const shape = { retro: 4 / 3, mobile: 9 / 16 }[q.genre] || 16 / 9;
      if (q.genre === 'chatting') assert.equal(game, null);
      else assert.ok(Math.abs(game[2] / game[3] - shape) < 0.01, `${JSON.stringify(q)} ゲームの形`);
    }
  }
});

test('形の違うファイルは使わず、残りの段で動く', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-layout-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const d of ['type', 'title']) fs.mkdirSync(path.join(dir, d));
  fs.writeFileSync(path.join(dir, 'type', 'framed.json'), JSON.stringify({ name: '共通', horizontal: { game: [0, 0, 1920, 1080] } }));
  const l = new Layouts({ dir });
  const put = (v) => fs.writeFileSync(path.join(dir, 'title', 'x.json'), typeof v === 'string' ? v : JSON.stringify({ name: 'x', categories: ['X'], ...v }));
  put({ horizontal: { game: [0, 0, 100, 100] } });
  assert.deepEqual(l.resolve({ category: 'x' }).horizontal.game, [0, 0, 100, 100]);
  for (const bad of ['{', '[]', { url: 'https://example.com' }, { horizontal: { game: [0, 0, 1921, 1080] } }, { horizontal: { game: [0, 0, '100', 100] } }, { horizontal: { parts: { script: [0, 0, 100, 100] } } }, { horizontal: { parts: { status: null } } }, { genre: '../x' }, { horizontal: { look: { chat: 'url(x)' } } }, { horizontal: { look: { chat: { sec: 601 } } } }, { horizontal: { look: { chat: { css: 'x' } } } }, { horizontal: { look: { css: {} } } }, { horizontal: { look: { note: { text: 'あ'.repeat(61) } } } }, `{"name":"x","categories":["X"],"__proto__":{"a":1}}`]) {
    put(bad);
    const got = l.resolve({ category: 'x' });
    assert.deepEqual([got.title, got.horizontal.game], [null, [0, 0, 1920, 1080]], JSON.stringify(bad));
  }
  put({ horizontal: { parts: { chat: [0, 0, 300, 300] } } });
  assert.deepEqual(l.resolve({ category: 'x' }).horizontal.afk.parts.chat, [0, 0, 300, 300], '離席の並びをどの段も書いていなければ、ふだんと同じ場所');
  fs.writeFileSync(path.join(dir, 'type', 'framed.json'), JSON.stringify({ name: '枠つき', horizontal: { game: [0, 0, 1920, 1080], afk: { parts: { chat: [5, 5, 50, 50] } } } }));
  assert.deepEqual(l.resolve({ category: 'x' }).horizontal.afk.parts.chat, [5, 5, 50, 50], 'あとの段がふだんの場所だけを動かしても、離席はそのまま');
  fs.writeFileSync(path.join(dir, 'type', 'framed.json'), JSON.stringify({ name: '枠つき', horizontal: { game: [0, 0, 1920, 1080] } }));
  put({ horizontal: { afk: { away: [0, 0, 1921, 10] } } });
  assert.equal(l.resolve({ category: 'x' }).title, null);
  assert.throws(() => checkLayout({ name: 'a', horizontal: { game: [0, 0, 5, 5] } }, 'genre'), /はみ出しているか、小さすぎます/);
});

test('配信ハブが知っているゲームは、どれかのジャンルに入っている', () => {
  const l = new Layouts();
  const none = [...new Set(knownGames().map((g) => g.category))].filter((category) => !l.resolve({ category }).genre);
  assert.deepEqual(none, ['Fruit Factory'], '中身のわからないゲームは、共通のまま');
});

const temp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-layout-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const saveAs = (l, d, fn) => {
  const now = structuredClone(d.now);
  fn(now);
  return l.save({ kind: d.kind, id: d.id, category: d.category, up: d.up, ...now });
};

test('パネルで直した分は、ちがう所だけを別のファイルに書き、元のファイルは変えない', (t) => {
  const userDir = temp(t);
  const l = new Layouts({ userDir });
  const file = path.join(userDir, 'genre', 'rpg.json');
  const saved = saveAs(l, l.one({ kind: 'genre', id: 'rpg' }), (n) => {
    n.horizontal.parts.chat = [20, 100, 400, 500];
    n.horizontal.look.chat.sec = 0;
    delete n.horizontal.look.chat.clear;
    n.horizontal.parts.clock = [20, 20, 408, 100];
  });
  assert.equal(saved.edited, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).horizontal, { parts: { clock: [20, 20, 408, 100], chat: [20, 100, 400, 500] }, look: { chat: { clear: null, sec: 0 } } });
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).vertical, undefined);
  const saga = new Layouts({ userDir }).resolve({ category: 'Romancing SaGa 2: Revenge of the Seven' });
  assert.deepEqual([saga.horizontal.parts.chat, saga.horizontal.look], [[20, 100, 400, 500], { chat: { sec: 0 } }]);
  assert.deepEqual(saga.horizontal.afk, new Layouts().resolve({ genre: 'rpg' }).horizontal.afk, '離席はそのまま');
  assert.deepEqual(new Layouts().resolve({ genre: 'rpg' }).horizontal.parts.chat, [1500, 110, 400, 620], '入っているファイルは変わらない');

  // 離席だけを直す・部品をしまう
  saveAs(l, saved, (n) => {
    n.horizontal.afk.parts.chat = [1488, 214, 300, 300];
    delete n.horizontal.afk.parts.clock;
  });
  const afk = l.resolve({ genre: 'rpg' }).horizontal.afk;
  assert.deepEqual([afk.parts.chat, afk.parts.clock], [[1488, 214, 300, 300], undefined]);

  // はじめと同じに戻して保存すると、直した分のファイルは外れる(控えは残る)
  const one = l.one({ kind: 'genre', id: 'rpg' });
  assert.equal(l.save({ kind: 'genre', id: 'rpg', up: one.up, ...one.start }).edited, false);
  assert.deepEqual([fs.existsSync(file), fs.existsSync(`${file}.bak`)], [false, true]);
});

test('ファイルのないゲームも直せて、もとにするジャンルも選べる', (t) => {
  const userDir = temp(t);
  const l = new Layouts({ userDir });
  const before = l.one({ kind: 'title', category: 'Elden Ring' });
  assert.deepEqual([before.id, before.up, before.edited], [null, 'rpg', false], 'ジャンルはカテゴリーから探す');
  const horror = l.one({ kind: 'title', category: 'Elden Ring', up: 'horror' });
  assert.deepEqual(horror.now.horizontal.avatar, [1480, 640, 440, 440]);
  const saved = l.save({ kind: 'title', category: 'Elden Ring', up: 'horror', ...horror.now });
  assert.deepEqual([saved.id, saved.up, saved.edited], ['elden-ring', 'horror', true]);
  assert.deepEqual(l.resolve({ category: 'ELDEN RING' }).names, ['没入', 'ホラー', 'Elden Ring']);
  assert.equal(l.one({ kind: 'title', category: 'ELDEN RING' }).id, 'elden-ring');

  for (const category of ['ゲーム', 'CON', '../../x', 'a']) {
    const d = saveAs(l, l.one({ kind: 'title', category }), (n) => (n.horizontal.avatar = null));
    assert.match(d.id, /^g-[0-9a-f]{12}$|^x$/, category);
    assert.equal(l.resolve({ category }).horizontal.avatar, null);
  }
  assert.deepEqual(fs.readdirSync(userDir), ['title'], 'ほかの場所には書かない');
  assert.ok(l.list([]).games.some((g) => g.category === 'ゲーム' && g.edited));

  // SF6 は、入っているファイルの上に重なる。ジャンルを直すと、SF6 で決めていない所だけが変わる
  saveAs(l, l.one({ kind: 'genre', id: 'fighting' }), (n) => {
    n.horizontal.avatar = [1500, 700, 300, 300];
    n.horizontal.parts.chat = [1488, 214, 200, 200];
  });
  const sf6 = l.resolve({ category: 'Street Fighter 6' }).horizontal;
  assert.deepEqual([sf6.avatar, sf6.parts.chat], [[1500, 700, 300, 300], [1488, 304, 408, 336]]);
  // 型を直すと、その型のジャンルに効く
  saveAs(l, l.one({ kind: 'type', id: 'immersive' }), (n) => (n.horizontal.avatar = [0, 0, 100, 100]));
  assert.deepEqual([l.resolve({ genre: 'sandbox' }).horizontal.avatar, l.resolve({ genre: 'horror' }).horizontal.avatar], [[0, 0, 100, 100], [1480, 640, 440, 440]]);
  const moved = l.one({ kind: 'genre', id: 'puzzle', up: 'framed' });
  assert.equal(l.save({ kind: 'genre', id: 'puzzle', up: 'framed', ...moved.now }).up, 'framed');
  assert.equal(l.resolve({ genre: 'puzzle' }).type, 'framed');
});

test('おかしな並びや、知らない名前は保存しない', (t) => {
  const userDir = temp(t);
  const l = new Layouts({ userDir });
  const { now } = l.one({ kind: 'genre', id: 'rpg' });
  const bad = (over) => ({ kind: 'genre', id: 'rpg', ...structuredClone(now), ...over });
  for (const b of [{ id: '../../settings' }, { id: 'nothing' }, { kind: 'secrets' }, { up: '../x' }, { horizontal: null }, { horizontal: { ...now.horizontal, avatar: [0, 0, 5000, 10] } }, { vertical: { ...now.vertical, url: 'https://example.com' } }]) assert.throws(() => l.save(bad(b)), JSON.stringify(b).slice(0, 60));
  assert.throws(() => l.reset({ kind: 'genre', id: '../../settings' }));
  assert.throws(() => l.one({ kind: 'title' }));
  assert.deepEqual(fs.readdirSync(userDir), []);
  // お試し(ファイルに書かない)でも、同じように動く
  const demo = new Layouts();
  saveAs(demo, demo.one({ kind: 'genre', id: 'rpg' }), (n) => (n.horizontal.avatar = null));
  assert.equal(demo.resolve({ genre: 'rpg' }).horizontal.avatar, null);
  demo.reset({ kind: 'genre', id: 'rpg' });
  assert.ok(demo.resolve({ genre: 'rpg' }).horizontal.avatar);
});

test('顔の所に何も映さないとき: となりのチャットを広げる。離れていれば、消すだけ', () => {
  const l = new Layouts({ userDir: null });
  const sf6 = l.resolve({ category: 'Street Fighter 6' });
  const [x, y, w, h] = sf6.horizontal.parts.chat;
  const a = sf6.horizontal.avatar;
  const d = withoutFace(sf6).horizontal;
  assert.equal(d.avatar, null);
  assert.deepEqual(d.parts.chat, [x, y, w, a[1] + a[3] - y]);
  assert.ok(d.parts.chat[3] > h);
  assert.deepEqual(sf6.horizontal.parts.chat, [x, y, w, h], '元の並びは変えない');
  const talk = l.resolve({ genre: 'chatting' });
  assert.deepEqual(withoutFace(talk).horizontal.parts.chat, talk.horizontal.parts.chat);
});

test('録画だけの人: ゲームを画面いっぱいに。配信する人と、「配信と同じ並び」を選んだ人は、いつもの並び', () => {
  const l = new Layouts({ userDir: null });
  const sf6 = l.resolve({ category: 'Street Fighter 6' });
  const of = (use, recordView, face, view = sf6) => studioView(view, { guide: { use }, studio: { recordView, face } }).horizontal;
  const d = of('record', 'game', 'camera');
  assert.deepEqual([d.game, d.parts, d.frames, d.heart], [[0, 0, 1920, 1080], {}, [], null]);
  assert.deepEqual(d.avatar, [1600, 760, 320, 320], '顔を映すなら、右下に小さく');
  assert.deepEqual([d.afk.away, d.afk.parts], [[0, 0, 1920, 1080], {}]);
  assert.equal(of('record', 'game', 'none').avatar, null);
  assert.deepEqual(of('stream', 'game', 'camera'), sf6.horizontal);
  assert.deepEqual(of('record', 'parts', 'camera'), sf6.horizontal);
  const talk = l.resolve({ genre: 'chatting' });
  assert.deepEqual(of('record', 'game', 'camera', talk), talk.horizontal, 'ゲームのない並びは、そのまま');
});
