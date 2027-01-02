// PC の重さの記録。nvidia-smi と CPU は偽物で確かめる
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { Config } from '../src/config.js';
import { Bus } from '../src/bus.js';
import { LoadLog, cpuMeter, parseLines, toLine } from '../src/pc/load.js';
import { LagLog } from '../src/pc/lag.js';
import { startNet, pingReader, routerOf } from '../src/pc/net.js';
import { SpeedTest, measure, rateOf } from '../src/pc/speed.js';
import { startGpu, parseGpuLine } from '../src/pc/gpu.js';
import { compare, summarize } from '../src/pc/summary.js';
import { driverErrors, parseEvents } from '../src/pc/driver.js';
import { dayOf } from '../src/game/matches.js';
import { recentProcesses } from '../src/game/detect.js';
import { waitFor } from './helpers/wait.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-load-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const sample = (time, flags, more = {}) => ({ time, gpu: 50, enc: 10, vram: 4000, vramTotal: 8188, clock: 2500, temp: 60, cpu: 30, core: 80, flags, power: 120, slow: '-', ping: 10, lost: 0, home: 1, homeLost: 0, ...more });
const NO_NET = { ping: null, lost: null, home: null, homeLost: null };
const fakePing = () => Object.assign(new EventEmitter(), { stdout: new EventEmitter(), killed: 0, kill() { this.killed++; } });
const HEAD = '\r\n1.1.1.1 ni ping:\r\n';
const reply = (ms) => `1.1.1.1 kara: =32 =${ms}ms TTL=58\r\n`;

test('GPU: 1行ずつ読む。途中で切れた行・読めない値・古い値は使わない', () => {
  assert.deepEqual(parseGpuLine('97, 41, 6100, 8188, 2745, 66'), { gpu: 97, enc: 41, vram: 6100, vramTotal: 8188, clock: 2745, temp: 66, power: null, slow: null });
  const slow = (hex) => parseGpuLine(`97, 41, 6100, 8188, 2745, 66, 141.62, ${hex}`).slow;
  assert.equal(parseGpuLine('97, 41, 6100, 8188, 2745, 66, 141.62, 0x0000000000000004').power, 142);
  assert.deepEqual(['0x0000000000000000', '0x0000000000000001', '0x0000000000000004', '0x0000000000000024', '0x0000000000000048', '[N/A]'].map(slow), ['-', '-', 'p', 'pt', 'h', null]);
  assert.equal(parseGpuLine('97, [N/A], 6100, 8188, 2745, 66').enc, null);
  assert.equal(parseGpuLine('NVIDIA-SMI has failed'), null);
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), killed: 0, kill() { this.killed++; } });
  let now = 1000;
  let asked;
  const gpu = startGpu({ run: (cmd, args) => ((asked = [cmd, ...args]), child), now: () => now });
  assert.equal(asked[0], 'nvidia-smi');
  assert.equal(gpu.latest().gpu, null, 'まだ届いていない');
  child.stdout.emit('data', Buffer.from('97, 41, 6100, 8188, 27'));
  assert.equal(gpu.latest().gpu, null);
  child.stdout.emit('data', Buffer.from('45, 66\r\n12, 0'));
  assert.deepEqual([gpu.latest().gpu, gpu.latest().clock], [97, 2745]);
  now += 8000;
  assert.equal(gpu.latest().gpu, null, '止まったあとの古い値は残さない');
  child.emit('error', new Error('ENOENT')); // NVIDIA でない PC でも落ちない
  gpu.stop();
  assert.equal(child.killed, 1);
});

test('GPU: 電力などの欄を知らない古いドライバーでは、前からの欄だけで読み直す', () => {
  const asked = [];
  const children = [];
  const gpu = startGpu({ run: (cmd, args) => {
    asked.push(args[0]);
    children.push(Object.assign(new EventEmitter(), { stdout: new EventEmitter(), kill() {} }));
    return children.at(-1);
  } });
  assert.match(asked[0], /power\.draw,clocks_event_reasons\.active$/);
  children[0].stdout.emit('data', 'Field "clocks_event_reasons.active" is not a valid field to query.\n');
  children[0].emit('close', 2);
  assert.match(asked[1], /temperature\.gpu$/);
  children[1].stdout.emit('data', '97, 41, 6100, 8188, 2745, 66\n');
  assert.deepEqual([gpu.latest().gpu, gpu.latest().power], [97, null]);
  children[1].emit('close', 1);
  assert.equal(asked.length, 2, '読めていたものが止まっても、くり返し起動しない');
  gpu.stop();
});

