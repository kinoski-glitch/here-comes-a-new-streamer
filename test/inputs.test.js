// 録画に映った入力表示の読み取りと、当たった攻撃の分け方
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { FIRST_DRAWING, commandsBetween, lamps, readFrame, readInputs, readMatchInputs, toCommands } from '../src/game/scenes/inputs.js';
import { attacks } from '../src/game/scenes/find.js';
import { PLACES } from '../src/game/scenes/health.js';
import { LAYOUTS, SCHEMES, drawing, readPad, toneOf } from '../public/shared/controller.js';
import { ControllerLog } from '../src/game/controller-log.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-inp-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// 'dir:keys' を 0.05 秒ごとに並べる。例: '2 3 6:HP'
const play = (text, step = 0.05) => text.split(' ').map((s, i) => {
  const [dir, keys = ''] = s.split(':');
  return { t: 10 + i * step, dir: Number(dir), keys: keys ? keys.split('+') : [] };
});
const words = (text, step) => toCommands(play(text, step)).map((c) => c.text);

test('コマンド: 向きとボタンの並びを、読める言葉にする', () => {
  for (const [input, want] of [
    ['5 2 3 6 6:HP', ['↓↘→+強P']], ['5 2 1 4:MK', ['↓↙←+中K']], ['5 2:LK', ['しゃがみ弱K']], ['5 6:HP', ['→+強P']], ['5 5:MP', ['中P']],
    ['5 5:DI', ['ドライブインパクトの入力']], ['5 6:DI', ['→+ドライブインパクトの入力(ガード中や起き上がりなら、切り返しの「ドライブリバーサル」)']], ['5 5:HP+HK', ['ドライブインパクトの入力']], ['5 5:DP', ['パリィ(またはドライブラッシュ)の入力']], ['5 4:LP 4:LP+LK', ['弱P+弱Kの入力(投げ・投げ抜けなど)']],
    ['5 9 5', ['↗(ジャンプの入力)']], ['4 1 2 3 6 9 8:MP', ['レバー1回転+中P']],
    ['5 5:LP 5 5:LP', ['弱P', '弱P']],
    ['5 5:L+M', ['弱+中']], ['5 5:TH', ['通常投げの入力']], ['5 5:TAUNT', ['アピール']],
  ]) assert.deepEqual(words(input), want, input);
  assert.deepEqual(words('5 8 5 2 2:HK', 0.15), ['↑(ジャンプの入力)', 'しゃがみ強K(空中にいれば、ジャンプ強K)'], '空中で ↓ を入れているのか、ジャンプが出ていないのかは、決められない');
  assert.deepEqual(words('5 8 5 5:HK', 0.15), ['↑(ジャンプの入力)', 'ジャンプのあと強K']);
  assert.deepEqual(words('5 8 5 5 2:HK', 0.3), ['↑(ジャンプの入力)', 'しゃがみ強K'], '着地したあと');
  assert.deepEqual(words('5 2 3 6 5 5:HP', 0.3), ['強P'], '前に入れた向きが古ければ、コマンドとは数えない');
  assert.deepEqual(words('5 9 2 1 4:LK'), ['↗(ジャンプの入力)', '↓↙←+弱K'], 'ジャンプのあとの突進技は、1回転ではない');
});

test('コマンド: 時間の中のものだけを取り出し、連打は1つにまとめる', () => {
  const c = toCommands(play('5 5:LP 5 5:LP 5 5:LP 5 5:HK', 0.1));
  assert.deepEqual(commandsBetween(c, 0, 99).map((x) => [x.text, x.count]), [['弱P', 3], ['強K', 1]]);
  assert.deepEqual(commandsBetween(c, 10.25, 10.6).map((x) => [x.text, x.count]), [['弱P', 2]]);
});

const pad = (...on) => ({ mapping: 'standard', axes: [0, 0], buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: on.includes(i) })) });
const pressing = (cfg, ...on) => {
  const { dir, on: lit, history } = readPad(pad(...on), cfg);
  return [dir, [...lit].sort().join(), history.map((k) => k.label).join()];
};

