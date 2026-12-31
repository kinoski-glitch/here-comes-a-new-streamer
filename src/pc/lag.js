// 使う人が「ラグい！」を押した時刻を残し、その前の重さと回線の様子と、録画のどこかを出す。data/lag/日付.csv
import fs from 'node:fs';
import path from 'node:path';
import { compare } from './summary.js';
import { dayOf } from '../game/matches.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const SAME_MS = 5000; // これより短い間の続けての押しは、1回と数える
export const BEFORE_MS = 2 * 60000; // 対戦中は押すのが遅れるので、押す前のこの長さを見る
const AFTER_MATCH_MS = 3 * 60000; // 試合の合間に押したら、これ以内に終わった試合のこととみなす

export class LagLog {
  // dir が null なら、ファイルに残さず覚えておくだけ(お試しモード)
  constructor({ dir, load, timelines, now = Date.now }) {
    Object.assign(this, { dir, loadLog: load, timelines, now });
    this.memory = new Map();
  }

  file(day) {
    if (!DAY.test(day)) throw new Error('日付の形が正しくありません');
    return path.join(this.dir, `${day}.csv`);
  }

  load(day) {
    if (!this.dir) return [...(this.memory.get(day) || [])];
    try {
      return fs.readFileSync(this.file(day), 'utf8').split(/\r?\n/).filter((l) => /^\d{13}$/.test(l)).map(Number);
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
  }

  save(day, list) {
    if (!this.dir) return void this.memory.set(day, list);
    const file = this.file(day);
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(`${file}.tmp`, list.map((t) => `${t}\n`).join(''));
    fs.renameSync(`${file}.tmp`, file);
  }

  mark() {
    const time = this.now();
    const day = dayOf(time);
    const list = this.load(day);
    const last = list.at(-1);
    if (last !== undefined && Math.abs(time - last) < SAME_MS) return { time: last, count: list.length };
    this.save(day, [...list, time]);
    return { time, count: list.length + 1 };
  }

  remove(day, time) {
    const list = this.load(day);
    if (!list.includes(time)) throw new Error('その印が見つかりません。画面を読み直してください');
    this.save(day, list.filter((t) => t !== time));
    return { ok: true };
  }

  days() {
    if (!this.dir) return [...this.memory.keys()].filter((d) => this.memory.get(d).length);
    try {
      return fs.readdirSync(this.dir).filter((f) => f.endsWith('.csv') && DAY.test(f.slice(0, -4)) && fs.statSync(path.join(this.dir, f)).size).map((f) => f.slice(0, -4));
    } catch {
      return []; // まだ1度も押していない
    }
  }

  // 録画のどこか。まだ試合に分けていない録画と、録画していないときは null
  place(time, recordings) {
    const rec = recordings.find((t) => time >= Date.parse(t.startedAt) && time <= Date.parse(t.startedAt) + t.info.duration * 1000);
    if (!rec) return null;
    const at = (time - Date.parse(rec.startedAt)) / 1000;
    const match = this.timelines.matchesOf(rec).findLast((m) => m.from <= at);
    const near = match && at - match.to <= AFTER_MATCH_MS / 1000;
    return { name: rec.name, at, match: near ? { from: match.from, me: match.me, opp: match.opp, kind: match.kind, over: at > match.to } : null };
  }

  view(day) {
    const times = this.load(day);
    if (!times.length) return [];
    const samples = this.loadLog.load(day);
    const recordings = this.timelines.all();
    return times.map((time) => ({ time, load: compare(samples, time - BEFORE_MS, time), place: this.place(time, recordings) }));
  }
}
