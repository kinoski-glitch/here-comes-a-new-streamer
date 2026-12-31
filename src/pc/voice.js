// 録画しているあいだだけ、マイクと通話アプリの音の大きさと、読み上げ中かを1秒に1行残す。data/voice/日付.csv
// 1行は「時刻,マイク,通話,読み上げ(1 か 0)」
// 残すのは大きさの数字だけで、声は録らない。待ち時間を切るときに、声のある所を残すために使う。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { dayOf } from '../game/matches.js';
import { createLogger } from '../util/log.js';

const log = createLogger('声の記録');
const SCRIPT = path.join(import.meta.dirname, 'voice.ps1');
const NONE = -100;
const KEEP = 15; // これだけたまったらファイルに書く
const RESTART_MS = 10000;

export function startMeter(apps, { run = spawn } = {}) {
  const child = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, HUB_APPS: apps.map((a) => a.replace(/\.exe$/i, '')).join(';') } });
  try {
    if (child.pid) os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
  } catch {
    // 優先度を下げられなくても、軽いので続ける
  }
  return child;
}

export function parseVoice(text) {
  return String(text).split(/\r?\n/).map((l) => l.match(/^(\d+),(-?\d+),(-?\d+),([01])$/)).filter(Boolean).map((m) => ({ time: Number(m[1]), mic: Number(m[2]), call: Number(m[3]), tts: m[4] === '1' }));
}

export class VoiceLog {
  constructor({ config, bus, dir, meter = startMeter, now = Date.now, restartMs = RESTART_MS }) {
    Object.assign(this, { config, bus, dir, meter, now, restartMs });
    this.waiting = [];
    this.child = null;
    this.retry = null;
    this.on = false;
    this.look = () => this.check();
    this.spoken = []; // このツールが読み上げた時間 { from, to }
    this.speak = ({ durationMs }) => this.spoken.push({ from: this.now(), to: this.now() + durationMs });
    this.hush = () => {
      const last = this.spoken.at(-1);
      if (last) last.to = Math.min(last.to, this.now());
    };
  }

  start() {
    this.on = true;
    this.bus.on('state', this.look);
    this.bus.on('tts', this.speak);
    this.bus.on('tts-skip', this.hush);
    this.check();
  }

  close() {
    this.on = false;
    this.bus.off('state', this.look);
    this.bus.off('tts', this.speak);
    this.bus.off('tts-skip', this.hush);
    this.end();
  }

  check() {
    const want = this.on && this.bus.state.recording;
    if (want && !this.child && !this.retry) this.begin();
    else if (!want && (this.child || this.retry)) this.end();
  }

  begin() {
    const child = this.meter(this.config.settings.calls.map((c) => c.exe));
    this.child = child;
    let rest = '';
    child.stdout.on('data', (d) => {
      if (this.child !== child) return;
      const lines = (rest + d).split(/\r?\n/);
      rest = lines.pop().slice(-100);
      for (const line of lines) {
        const m = line.match(/^(-?\d+),(-?\d+)$/);
        // 配信ソフトで切っているマイクの音は、録画に入らない
        if (m) this.add({ time: this.now(), mic: this.bus.state.micMuted ? NONE : Number(m[1]), call: Number(m[2]) });
      }
    });
    const lost = () => {
      if (this.child !== child) return;
      this.child = null;
      log.warn('マイクと通話の音の大きさを読めなくなりました。少しあとで、もう一度試します');
      this.retry = setTimeout(() => {
        this.retry = null;
        this.check();
      }, this.restartMs);
      this.retry.unref?.();
    };
    child.on('error', lost);
    child.on('close', lost);
    log.info('マイクと通話の音の大きさ(数字だけ)を記録し始めました');
  }

  end() {
    clearTimeout(this.retry);
    this.retry = null;
    const { child } = this;
    this.child = null;
    child?.kill();
    this.flush();
  }

  add(row) {
    const from = row.time - 1000; // 1行は、その前の1秒のこと
    this.spoken = this.spoken.filter((s) => s.to >= from);
    this.waiting.push({ ...row, tts: this.spoken.some((s) => s.from <= row.time) });
    if (this.waiting.length >= KEEP) this.flush();
  }

  flush() {
    if (!this.dir || !this.waiting.length) return;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      for (const [day, list] of Map.groupBy(this.waiting, (r) => dayOf(r.time))) fs.appendFileSync(path.join(this.dir, `${day}.csv`), `${list.map((r) => `${r.time},${r.mic},${r.call},${r.tts ? 1 : 0}`).join('\n')}\n`);
      this.waiting = [];
    } catch (err) {
      log.warn('声の記録を書けませんでした', err.message);
      this.waiting = this.waiting.slice(-1000);
    }
  }

  // from から to(ミリ秒)までの記録
  load(from, to) {
    const rows = [...this.waiting];
    for (const day of new Set([dayOf(from), dayOf((from + to) / 2), dayOf(to)])) {
      try {
        if (this.dir) rows.push(...parseVoice(fs.readFileSync(path.join(this.dir, `${day}.csv`), 'utf8')));
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
    }
    return rows.filter((r) => r.time >= from && r.time <= to).sort((a, b) => a.time - b.time);
  }
}