test('ドライバーのエラー: その日(朝5時まで)の時刻だけを読む。読めなくても止まらない', async () => {
  const event = (t) => `<Event xmlns='http://schemas.microsoft.com/win/2004/08/events/event'><System><Provider Name='nvlddmkm'/><EventID Qualifiers='49322'>153</EventID><TimeCreated SystemTime='${t}'/></System></Event>`;
  const at = Date.parse('2026-12-29T15:06:59.123Z');
  assert.deepEqual(parseEvents([event('2026-12-29T15:07:03.0000000Z'), event('2026-12-29T15:06:59.1230000Z'), event('2026-12-29T16:00:00.0000000Z')].join('')), [at, Date.parse('2026-12-29T16:00:00Z')], '続けて出たものは1回');
  let args;
  assert.deepEqual(await driverErrors('2026-12-29', { platform: 'win32', read: async (a) => ((args = a), event('2026-12-29T15:06:59.1230000Z')) }), [at]);
  const [from, to] = [...args[2].matchAll(/'(\d{4}-[^']+Z)'/g)].map((m) => new Date(m[1]));
  assert.deepEqual([dayOf(from), dayOf(to), to - from, from.getHours()], ['2026-12-29', '2026-12-30', 86400000, 5]);
  assert.deepEqual(await driverErrors('2026-12-29', { platform: 'win32', read: async () => { throw new Error('x'); } }), []);
  assert.deepEqual(await driverErrors('2026-12-29', { platform: 'linux', read: async () => assert.fail('呼ばない') }), []);
  await assert.rejects(driverErrors("2026-12-29' or 1=1"), /日付/);
});

test('CPU: 前に見たときからの平均と、いちばん忙しいコア', () => {
  const core = (idle, user) => ({ times: { user, nice: 0, sys: 0, idle, irq: 0 } });
  const reads = [[core(100, 100), core(100, 100)], [core(100, 200), core(180, 120)]];
  const meter = cpuMeter(() => reads.shift() || [core(100, 200), core(180, 120)]);
  assert.deepEqual(meter(), { cpu: 60, core: 100 });
  assert.deepEqual(meter(), { cpu: 0, core: 0 }, '時間が進んでいなくても割り算でこわれない');
});

test('ファイルの形: 書いて読むと元に戻る。見出しと書きかけの行は飛ばす', () => {
  const list = [sample(1000, 'gsr'), sample(3000, '', { gpu: null, enc: null })];
  assert.deepEqual(parseLines(`time,gpu\n${list.map(toLine).join('\n')}\n5000,1,2`), list);
  assert.deepEqual(parseLines('1000,50,10,4000,8188,2500,60,30,80,gsr'), [sample(1000, 'gsr', { power: null, slow: null, ...NO_NET })], '電力がない前の形の行も読む');
  assert.deepEqual(parseLines('1000,50,10,4000,8188,2500,60,30,80,gsr,120,-'), [sample(1000, 'gsr', NO_NET)], '回線がない前の形の行も読む');
});

test('記録: ゲーム・配信・録画のあいだだけ残す。設定で切れる', async () => {
  const config = new Config(path.join(tmp, 'a')).load();
  const bus = new Bus();
  const pc = { game: null, gpus: 0, stops: 0, nets: 0, netStops: 0, finding: false };
  const dir = path.join(tmp, 'a', 'load');
  const load = new LoadLog({
    config, bus, dir, finding: () => pc.finding, findGame: async () => pc.game,
    gpu: () => (pc.gpus++, { latest: () => ({ gpu: 90, enc: 40, vram: 6000, vramTotal: 8188, clock: 2700, temp: 65 }), stop: () => pc.stops++ }),
    net: () => (pc.nets++, { take: () => ({ ping: 12, lost: 1, home: 1, homeLost: 0 }), stop: () => pc.netStops++ }),
    meter: () => () => ({ cpu: 40, core: 90 }), timing: { checkMs: 10, sampleMs: 5, keep: 4 },
  });
  load.start();
  const today = dayOf(Date.now());
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual([pc.gpus, load.view(today).runs.length, load.days()], [0, 0, []], '何も動いていなければ測らない');
  pc.game = { exe: 'StreetFighter6.exe' };
  await waitFor(() => fs.existsSync(path.join(dir, `${today}.csv`)));
  bus.setState({ streaming: true, recording: true });
  pc.finding = true;
  await waitFor(() => load.load(today).some((s) => s.flags === 'gsrf'));
  assert.deepEqual([pc.gpus, load.view(today).running, load.days()], [1, true, [today]]);
  assert.equal(load.netNow().ping, 12);
  assert.ok(load.netNow().lost > 1);
  pc.game = null;
  bus.setState({ streaming: false, recording: false });
  await waitFor(() => !load.job);
  assert.deepEqual([pc.stops, pc.nets, pc.netStops, load.netNow()], [1, 1, 1, null]);
  assert.equal(load.waiting.length, 0, '終わるときに残りを書く');
  const saved = parseLines(fs.readFileSync(path.join(dir, `${today}.csv`), 'utf8'));
  assert.ok(saved.length > 4 && saved[0].flags === 'g' && saved[0].gpu === 90 && saved[0].ping === 12 && saved[0].lost === 1);
  config.update({ load: { record: false } });
  bus.setState({ recording: true });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(pc.gpus, 1, '設定が切なら測らない');
  assert.throws(() => load.load('../settings'), /日付/);
  load.close();
  bus.close();
});

