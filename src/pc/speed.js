// 回線の速さ: ボタンを押したときだけ測る。Cloudflare の測定用のサーバーと、中身のないデータをやりとりする
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { OUTSIDE, pingReader } from './net.js';
import { createLogger } from '../util/log.js';

const log = createLogger('回線の速さ');
const LINES = 4; // 同時に使う本数
const SIZE = { down: 25e6, up: 15e6 }; // 1本ぶん。全部で最大 160MB
const MAX_MS = 6000; // 遅い回線では、ここで打ち切る
const WARM_MS = 800; // はじめは速さが上がりきっていないので、数えない
const KEEP = 20;

// 時刻と、そこまでに送った量から、1秒あたりの速さ(Mbps)を出す
export function rateOf(marks, warmMs = WARM_MS) {
  if (marks.length < 2) return null;
  const [first, last] = [marks[0], marks.at(-1)];
  const from = last.t - first.t > warmMs * 2 ? marks.find((m) => m.t - first.t >= warmMs) : first;
  return last.t > from.t ? Math.round(((last.bytes - from.bytes) * 8) / (last.t - from.t) / 100) / 10 : null;
}

async function transfer(kind, { url, request, maxMs }) {
  const marks = [{ t: performance.now(), bytes: 0 }];
  let bytes = 0;
  const add = (n) => marks.push({ t: performance.now(), bytes: (bytes += n) });
  const stops = [];
  const one = () => new Promise((resolve, reject) => {
    const up = kind === 'up';
    const req = request(`${url}/${up ? '__up' : `__down?bytes=${SIZE.down}`}`, up ? { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': SIZE.up } } : {}, (res) => {
      if (res.statusCode !== 200) {
        req.destroy();
        return reject(new Error(res.statusCode === 429 ? '続けて測りすぎたので、断られました。しばらくしてから押してください' : `測定用のサーバーが使えません(${res.statusCode})`));
      }
      res.on('data', (d) => !up && add(d.length));
      res.on('end', resolve);
      res.on('error', reject);
    });
    req.on('error', reject);
    stops.push(() => {
      resolve();
      req.destroy();
    });
    if (!up) return req.end();
    const piece = Buffer.alloc(65536);
    let left = SIZE.up;
    const next = () => {
      if (!left) return req.end();
      const part = left < piece.length ? piece.subarray(0, left) : piece;
      left -= part.length;
      req.write(part, (err) => {
        if (err) return;
        add(part.length);
        next();
      });
    };
    next();
  });
  const timer = setTimeout(() => stops.forEach((f) => f()), maxMs);
  try {
    await Promise.all(Array.from({ length: LINES }, one));
  } finally {
    clearTimeout(timer);
    stops.forEach((f) => f());
  }
  return rateOf(marks);
}

// ping の返事を集める。stop() までに届いたものを返す
function pings(count, run) {
  const list = [];
  let child;
  const done = new Promise((resolve) => {
    child = run('ping.exe', ['-n', String(count), '-w', '1000', OUTSIDE], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const read = pingReader((ms) => list.push(ms));
    child.stdout.on('data', (d) => read(d.toString('latin1')));
    child.on('error', resolve);
    child.on('close', resolve);
  });
  return { list, done, stop: () => child.kill() };
}
const middle = (list) => {
  const got = list.filter((ms) => ms !== null).sort((a, b) => a - b);
  return got.length ? got[Math.floor(got.length / 2)] : null;
};

export async function measure({ url = 'https://speed.cloudflare.com', request = https.request, run = spawn, maxMs = MAX_MS } = {}) {
  const calm = pings(3, run);
  await calm.done;
  const busy = pings(30, run);
  try {
    const down = await transfer('down', { url, request, maxMs });
    const up = await transfer('up', { url, request, maxMs });
    return { down, up, ping: middle(calm.list), busyPing: middle(busy.list) };
  } finally {
    busy.stop();
  }
}

export class SpeedTest {
  // file が null なら、ファイルに残さない(お試しモード) / streaming: いま配信中か
  constructor({ file, streaming, measure: impl = measure, now = Date.now }) {
    Object.assign(this, { file, streaming, impl, now });
    this.running = false;
    this.memory = [];
  }

  list() {
    if (!this.file) return this.memory;
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return Array.isArray(saved) ? saved : [];
    } catch {
      return []; // まだ測っていない
    }
  }

  async start() {
    if (this.running) throw new Error('いま測っています。少し待ってください');
    if (this.streaming()) throw new Error('配信中は測れません(配信が止まるおそれがあるため)。終わってから押してください');
    this.running = true;
    try {
      const result = { time: this.now(), ...(await this.impl()) };
      this.save([...this.list(), result].slice(-KEEP));
      return result;
    } catch (err) {
      log.warn('回線の速さを測れませんでした', err.message);
      throw new Error(/^(続けて|測定用)/.test(err.message) ? err.message : '測れませんでした。インターネットにつながっているか確かめてください');
    } finally {
      this.running = false;
    }
  }

  save(list) {
    this.memory = list;
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(list));
    fs.renameSync(`${this.file}.tmp`, this.file);
  }
}
