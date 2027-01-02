// ホーム: 前からある記録を数えるだけ
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { homeView } from '../src/home.js';

const nothing = { sessions: { list: [] }, matches: { days: () => [], load: () => [] }, videos: { data: { recordings: [], uploads: [], edits: [] } }, scenes: { all: () => [] } };

test('ホームの数: まだ何もない人は、全部 0', () => {
  assert.deepEqual(homeView(nothing), { streams: 0, minutes: 0, recordings: 0, matches: 0, matchDays: 0, reviews: 0, videos: 0, posted: 0, newest: null, last: null });
});

test('ホームの数: 配信中のものは長さに入れない。同じ録画は1本に数え、壊れた日は飛ばす', () => {
  const list = [
    { startedAt: '2026-01-01T10:00:00Z', endedAt: '2026-01-01T11:30:00Z', recordings: ['a.mkv'], game: { name: 'スト6' }, wins: 3, losses: 2, casualWins: 4, otherWins: 1, otherLosses: 0 },
    { startedAt: '2026-01-02T10:00:00Z', endedAt: null, recordings: [] },
  ];
  const days = { '2026-01-01': [1, 2, 3], '2026-01-02': null };
  const v = homeView({
    sessions: { list },
    matches: { days: () => Object.keys(days), load: (d) => days[d] || (() => { throw new Error('壊れています'); })() },
    videos: { data: { recordings: ['a.mkv', 'b.mkv'], uploads: [{ videoId: 'x' }, { state: 'stopped' }], edits: [{}] } },
    scenes: { all: () => [{}, {}] },
  });
  assert.deepEqual([v.streams, v.minutes, v.recordings, v.matches, v.matchDays, v.reviews, v.videos], [2, 90, 2, 3, 2, 2, 2]);
  assert.deepEqual(v.last, { startedAt: '2026-01-01T10:00:00Z', minutes: 90, game: 'スト6', wins: 3, losses: 2, casualWins: 4, casualLosses: null, hubWins: null, hubLosses: null, roomWins: null, roomLosses: null, otherWins: 1, otherLosses: 0 });
});

test('ホーム: いちばん新しい録画と、それを投稿したか。待ち時間を切った動画を投稿したときも、投稿したと数える', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-home-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const [old, made] = ['a.mp4', 'b.mp4'].map((n) => path.join(dir, n));
  for (const f of [old, made]) fs.writeFileSync(f, 'x');
  const recordings = [old, made, path.join(dir, 'gone.mp4')];
  const see = (more) => homeView({ ...nothing, videos: { data: { recordings, ...more } } });
  const v = see({ posted: [old] });
  assert.deepEqual([v.newest.file, v.newest.posted, v.posted], [made, false, 1], '消した録画は飛ばす');
  assert.ok(Math.abs(Date.now() - Date.parse(v.newest.at)) < 60000);
  assert.equal(see({ posted: [made] }).newest.posted, true);
  assert.equal(see({ uploads: [{ file: made, state: 'sending' }] }).newest.posted, true);
  assert.equal(see({ edits: [{ source: 'b.mp4', file: 'c.mp4' }], posted: ['c.mp4'] }).newest.posted, true);
});