test('入力表示の並び: 初期の設定で、LB(右上)がドライブインパクト、LT(右下)がパリィ', () => {
  const part = (id) => drawing({}).parts.find((p) => p.id === id);
  assert.deepEqual([part('LB').keys, part('LT').keys, part('LB').y < part('LT').y, part('L3')], [['DI'], ['DP'], true, undefined]);
  assert.deepEqual(pressing({}, 4, 13, 15), [3, 'LB,down,right', 'HP,HK'], '履歴では、同時押しを分ける');
});

test('入力表示の並び: モダンの初期の設定は、スト6 と同じ', () => {
  const art = drawing({ layout: 'pad', scheme: 'modern' });
  assert.deepEqual(Object.fromEntries(art.parts.filter((p) => p.keys).map((p) => [p.id, p.label])), { X: '弱', A: '中', B: '強', Y: 'SP', LB: 'DI', RB: 'DP', LT: '投', RT: 'AT' });
  assert.deepEqual(art.parts.find((p) => p.id === 'LT').keys, ['TH'], '通常投げは、弱+中とは別の項目');
  const modern = { layout: 'pad', scheme: 'modern', buttons: { 'pad.modern': { L3: 'LM', R3: 'HSP' } } };
  assert.deepEqual(drawing(modern).parts.filter((p) => ['L3', 'R3'].includes(p.id)).map((p) => [p.label, p.keys.join('+')]), [['弱+中', 'L+M'], ['強SP', 'H+SP']]);
  assert.deepEqual(readPad({ ...pad(), axes: [-1, 0.6, 0, 0] }, { layout: 'pad' }).tilt, { L3: [-1, 0.6], R3: [0, 0] });
  assert.equal(readPad(null, { layout: 'pad' }).dir, 5, 'つながっていない');
});

test('ボタンの色: 置いた場所ではなく、技の種類で決める', () => {
  const tones = (cfg) => Object.fromEntries(drawing(cfg).parts.filter((p) => p.keys).map((p) => [p.label, toneOf(cfg.scheme, p.keys)]));
  assert.deepEqual(tones({ layout: 'pad', scheme: 'modern' }), { 弱: 'light', 中: 'medium', 強: 'heavy', SP: 'special', AT: 'assist', DI: 'other', DP: 'other', 投: 'other' });
  assert.deepEqual(tones({ layout: 'pad', scheme: 'classic', buttons: { 'pad.classic': { L3: 'TH', R3: 'PPP' } } }), { LP: 'light', MP: 'medium', HP: 'heavy', LK: 'light', MK: 'medium', HK: 'heavy', DI: 'other', DP: 'other', 弱PK: 'other', PPP: 'other' });
  assert.equal(toneOf('classic', []), 'other');
});

test('入力の履歴: クラシックの同時押しのボタンは元のボタンに分け、モダンは押したとおりに出す。色は絵と同じ', () => {
  const shown = (cfg, ...on) => readPad(pad(...on), cfg).history.map((k) => `${k.label}:${k.tone}`).join(' ');
  assert.equal(shown({}, 6), 'MP:medium MK:medium', 'パリィ');
  assert.equal(shown({}, 5, 4), 'HP:heavy HK:heavy', '強P を押しながらの DI は、2つのまま');
  assert.equal(shown({}, 2, 7), 'LP:light HK:heavy');
  assert.equal(shown({ buttons: { 'leverless.classic': { L3: 'PPP', R3: 'TH' } } }, 10, 11), 'LP:light MP:medium HP:heavy LK:light');
  const modern = { layout: 'pad', scheme: 'modern', buttons: { 'pad.modern': { L3: 'HSP', R3: 'LM' } } };
  assert.equal(shown(modern, 4, 5, 6), 'DP:other DI:other 投:other', 'モダンの専用ボタンは、分けない');
  assert.equal(shown(modern, 10), '強SP:other');
  assert.equal(shown(modern, 11), '弱+中:other', '投げとは別のボタン');
  assert.equal(shown(modern, 2, 0), '弱:light 中:medium', '別々に押したとき');
});

