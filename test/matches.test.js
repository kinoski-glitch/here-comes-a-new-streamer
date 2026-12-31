// 試合の記録と、1日のまとめ
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MatchLog, dayOf, summarize, postText } from '../src/game/matches.js';
import { xWeightedLength } from '../src/util/text.js';

const at = (h, m = 0, d = 27) => new Date(2026, 11, d, h, m);
const game = (outcome, mrBefore, mr, me = 'リリー', opp = 'ケン', time = at(20)) => ({ outcome, mrBefore, mr, me, opp, from: 'result', time });

test('1日の区切りは朝5時', () => {
  assert.equal(dayOf(at(23)), '2026-12-27');
  assert.equal(dayOf(at(4, 59, 28)), '2026-12-27');
  assert.equal(dayOf(at(5, 0, 28)), '2026-12-28');
  assert.equal(dayOf(new Date(2027, 0, 1, 1)), '2026-12-31');
});

test('記録: ファイルに残り、直す・消す・1つ戻すができる。知らない項目や変な値は受け付けない', () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-match-')), 'matches');
  const told = [];
  const log = new MatchLog({ dir, now: () => at(21).getTime(), bus: { publish: (t, d) => told.push([t, d.day]) } });
  assert.deepEqual(log.review().matches, []);
  const a = log.add(game('win', 1478, 1487));
  log.add(game('lose', 1487, 1479));
  assert.deepEqual(told[0], ['matches', '2026-12-27']);
  const again = new MatchLog({ dir, now: () => at(21).getTime() });
  assert.equal(again.review().matches.length, 2);
  assert.deepEqual(again.days(), ['2026-12-27']);
  again.edit('2026-12-27', a.id, { opp: '', outcome: 'lose', id: 'x', time: 'x' });
  const m = again.load('2026-12-27')[0];
  assert.deepEqual([m.opp, m.outcome, m.id, m.time], [null, 'lose', a.id, a.time]);
  for (const bad of [{ outcome: 'draw' }, { mr: '1500' }, { mr: 10000 }, { me: 5 }]) assert.throws(() => again.edit('2026-12-27', a.id, bad));
  assert.throws(() => again.edit('2026-12-27', 'nai', {}), /記録にありません/);
  for (const day of ['../settings', '2026-12-27/..', '']) assert.throws(() => again.load(day), /日付/);
  again.undo('lose');
  again.undo('win');
  assert.deepEqual(again.load('2026-12-27').map((x) => x.id), [a.id]);
  again.remove('2026-12-27', a.id);
  assert.throws(() => again.remove('2026-12-27', a.id));
});

test('記録: 壊れたファイルを、空の記録で上書きしない', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-match-'));
  fs.writeFileSync(path.join(dir, '2026-12-27.json'), '[{"id":');
  const log = new MatchLog({ dir, now: () => at(21).getTime() });
  assert.throws(() => log.add(game('win', 1, 2)), /読めません/);
  assert.equal(fs.readFileSync(path.join(dir, '2026-12-27.json'), 'utf8'), '[{"id":');
});

test('まとめ: MR はキャラごとに分け、相手キャラ別は試合の多い順で「不明」は最後', () => {
  const list = [
    game('win', 1478, 1487), game('lose', 1487, 1479, 'リリー', null), game('lose', 1479, 1471, 'リリー', null), game('win', null, 1600, 'ケン', 'JP'),
    { ...game('win', null, null, 'リリー', 'JP') }, // 手で足した試合は MR がない
  ].map((m, i) => ({ ...m, time: at(20, i).toISOString() }));
  const s = summarize(list.toReversed());
  assert.deepEqual([s.wins, s.losses, s.winRate], [3, 2, 60]);
  const [lily, ken] = s.characters;
  assert.deepEqual([lily.start, lily.end, lily.delta, lily.peak], [1478, 1471, -7, 1487]);
  assert.deepEqual(lily.points.map((p) => p.outcome), [null, 'win', 'lose', 'lose']);
  assert.deepEqual([ken.start, ken.end, ken.delta], [1600, 1600, null]);
  assert.deepEqual(s.opponents.map((o) => [o.name, o.total]), [['JP', 2], ['ケン', 1], [null, 2]]);
  const post = postText('2026-12-27', s, '#スト6');
  assert.equal(post, '12/27 のスト6ランクマッチ\n3勝2敗(勝率60%)\nリリー MR 1478 → 1471(-7)\nケン MR 1600\n#スト6');
  assert.equal(postText('2026-12-27', summarize([]), '#スト6'), '');
  const many = summarize(Array.from({ length: 30 }, (_, i) => ({ ...game('win', 1500, 1508, `キャラ${i}`), time: at(20, i).toISOString() })));
  const long = postText('2026-12-27', many, '#スト6 #SF6');
  assert.ok(xWeightedLength(long) <= 280 && long.endsWith('#スト6 #SF6'));
});