test('記録: 回線だけを切れる', async () => {
  const config = new Config(path.join(tmp, 'b')).load();
  const bus = new Bus();
  let nets = 0;
  const load = new LoadLog({ config, bus, dir: null, findGame: async () => ({ exe: 'a.exe' }), gpu: () => ({ latest: () => ({}), stop() {} }), meter: () => () => ({}), net: () => (nets++, { take: () => ({ ping: 5, lost: 0 }), stop() {} }), timing: { checkMs: 5, sampleMs: 5 } });
  load.start();
  await waitFor(() => load.netNow());
  config.update({ load: { net: false } });
  await waitFor(() => load.job && !load.job.net);
  assert.deepEqual([nets, load.netNow()], [1, null]);
  load.close();
  bus.close();
});

test('回線: ping の文を、言葉に頼らずに読む。返事がないときは null', () => {
  const got = [];
  const read = pingReader((ms) => got.push(ms));
  for (const part of [HEAD, reply(7).slice(0, 20), reply(7).slice(20), 'Request timed out.\r\n', '192.168.0.5 kara: unreachable\r\n', '1.1.1.1 kara: <1ms TTL=64\r\n', '\r\n1.1.1.1 no toukei:\r\n  =3 =3ms TTL=\r\n']) read(part);
  assert.deepEqual(got, [7, null, null, 1]);
  const line = (gw, metric) => `          0.0.0.0          0.0.0.0      ${gw}     192.168.0.20     ${metric}\r\n`;
  assert.equal(routerOf(`a\r\n${line('10.0.0.1', 50)}${line('192.168.0.1', 25)}\r\n  0.0.0.0  0.0.0.0  10.9.9.9  Default\r\n`), '192.168.0.1');
  assert.equal(routerOf(''), null);
});

test('回線: 外と家のルーターを分けて測る。1度も返事のない相手は「わからない」。終わったら ping も止める', async () => {
  const made = [];
  const net = startNet({ platform: 'win32', router: async () => '192.168.0.1', againMs: 0, run: (cmd, args) => (made.push({ cmd, host: args.at(-1), child: fakePing() }), made.at(-1).child) });
  await waitFor(() => made.length === 2);
  assert.deepEqual(made.map((m) => [m.cmd, m.host]), [['ping.exe', '1.1.1.1'], ['ping.exe', '192.168.0.1']]);
  const [out, home] = made.map((m) => m.child);
  home.stdout.emit('data', Buffer.from(`${HEAD}x\r\n`));
  out.stdout.emit('data', Buffer.from(`${HEAD}${reply(8)}${reply(40)}x\r\n`));
  assert.deepEqual(net.take(), { ping: 40, lost: 1, home: null, homeLost: null });
  assert.deepEqual(net.take(), NO_NET, '新しい返事がない');
  home.stdout.emit('data', Buffer.from(reply(2)));
  assert.deepEqual([net.take().home, made.length], [2, 2]);
  out.emit('close', 0);
  await waitFor(() => made.length === 3);
  net.stop();
  assert.deepEqual([made[2].child.killed, home.killed], [1, 1]);
  assert.deepEqual(startNet({ platform: 'linux', run: () => assert.fail('呼ばない') }).take(), NO_NET);
});