test('ボタンの設定: 形と操作タイプの組ごとに、位置の技を変えられる。おかしな値は使わない', () => {
  const buttons = { 'pad.classic': { X: 'KKK', LB: '', L3: 'TH', R3: 'UP', A: 'なにか' }, 'arcade.modern': { X: 'SP' } };
  const cfg = { layout: 'pad', scheme: 'classic', buttons };
  const keys = (c) => Object.fromEntries(drawing(c).parts.filter((p) => p.keys).map((p) => [p.id, p.keys.join('+')]));
  assert.deepEqual(keys(cfg), { X: 'LK+MK+HK', Y: 'MP', B: 'MK', A: '', LT: 'DP', LB: '', RB: 'HP', RT: 'HK', L3: 'LP+LK', R3: 'UP' });
  assert.equal(keys({ layout: 'arcade', scheme: 'modern', buttons }).X, 'SP');
  assert.equal(keys({ layout: 'leverless', scheme: 'classic', buttons }).X, 'LP', 'ほかの形には移さない');
  assert.deepEqual(pressing(cfg, 11, 15), [9, 'R3,right,up', ''], '↑ のボタンはジャンプ');
  assert.deepEqual(drawing({ layout: '__proto__', scheme: 'constructor', buttons: 5, wiring: 'x' }), FIRST_DRAWING);
});

test('押して合わせる: 位置と方向の番号を変えられる。方向に使った番号は、十字キーとは数えない', () => {
  const wiring = { leverless: { X: 0, A: 2, up: 9, LB: 12, RB: -1, left: 'x' } };
  assert.deepEqual(pressing({ wiring }, 0), [5, 'X', 'LP']);
  assert.deepEqual(pressing({ wiring }, 9, 2), [8, 'A,up', 'LK']);
  assert.deepEqual(pressing({ wiring }, 12), [5, 'LB', 'HP,HK']);
  assert.deepEqual(pressing({ wiring }, 5, 14), [4, 'left', '']);
});

test('絵の読み取り: どの形・操作タイプでも、光ったとおりに読む', () => {
  const [W, H] = [464, 176]; // 絵の左上は (1, 2)
  const paint = (art, dir, lit) => {
    const f = Buffer.alloc(W * H, 20);
    const disc = (x, y, w, h) => {
      for (let dy = -h / 2; dy < h / 2; dy++) for (let dx = -w / 2; dx < w / 2; dx++) if ((dx / w) ** 2 + (dy / h) ** 2 < 0.25) f[Math.round(y + 2 + dy) * W + Math.round(x + 1 + dx)] = 220;
    };
    const [dx, dy] = [((dir - 1) % 3) - 1, 1 - Math.floor((dir - 1) / 3)];
    for (const p of art.parts) if (p.dir ? { left: dx < 0, right: dx > 0, up: dy < 0, down: dy > 0 }[p.dir] : lit.includes(p.id)) disc(p.x + p.w / 2, p.y + p.h / 2, p.w, p.h);
    if (art.stick) disc(art.stick.x + 60 + dx * art.stick.move, art.stick.y + 60 + dy * art.stick.move, art.stick.ball, art.stick.ball);
    return f;
  };
  for (const layout of Object.keys(LAYOUTS)) {
    for (const scheme of Object.keys(SCHEMES)) {
      const art = drawing({ layout, scheme, buttons: { [`${layout}.${scheme}`]: { L3: 'TH' } } });
      const look = lamps(art);
      for (let dir = 1; dir <= 9; dir++) {
        for (const lit of [[], ...art.parts.filter((p) => p.keys).map((p) => [p.id]), ['X', 'RT']]) {
          const want = [...new Set(lit.flatMap((id) => art.parts.find((p) => p.id === id).keys))].sort();
          const got = readFrame(paint(art, dir, lit), look);
          assert.deepEqual([got?.dir, got?.keys.sort()], [dir, want], `${layout} ${scheme} ${dir} ${lit}`);
        }
      }
      assert.equal(readFrame(Buffer.alloc(W * H, 110), look), null, '入力表示がない');
    }
  }
});

