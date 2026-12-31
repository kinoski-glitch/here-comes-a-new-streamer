// ドライブインパクトの見つけ方: 塗りの色とゲージの減りが、両方そろったときだけ
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PaintFinder, VIEW, VIEW_BYTES, canSee, spent } from '../src/game/scenes/paint.js';

const RED = [232, 40, 8]; // ケンの塗り
const BLUE = [8, 40, 232];
// 灰色の背景に、上から rows 行だけ color を塗った絵
const paint = (color, rows) => {
  const f = Buffer.alloc(VIEW_BYTES, 128);
  for (let p = 0; p < rows * VIEW.w * 3; p += 3) f.set(color, p);
  return f;
};
// 1秒に10回。at から塗りが広がり、gauge から1本減る
const find = ({ color = RED, at = 20, gauge = 20, rows = 40, before = 0, fighter = 'ケン' }) => {
  const finder = new PaintFinder(fighter);
  for (let i = 0; i < 50; i++) finder.push(paint(color, i >= at && i < at + 10 ? rows : before), i / 10, i < gauge ? 5 : 4);
  return finder;
};

test('ゲージ: ちょうど1本の減りだけ。1本ないときは残り全部。演出やバーンアウトの光にだまされない', () => {
  const at = (levels) => levels.map((_, i) => spent(levels, i)).map((size, i) => [i, size]).filter(([, size]) => size);
  const line = (...parts) => parts.flatMap(([v, n]) => new Array(n).fill(v));
  assert.deepEqual(at(line([5, 10], [4, 10])), [[10, 1]]);
  assert.deepEqual(at(line([5, 10], [3, 10])), [], '2本は OD 技など');
  assert.deepEqual(at(line([5, 10], [4.7, 10])), [], 'ガードのけずり');
  assert.deepEqual(at(line([0.6, 10], [0, 10])), [[10, 0.6]]);
  assert.deepEqual(at(line([5, 10], [4, 1], [5, 10])), [], 'すぐもどるのは、見えなかっただけ');
  assert.deepEqual(at(line([5, 10], [null, 5], [4, 10])), []);
});

test('塗りとゲージ: 両方そろった所だけを、相手のインパクトとする', () => {
  assert.deepEqual(find({}).done(), [2]);
  assert.deepEqual(find({ color: BLUE }).done(), [], 'ほかのキャラの色');
  assert.deepEqual(find({ rows: 3 }).done(), [], '塗りが小さい');
  assert.deepEqual(find({ gauge: 40 }).done(), [], '塗りのころにゲージが減っていない');
  assert.deepEqual(find({ before: 40 }).done(), [], 'はじめから背景にある色');
});

test('自分の塗り: ゲージを見ずに、広がり始めた時刻を返す', () => {
  const seen = find({ gauge: 99 }).painted();
  assert.ok(seen.length && seen.every((t) => Math.abs(t - 2) <= 0.6), JSON.stringify(seen));
  assert.deepEqual(find({ color: BLUE }).painted(), []);
});

test('色を知らないキャラは「読めない」', () => {
  assert.deepEqual([canSee('ケン'), canSee('リリー'), canSee('ダルシム'), canSee(null), canSee('toString')], [true, true, false, false, false]);
});