test('回線の速さ: 送った量と時間から出す。配信中・続けて押したときは断る', async () => {
  assert.equal(rateOf([{ t: 0, bytes: 0 }, { t: 1000, bytes: 1e6 }]), 8);
  assert.equal(rateOf([{ t: 0, bytes: 0 }, { t: 1000, bytes: 1e6 }, { t: 3000, bytes: 21e6 }]), 80, 'はじめの遅いところは数えない');
  assert.equal(rateOf([{ t: 0, bytes: 0 }]), null);

  let up = 0;
  let status = 200;
  const server = http.createServer((req, res) => {
    res.statusCode = status;
    if (req.method === 'GET') return res.end(Buffer.alloc(300000));
    req.on('data', (d) => (up += d.length));
    req.on('end', () => res.end());
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const run = () => {
    const child = fakePing();
    setImmediate(() => (child.stdout.emit('data', Buffer.from(`${HEAD}${reply(9)}`)), child.emit('close', 0)));
    return child;
  };
  const options = { url: `http://127.0.0.1:${server.address().port}`, request: http.request, run };
  const r = await measure(options);
  assert.ok(r.down > 0 && r.up > 0);
  assert.deepEqual([up, r.ping, r.busyPing], [60e6, 9, 9]);

  let streaming = false;
  const file = path.join(tmp, 'speed', 'speed.json');
  const speed = new SpeedTest({ file, streaming: () => streaming, now: () => 5, measure: () => measure(options) });
  assert.deepEqual(speed.list(), []);
  const first = speed.start();
  await assert.rejects(speed.start(), /いま測っています/);
  assert.equal((await first).time, 5);
  assert.equal(new SpeedTest({ file, streaming: () => false }).list().length, 1, '開き直しても残る');
  status = 429;
  await assert.rejects(speed.start(), /しばらくしてから/);
  streaming = true;
  await assert.rejects(speed.start(), /配信中は測れません/);
  server.close();
  server.closeAllConnections();
});

test('まとめ: 何をしているときかで分け、場面探しのあいだは表から外す。長くあいたら別の回', () => {
  const list = [];
  for (let i = 0; i < 60; i++) list.push(sample(i * 2000, 'g'));
  for (let i = 60; i < 120; i++) list.push(sample(i * 2000, 'gsr', { gpu: i % 2 ? 99 : 80, enc: 50, vram: 7000 }));
  for (let i = 120; i < 130; i++) list.push(sample(i * 2000, 'gf', { gpu: 100 }));
  for (let i = 0; i < 1000; i++) list.push(sample(3600000 + i * 2000, 'r', { gpu: null, enc: null, vram: null, vramTotal: null, clock: null, temp: null }));
  const v = summarize(list.toReversed());
  assert.deepEqual(v.groups.map((g) => [g.name, g.minutes, g.gpu.avg, g.gpu.busy, g.enc.avg, g.vram]), [['ゲームだけ', 2, 50, 0, 10, 4000], ['ゲーム + 配信 + 録画', 2, 90, 50, 50, 7000]]);
  assert.deepEqual([v.runs.length, v.vramTotal], [2, 8188]);
  assert.deepEqual([v.runs[0].from, v.runs[0].to], [0, 258000]);
  assert.ok(v.runs[1].points.length <= 240 && v.runs[1].points.every((p) => p.gpu[0] === null && p.cpu[0] === 30));
  assert.deepEqual([v.runs[0].points[0].power, v.runs[0].points[0].slow], [120, '']);
  assert.equal(summarize([sample(0, 'g', { slow: 'p' })]).runs[0].points[0].slow, 'p');
  const net = summarize([sample(0, 'g'), sample(2000, 'g', { ping: 90, lost: 1 }), sample(4000, 'g', NO_NET)]);
  assert.deepEqual(net.groups[0].ping, { avg: 50, max: 90, lost: 1 });
  assert.deepEqual([net.runs[0].points[1].ping, net.runs[0].points[1].lost, net.runs[0].points[2].lost], [[90, 90], 1, null]);
  assert.deepEqual(summarize([]), { vramTotal: null, groups: [], runs: [] });
});

test('ラグかった時刻: 回線がゆれていたか、家の中か外かを分ける', () => {
  const at = (more) => {
    const list = Array.from({ length: 200 }, (_, i) => sample(i * 2000, 'g', i > 150 ? more : {}));
    return compare(list, 151 * 2000, 199 * 2000).net;
  };
  assert.deepEqual(at({ ping: 14 }), { at: 'calm', ping: { avg: 14, max: 14, usual: 10, lost: 0 }, home: { avg: 1, max: 1, usual: 1, lost: 0 } });
  assert.equal(at({ ping: 80 }).at, 'outside');
  assert.equal(at({ ping: null, lost: 2 }).at, 'outside');
  assert.equal(at({ ping: 200, home: 150 }).at, 'home');
  assert.equal(at({ ping: 80, home: null, homeLost: null }).at, 'somewhere');
  assert.equal(at(NO_NET), null, '回線を測っていない');
});

test('ラグかった時刻: 残して消せる。押す前の2分間の重さを、同じ状態のふだんと並べ、録画のどこかを出す', () => {
  const start = new Date(2026, 11, 29, 20, 0, 0).getTime();
  const day = '2026-12-29';
  const dir = path.join(tmp, 'lag');
  const list = [];
  for (let i = 0; i < 600; i++) list.push(sample(start + i * 2000, 'gsr', { gpu: i >= 540 ? 96 : 80, enc: 60 }));
  for (let i = 0; i < 60; i++) list.push(sample(start - 600000 + i * 2000, 'g', { gpu: 40 }));
  const recording = { name: 'a.mkv', startedAt: new Date(start).toISOString(), info: { duration: 1800 }, matches: [{ kind: 'ranked', from: 900, to: 1000, me: 'リリー', opp: 'ケン' }, { kind: 'ranked', from: 1100, to: 1190, me: 'リリー', opp: 'JP' }] };
  let now = start + 1199000;
  const lag = new LagLog({ dir, load: { load: () => list }, timelines: { all: () => [recording], matchesOf: (t) => t.matches }, now: () => now });
  assert.deepEqual([lag.days(), lag.view(day)], [[], []], 'まだ押していない');
  assert.deepEqual(lag.mark(), { time: now, count: 1 });
  now += 3000;
  assert.deepEqual(lag.mark(), { time: now - 3000, count: 1 }, '続けて押しても1回');
  now = start + 1500000;
  assert.equal(lag.mark().count, 2);
  now = start + 3000000;
  assert.equal(lag.mark().count, 3);
  assert.deepEqual(lag.days(), [day]);
  const [first, late, outside] = lag.view(day);
  assert.equal(first.load.name, 'ゲーム + 配信 + 録画');
  assert.deepEqual(first.load.gpu, { avg: 96, max: 96, usual: 80 }, 'ゲームだけのときの40は混ぜない');
  assert.deepEqual(first.place, { name: 'a.mkv', at: 1199, match: { from: 1100, me: 'リリー', opp: 'JP', kind: 'ranked', over: true } });
  assert.deepEqual([late.load, late.place], [null, { name: 'a.mkv', at: 1500, match: null }], '重さの記録がない・前の試合から離れている');
  assert.equal(outside.place, null, '録画していない');
  lag.remove(day, start + 1500000);
  assert.equal(new LagLog({ dir, load: { load: () => [] }, timelines: { all: () => [] } }).load(day).length, 2, '開き直しても残る');
  assert.throws(() => lag.remove(day, 123), /見つかりません/);
  assert.throws(() => lag.load('../settings'), /日付/);
});

test('一覧が読めなかったときは、ゲームなしとせず、前のまま記録する', async (t) => {
  const bus = new Bus();
  t.after(() => bus.close());
  let find = async () => ({ exe: 'a.exe' });
  const load = new LoadLog({ config: { settings: { load: { record: true, net: false }, game: { mappings: [] } } }, bus, dir: null, findGame: () => find(), gpu: () => ({ latest: () => ({}), stop() {} }), meter: () => () => ({}), timing: { checkMs: 1e6, sampleMs: 1e6 } });
  load.start();
  t.after(() => load.close());
  await waitFor(() => load.job);
  find = async () => { throw new Error('時間切れ'); };
  await load.check();
  assert.equal(load.game, true);
  find = async () => null;
  await load.check();
  assert.equal(load.game, false);
});

test('プログラムの一覧は、数秒のあいだ使い回す。失敗したら次は調べ直す', async () => {
  let calls = 0;
  const read = async () => (calls++, new Set(['a.exe']));
  const t = Date.now() + 1e9;
  await recentProcesses(t, read);
  await recentProcesses(t + 1000, read);
  assert.equal(calls, 1);
  await recentProcesses(t + 7000, read);
  assert.equal(calls, 2);
  await assert.rejects(recentProcesses(t + 20000, async () => { throw new Error('x'); }));
  await recentProcesses(t + 20001, read);
  assert.equal(calls, 3);
});
