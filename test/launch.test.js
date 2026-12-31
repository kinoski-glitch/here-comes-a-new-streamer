// まとめて起動: 順番・待ち方・起動ずみの見分け・止まり方を、偽物のソフトで確かめる(本物は起動しない)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Config } from '../src/config.js';
import { Bus } from '../src/bus.js';
import { Launcher } from '../src/launch/launcher.js';
import { findVoicevoxEngine, findObs, checkExePath } from '../src/launch/windows.js';

process.env.HUB_QUIET = '1';

// にせの Windows。起動したソフトは、readyMs たってから用意ができる
function setup({ settings = {}, running = [], remote = true, readyMs = 20, exitEarly = false, inStreamlabs = false, exists = () => true, timing = {} } = {}) {
  const config = new Config(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-launch-'))).load();
  config.update({ broadcast: { software: 'streamlabs' }, tts: { engine: 'voicevox' }, launch: { avatar: 'vseeface', vseefacePath: 'C:\\Tools\\VSeeFace\\VSeeFace.exe', ...settings } });
  const bus = new Bus();
  const started = [];
  const ready = new Map(running.map((n) => [n, 0]));
  const isReady = (n) => ready.has(n) && Date.now() >= ready.get(n);
  const deps = {
    platform: 'win32',
    exists,
    findObs: () => 'C:\\Program Files (x86)\\obs-studio\\bin\\64bit\\obs64.exe',
    findVoicevoxEngine: () => 'C:\\Users\\someone\\engine\\run.exe',
    isRunning: async (exe, { except } = {}) => ready.has(exe) || (inStreamlabs && exe === 'obs64.exe' && !except),
    hasWindow: async (exe) => isReady(exe),
    startProgram: async (file, args, { keep }) => {
      const exe = path.win32.basename(file);
      const child = new EventEmitter();
      started.push({ exe, args, keep, readyBefore: [...ready.keys()].filter(isReady), child });
      child.kill = () => {
        ready.delete(exe);
        child.killed = true;
        child.emit('exit', 0);
      };
      if (exitEarly) setImmediate(() => child.emit('exit', 1));
      else ready.set(exe, Date.now() + readyMs);
      return child;
    },
  };
  const launcher = new Launcher({
    config, bus, deps,
    timing: { pollMs: 5, engineMs: 200, avatarMs: 200, softwareMs: 400, readyGraceMs: 30, ...timing },
    softwareReady: () => remote && isReady(config.settings.broadcast.software === 'obs' ? 'obs64.exe' : 'Streamlabs OBS.exe'),
    engineVersion: async () => {
      if (!isReady('run.exe')) throw new Error('まだ');
      return '0.0.0';
    },
  });
  return { config, bus, launcher, started };
}

test('まとめて起動: 前のソフトの用意ができてから、VOICEVOX → アバター → Streamlabs の順に起動する', async () => {
  const { launcher, started, bus } = setup();
  const seen = [];
  bus.on('launch', (s) => seen.push(s.steps.map((x) => x.status).join()));
  const r = await launcher.run();
  assert.equal(r.result, 'ok');
  assert.deepEqual(started.map((s) => s.exe), ['run.exe', 'VSeeFace.exe', 'Streamlabs OBS.exe']);
  assert.deepEqual(started[1].readyBefore, ['run.exe']);
  assert.deepEqual(started[2].readyBefore, ['run.exe', 'VSeeFace.exe']);
  assert.deepEqual(started.map((s) => s.keep), [false, true, true]);
  assert.deepEqual(started[0].args, ['--use_gpu']);
  assert.ok(seen.includes('ok,starting,pending'));
});

test('まとめて起動: 起動ずみのものは、もう一度起動しない', async () => {
  const { launcher, started } = setup({ running: ['run.exe', 'VSeeFace.exe', 'Streamlabs OBS.exe'] });
  const r = await launcher.run();
  assert.equal(r.result, 'ok');
  assert.equal(started.length, 0);
});

test('まとめて起動: あとから VOICEVOX を選ぶと一覧に足し、用意ができているものは残す。VOICEVOX だけの起動もできる', async () => {
  const { launcher, started, config } = setup({ settings: { streamlabs: false } });
  config.update({ tts: { engine: 'windows' } });
  assert.equal((await launcher.run()).result, 'ok');
  await assert.rejects(launcher.run({ only: 'voicevox' }), /VOICEVOX を選んで/);
  config.update({ tts: { engine: 'voicevox' } });
  launcher.refresh();
  assert.deepEqual(launcher.status.steps.map((s) => [s.id, s.status]), [['voicevox', 'pending'], ['avatar', 'ok']]);
  assert.equal(launcher.status.result, null, '「全部用意できました」のままにしない');
  assert.equal((await launcher.run({ only: 'voicevox' })).result, 'ok');
  assert.deepEqual(started.map((s) => s.exe), ['VSeeFace.exe', 'run.exe']);

  // 「まとめて起動」では外している人も、ここからは起動できる。ほかのソフトは起動しない
  const only = setup({ settings: { voicevox: false } });
  const r = await only.launcher.run({ only: 'voicevox' });
  assert.deepEqual(r.steps.map((s) => s.status), ['ok', 'pending', 'pending']);
  assert.deepEqual(only.started.map((s) => s.exe), ['run.exe']);
});

test('まとめて起動: 用意ができなければそこで止め、次へ進まない。理由にファイルの場所を出さない', async () => {
  const slow = setup({ readyMs: 100000 });
  const r = await slow.launcher.run();
  assert.equal(r.result, 'error');
  assert.equal(r.running, false);
  assert.deepEqual(r.steps.map((s) => s.status), ['error', 'pending', 'pending']);
  assert.equal(slow.started.length, 1);

  const dead = setup({ exitEarly: true });
  const r2 = await dead.launcher.run();
  assert.match(r2.steps[0].detail, /途中で終わって/);

  const missing = setup({ exists: () => false });
  const r3 = await missing.launcher.run();
  assert.match(r3.steps[0].detail, /見つかりません/);
  assert.ok(!JSON.stringify([r, r2, r3]).includes('someone'));
});

test('まとめて起動: Streamlabs の窓はあるのに操作の窓口につながらなければ、注意にする', async () => {
  const { launcher } = setup({ remote: false });
  const r = await launcher.run();
  assert.equal(r.result, 'warn');
  assert.equal(r.steps[2].status, 'warn');
  assert.match(r.steps[2].detail, /操作に返事がありません/);
});

test('まとめて起動: 設定で外したものは起動せず、VTube Studio も選べる', async () => {
  const { launcher, started, config } = setup({ settings: { voicevox: false, avatar: 'vts' } });
  await launcher.run();
  assert.deepEqual(started.map((s) => s.exe), ['VTube Studio.exe', 'Streamlabs OBS.exe']);
  config.update({ launch: { avatar: 'none', streamlabs: false } });
  launcher.refresh();
  assert.deepEqual(launcher.status.steps, []);
  await assert.rejects(launcher.run(), /選ばれていません/);
});

test('まとめて起動: 配信ソフトに OBS を選ぶと、Streamlabs の代わりに OBS を起動する', async () => {
  // Streamlabs も、中で obs64.exe を動かしている
  const { launcher, started, config } = setup({ settings: { voicevox: false, avatar: 'none' }, inStreamlabs: true });
  config.update({ broadcast: { software: 'studio' } });
  assert.deepEqual(new Launcher({ config, bus: new Bus() }).plan().map((x) => x.id), launcher.plan().map((x) => x.id).filter((x) => x !== 'software'), 'かんたん配信では、配信ソフトを起動しない');
  config.update({ broadcast: { software: 'obs' } });
  launcher.refresh();
  assert.deepEqual(launcher.status.steps.map((s) => s.label), ['OBS']);
  assert.equal((await launcher.run()).result, 'ok');
  assert.deepEqual(started.map((s) => [s.exe, s.keep]), [['obs64.exe', true]]);

  const blocked = setup({ settings: { voicevox: false, avatar: 'none' }, remote: false });
  blocked.config.update({ broadcast: { software: 'obs' } });
  const r = await blocked.launcher.run();
  assert.equal(r.result, 'warn');
  assert.match(r.steps[0].detail, /WebSocket サーバー設定/);
});

test('まとめて起動: GPU と CPU を切りかえると、自分で起動したエンジンだけを入れかえ、終わるときに止める', async () => {
  const { launcher, started, config } = setup({ settings: { avatar: 'none', streamlabs: false } });
  await launcher.run();
  config.update({ launch: { voicevoxGpu: false } });
  await launcher.run();
  assert.deepEqual(started.map((s) => s.args), [['--use_gpu'], []]);
  assert.equal(started[0].child.killed, true);
  await launcher.close();
  assert.equal(started[1].child.killed, true);

  const other = setup({ settings: { avatar: 'none', streamlabs: false, voicevoxGpu: false }, running: ['run.exe'] });
  await other.launcher.run();
  assert.equal(other.started.length, 0);
});

test('まとめて起動: 二重に押しても、一度しか進めない', async () => {
  const { launcher, started } = setup();
  const first = launcher.run();
  await assert.rejects(launcher.run(), /起動しているところ/);
  await first;
  assert.equal(started.length, 3);
});

test('起動してよいのは、決まった名前の、PC の中のファイルだけ', () => {
  const ok = () => true;
  assert.equal(checkExePath('"C:\\Tools\\VSeeFace\\VSeeFace.exe"', 'VSeeFace.exe', ok), 'C:\\Tools\\VSeeFace\\VSeeFace.exe');
  for (const p of ['C:\\Windows\\System32\\cmd.exe', '\\\\evil\\share\\VSeeFace.exe', '//evil/share/VSeeFace.exe', 'VSeeFace.exe', '', 'C:\\a\\VSeeFace.exe\\..\\cmd.exe']) {
    assert.throws(() => checkExePath(p, 'VSeeFace.exe', ok), undefined, p);
  }
  assert.throws(() => checkExePath('C:\\a\\VSeeFace.exe', 'VSeeFace.exe', () => false), /見つかりません/);
});

test('VOICEVOX のエンジンを、新しい場所 → 古い場所の順に探す。ほかの会社のエンジンは選ばない', () => {
  const env = { APPDATA: 'C:\\R', LOCALAPPDATA: 'C:\\L' };
  const id = '074fc39e-678b-4c13-8916-ffca8d505d1d';
  const list = () => ['.tmp', 'OTHER+11111111-2222-3333-4444-555555555555', `VOICEVOX_Engine+${id}`];
  const fresh = `C:\\R\\voicevox\\vvpp-engines\\VOICEVOX_Engine+${id}\\run.exe`;
  const old = 'C:\\L\\Programs\\VOICEVOX\\vv-engine\\run.exe';
  assert.equal(findVoicevoxEngine({ env, list, exists: () => true }), fresh);
  assert.equal(findVoicevoxEngine({ env, list, exists: (p) => p !== fresh }), old);
  assert.equal(findVoicevoxEngine({ env, list: () => [], exists: () => false }), null);
});

test('配信の準備.bat は英数字だけで、改行は CRLF', () => {
  const buf = fs.readFileSync(path.join(import.meta.dirname, '..', '配信の準備.bat'));
  assert.ok(buf.every((b) => b < 128));
  assert.ok(!/[^\r]\n/.test(buf.toString('latin1')));
});

test('OBS を探す: (x86) のほうに入っていても見つける', () => {
  const env = { ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)' };
  const x86 = 'C:\\Program Files (x86)\\obs-studio\\bin\\64bit\\obs64.exe';
  assert.equal(findObs({ env, exists: () => true }), 'C:\\Program Files\\obs-studio\\bin\\64bit\\obs64.exe');
  assert.equal(findObs({ env, exists: (p) => p === x86 }), x86);
  assert.equal(findObs({ env, exists: () => false }), null);
});
