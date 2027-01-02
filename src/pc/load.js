// ゲーム・配信・録画のあいだだけ、PC の重さと回線の様子を2秒ごとに残す。data/load/日付.csv
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startGpu } from './gpu.js';
import { startNet } from './net.js';
import { summarize } from './summary.js';
import { dayOf } from '../game/matches.js';
import { detectGame, recentProcesses } from '../game/detect.js';
import { createLogger } from '../util/log.js';

const log = createLogger('PC の重さ');
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const COLUMNS = ['time', 'gpu', 'enc', 'vram', 'vramTotal', 'clock', 'temp', 'cpu', 'core', 'flags', 'power', 'slow', 'ping', 'lost', 'home', 'homeLost'];
const LENGTHS = [10, 12, COLUMNS.length]; // 前の形の行。10 は power から、12 は ping から後ろがない
const TEXT = new Set(['flags', 'slow']);
const RECENT = 15;
const TIMING = {
  checkMs: 10000, // ゲーム・配信・録画が動いているかを調べる間隔
  sampleMs: 2000,
  keep: 15, // これだけたまったらファイルに書く
};

// 前に見たときからの、全部のコアの平均と、いちばん忙しいコア(%)
export function cpuMeter(read = () => os.cpus()) {
  const times = () => read().map(({ times: t }) => ({ idle: t.idle, all: t.user + t.nice + t.sys + t.idle + t.irq }));
  let before = times();
  return () => {
    const now = times();
    const busy = now.map((c, i) => {
      const all = c.all - (before[i]?.all ?? 0);
      return all > 0 ? Math.max(0, 100 * (1 - (c.idle - (before[i]?.idle ?? 0)) / all)) : 0;
    });
    before = now;
    return { cpu: Math.round(busy.reduce((a, b) => a + b, 0) / (busy.length || 1)), core: Math.round(Math.max(0, ...busy)) };
  };
}

export const toLine = (s) => COLUMNS.map((k) => s[k] ?? '').join(',');

export function parseLines(text) {
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    const cells = line.split(',');
    if (!LENGTHS.includes(cells.length) || !/^\d+$/.test(cells[0])) continue; // 見出しと、書きかけの行
    out.push(Object.fromEntries(COLUMNS.map((k, i) => [k, k === 'flags' ? cells[i] : !cells[i] ? null : TEXT.has(k) ? cells[i] : Number(cells[i])])));
  }
  return out;
}

export class LoadLog {
  // dir が null なら、ファイルに残さず覚えておくだけ(お試しモード)
  constructor({ config, bus, dir, finding = () => false, findGame = () => detectGame(config.settings.game.mappings, recentProcesses), gpu = startGpu, net = startNet, meter = cpuMeter, timing = {}, now = Date.now }) {
    Object.assign(this, { config, bus, dir, finding, findGame, gpuImpl: gpu, netImpl: net, meter, now });
    this.timing = { ...TIMING, ...timing };
    this.waiting = []; // まだ書いていない分
    this.recent = []; // いちばん新しい分(「ラグい！」を押したときの知らせに使う)
    this.job = null;
    this.game = false;
    this.timer = null;
    this.checking = false;
  }

  start() {
    this.timer = setInterval(() => this.check(), this.timing.checkMs);
    this.timer.unref?.();
    this.check();
  }

  close() {
    clearInterval(this.timer);
    this.timer = null;
    this.end();
  }

  async check() {
    if (this.checking) return;
    this.checking = true;
    try {
      const on = this.config.settings.load.record;
      this.game = on ? await this.findGame().then(Boolean, () => Boolean(this.game)) : false; // 一覧が読めなかったときは、前のまま
      if (!this.timer) return;
      const { streaming, recording } = this.bus.state;
      if (this.job && Boolean(this.job.net) !== this.config.settings.load.net) this.end(); // 回線の設定が変わった
      if (on && (this.game || streaming || recording)) this.begin();
      else this.end();
    } finally {
      this.checking = false;
    }
  }

  begin() {
    if (this.job) return;
    const job = { cpu: this.meter(), gpu: this.gpuImpl(), net: this.config.settings.load.net ? this.netImpl() : null };
    job.timer = setInterval(() => this.sample(), this.timing.sampleMs);
    job.timer.unref?.();
    this.job = job;
    log.info('PC の重さを記録し始めました');
  }

  end() {
    if (!this.job) return;
    clearInterval(this.job.timer);
    this.job.gpu.stop();
    this.job.net?.stop();
    this.job = null;
    this.recent = [];
    this.flush();
    log.info('PC の重さの記録を終わりました');
  }

  sample() {
    const { streaming, recording } = this.bus.state;
    const flags = [this.game && 'g', streaming && 's', recording && 'r', this.finding() && 'f'].filter(Boolean).join('');
    const now = { time: this.now(), ...this.job.gpu.latest(), ...this.job.cpu(), flags, ...this.job.net?.take() };
    this.waiting.push(now);
    this.recent = [...this.recent.slice(1 - RECENT), now];
    if (this.waiting.length >= this.timing.keep) this.flush();
  }

  // いまの回線: この30秒でいちばん遅い返事と、返事がなかった数。測っていなければ null
  netNow() {
    const list = this.recent.filter((s) => (s.lost ?? null) !== null);
    if (!list.length) return null;
    const got = list.map((s) => s.ping).filter((ms) => ms !== null);
    return { ping: got.length ? Math.max(...got) : null, lost: list.reduce((n, s) => n + s.lost, 0) };
  }

  flush() {
    if (!this.dir || !this.waiting.length) return;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      for (const [day, list] of Map.groupBy(this.waiting, (s) => dayOf(s.time))) {
        const file = path.join(this.dir, `${day}.csv`);
        const head = fs.existsSync(file) ? '' : `${COLUMNS.join(',')}\n`;
        fs.appendFileSync(file, `${head}${list.map(toLine).join('\n')}\n`);
      }
      this.waiting = [];
    } catch (err) {
      log.warn('PC の重さを書けませんでした', err.message);
      this.waiting = this.waiting.slice(-1000); // 書けないあいだも、たまり続けないように
    }
  }

  load(day) {
    if (!DAY.test(day)) throw new Error('日付の形が正しくありません');
    let saved = [];
    if (this.dir) {
      try {
        saved = parseLines(fs.readFileSync(path.join(this.dir, `${day}.csv`), 'utf8'));
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
    }
    return [...saved, ...this.waiting.filter((s) => dayOf(s.time) === day)];
  }

  days() {
    const waiting = this.waiting.map((s) => dayOf(s.time));
    try {
      return [...new Set([...(this.dir ? fs.readdirSync(this.dir) : []).filter((f) => f.endsWith('.csv') && DAY.test(f.slice(0, -4))).map((f) => f.slice(0, -4)), ...waiting])];
    } catch {
      return [...new Set(waiting)]; // まだ1度も書いていない
    }
  }

  view(day) {
    return { day, running: Boolean(this.job), ...summarize(this.load(day), this.timing.sampleMs) };
  }
}
