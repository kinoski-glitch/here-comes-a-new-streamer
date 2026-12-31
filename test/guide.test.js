// はじめの案内: 初めての人だけに出す。PC を調べるだけで、何も変えない
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Config } from '../src/config.js';
import { Guide, checkFfmpeg, videoFolders } from '../src/guide.js';
import { Analyzer } from '../src/analysis/analyze.js';
import { Sessions } from '../src/stream/sessions.js';
import { Bus } from '../src/bus.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-guide-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('案内は初めての人だけ。前から使っている設定では、終わったものとして出さない', () => {
  const fresh = path.join(tmp, 'fresh');
  assert.equal(new Config(fresh).load().settings.guide.done, false);
  assert.equal(new Config(fresh).load().settings.guide.done, false, '終える前に閉じたら、また出す');
  const old = path.join(tmp, 'old');
  fs.mkdirSync(old);
  fs.writeFileSync(path.join(old, 'settings.json'), JSON.stringify({ launch: { avatar: 'vseeface', vseefacePath: 'C:\\x\\VSeeFace.exe' }, stream: { title: '前の題名' } }));
  const { settings } = new Config(old).load();
  assert.deepEqual([settings.guide.done, settings.guide.use, settings.guide.sf6], [true, 'stream', true]);
  assert.deepEqual([settings.launch.avatar, settings.launch.vseefacePath, settings.stream.title], ['vseeface', 'C:\\x\\VSeeFace.exe', '前の題名'], 'はじめの値を変えても、前の設定はそのまま');
});

test('ffmpeg: ない・古い・使える・版の番号が読めない', async () => {
  const of = (a, b = 'ffprobe version 9.0') => checkFfmpeg({ ffmpegPath: 'a', ffprobePath: 'b' }, async (f) => (f === 'a' ? a : b));
  assert.match((await of(null)).text, /見つかりません/);
  assert.equal((await of('ffmpeg version 9.0-full', null)).ok, false, 'ffprobe もないと使えない');
  assert.match((await of('ffmpeg version 6.1.1-full_build')).text, /古いです\(今 6/);
  assert.equal((await of('ffmpeg version 9.0-full_build')).ok, true);
  assert.equal((await of('ffmpeg version n10.1')).ok, true);
  assert.equal((await of('ffmpeg version N-120000-gabc')).ok, true);
});

test('録画のフォルダ: 動画のあるものだけを、新しい順に', async () => {
  const home = path.join(tmp, 'home');
  const put = (dir, name, time) => {
    fs.mkdirSync(path.join(home, 'Videos', dir), { recursive: true });
    fs.writeFileSync(path.join(home, 'Videos', dir, name), '');
    fs.utimesSync(path.join(home, 'Videos', dir, name), time, time);
  };
  put('古い', 'a.mp4', 1000);
  put('新しい', 'b.MKV', 2000);
  put('新しい', 'c.mp4', 3000);
  put('写真', 'd.png', 4000);
  assert.deepEqual(videoFolders({ home }).map((f) => [path.basename(f.dir), f.count]), [['新しい', 2], ['古い', 1]]);
  assert.deepEqual(videoFolders({ home: path.join(tmp, 'なし') }), []);
  const config = new Config(path.join(tmp, 'view')).load();
  const v = await new Guide({ config, tools: { checkFfmpeg: async () => ({ ok: true, text: '' }), videoFolders: () => [], findBrowser: () => 'edge', findObs: () => null } }).view();
  assert.deepEqual([v.software.studio, v.software.obs, v.folders], [true, false, []]);
});

test('案内で選んだフォルダの録画も、分析の一覧に出る。それ以外のファイルは読ませない', async () => {
  const [a, b] = ['one', 'two'].map((n) => path.join(tmp, n));
  for (const d of [a, b]) {
    fs.mkdirSync(d);
    fs.writeFileSync(path.join(d, `${path.basename(d)}.mp4`), '');
  }
  const dataDir = path.join(tmp, 'ana');
  const config = new Config(dataDir).load();
  const analyzer = new Analyzer({ config, bus: new Bus(), sessions: new Sessions(dataDir), dataDir, recordDirs: async () => [a, path.join(tmp, 'ない場所'), b] });
  assert.deepEqual((await analyzer.listRecordings()).map((r) => r.name).sort(), ['one.mp4', 'two.mp4']);
  await assert.rejects(analyzer.resolveFile(path.join(tmp, 'x.mp4')), /一覧にありません/);
});
