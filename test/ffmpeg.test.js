// ffmpeg を探す・入れる。本物の winget は動かさない
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { FfmpegInstaller, findWingetFfmpeg, useFfmpeg } from '../src/ffmpeg.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-ffmpeg-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const put = (...parts) => {
  const dir = path.join(tmp, ...parts);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'ffmpeg.exe'), '');
  return dir;
};

test('ffmpeg: PATH にあればそのまま。なければ winget が入れた場所の、新しいほうを足す', () => {
  const env = { LOCALAPPDATA: tmp, PATH: path.join(tmp, 'none') };
  assert.equal(useFfmpeg({ env }), false);
  const packages = ['Microsoft', 'WinGet', 'Packages', 'Gyan.FFmpeg_Microsoft.Winget.Source_x'];
  put(...packages, 'ffmpeg-9.1-full_build', 'bin');
  const newest = put(...packages, 'ffmpeg-10.0-full_build', 'bin');
  assert.equal(findWingetFfmpeg(env), newest);
  assert.equal(useFfmpeg({ env }), true);
  assert.equal(env.PATH.split(path.delimiter)[0], newest);
  const own = { LOCALAPPDATA: tmp, PATH: put('own') };
  assert.equal(useFfmpeg({ env: own }), true);
  assert.equal(own.PATH, path.join(tmp, 'own'));
  useFfmpeg({ env: own, newer: true });
  assert.equal(own.PATH.split(path.delimiter)[0], newest, '入れ直したときは、新しいほうを先に使う');
});

test('ffmpeg を入れる: 二重に動かさない。見つかれば成功、見つからなければ理由を残す', () => {
  const runs = [];
  let found = false;
  const make = () => new FfmpegInstaller({ use: () => found, run: (file, args) => (runs.push([file, ...args]), (runs.child = new EventEmitter())) });
  const a = make();
  a.start();
  a.start();
  assert.equal(runs.length, 1);
  assert.deepEqual(runs[0].slice(0, 5), ['winget.exe', 'install', '--id', 'Gyan.FFmpeg', '-e']);
  assert.equal(a.busy, true);
  runs.child.emit('exit', 5);
  assert.deepEqual([a.busy, /番号 5/.test(a.error)], [false, true]);
  a.start();
  assert.equal(a.error, null, 'もう一度押したら、前の理由は消す');
  found = true;
  runs.child.emit('exit', 1);
  assert.deepEqual([a.busy, a.error], [false, null], 'もう入っているときも、使えれば成功');
  const b = make();
  found = false;
  b.start();
  runs.child.emit('error', new Error('ENOENT'));
  runs.child.emit('exit', null);
  assert.match(b.error, /アプリ インストーラー/);
});