test('並びの記録: 変えたときだけ残し、録画した時刻の並びを返す', () => {
  const file = path.join(tmp, 'controller-log.json');
  const log = new ControllerLog(file);
  log.note({ layout: 'leverless' }, 1000);
  log.note({ layout: 'leverless', deadzone: 0.2 }, 2000); // 絵は同じ
  log.note({ layout: 'arcade' }, 3000);
  const again = new ControllerLog(file);
  assert.deepEqual([500, 1500, 2999, 3000].map((t) => again.at(t)?.layout), [undefined, 'leverless', 'leverless', 'arcade']);
  assert.equal(again.list.length, 2);
  fs.writeFileSync(file, '{こわれた');
  assert.equal(new ControllerLog(file).at(9999), undefined);
});

test('攻撃の分け方: 1.3秒より間があけば別の攻撃。残り時間が止まっていれば分けない', () => {
  const shape = (n) => Uint32Array.from({ length: 26 }, (_, y) => (y % 3 === n % 3 ? 0xffff << (n % 5) : 0));
  const make = (clock) => {
    const t = Array.from({ length: 50 }, (_, i) => i / 10);
    const hp = t.map((x) => (x < 1 ? 1 : x < 3 ? 0.8 : 0.5));
    return { me: 0, t, hp: [hp, hp], clock };
  };
  const parts = (clock) => attacks(make(clock)).map((a) => a.parts.map((p) => [p.from, p.before, p.after]));
  const apart = [[[1, 1, 0.8], [3, 0.8, 0.5]]];
  assert.deepEqual(parts(undefined), apart);
  assert.deepEqual(parts(Array.from({ length: 50 }, (_, i) => shape(Math.floor(i / 10)))), apart, '数字が進んでいる');
  assert.deepEqual(parts(Array.from({ length: 50 }, () => shape(1))), [[[1, 1, 0.5]]], '数字が止まっている');
  assert.deepEqual(parts(Array.from({ length: 50 }, () => new Uint32Array(26))), apart, '数字が見えない');
});

let hasFfmpeg = true;
try {
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
} catch {
  hasFfmpeg = false;
}
test('録画から読む: 光ったボタンを1コマずつ。表示がない録画では null', { skip: !hasFfmpeg && 'ffmpeg がないので飛ばす' }, async () => {
  const box = (x, y, on) => `drawbox=x=${x - 22}:y=${y - 22}:w=44:h=44:c=white:t=fill:enable='${on}'`;
  const video = (name, back, boxes) => {
    const file = path.join(tmp, name);
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${back}:s=1920x1080:r=60:d=2`, '-vf', boxes.join(',') || 'null', '-c:v', 'libx264', '-preset', 'ultrafast', file]);
    return file;
  };
  const info = { width: 1920, height: 1080 };
  // 0.5秒: ↓、1.0秒: ↓+中K、1.5秒: 右上(DI)
  const file = video('a.mkv', 'black', [box(125, 926, 'between(t,0.5,1.2)'), box(288, 986, 'between(t,1,1.2)'), box(402, 931, 'gte(t,1.5)')]);
  const read = await readInputs('ffmpeg', { file, info, from: 0, length: 2 });
  assert.deepEqual(read.map((c) => [Math.round(c.t * 10) / 10, c.dir, c.keys.join()]), [[0, 5, ''], [0.5, 2, ''], [1, 2, 'MK'], [1.2, 5, ''], [1.5, 5, 'DI']]);
  const [round] = await readMatchInputs('ffmpeg', { file, info, place: PLACES.find((p) => p.id === 'hub'), rounds: [{ from: 0, to: 2 }] });
  assert.deepEqual([round.commands.map((c) => c.text), round.changes.length, round.humps], [['しゃがみ中K', 'ドライブインパクトの入力'], 5, []]);
  assert.equal(await readInputs('ffmpeg', { file: video('b.mkv', 'gray', []), info, from: 0, length: 2 }), null);
});

test('ボタンの設定: 同じ操作タイプの中で、項目の key と、絵に出る字は重ならない', () => {
  for (const { actions, defaults } of Object.values(SCHEMES)) {
    for (const k of ['key', 'label', 'name']) assert.equal(new Set(actions.map((a) => a[k])).size, actions.length, k);
    for (const key of Object.values(defaults)) assert.ok(actions.some((a) => a.key === key), key);
  }
});
