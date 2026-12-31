// 配信の記録(いつ始めて、いつ終わって、どの録画ファイルか)。配信後の分析で使う。
import fs from 'node:fs';
import path from 'node:path';
import { randomId } from '../util/text.js';

const MAX_SESSIONS = 100;

export class Sessions {
  constructor(dataDir) {
    this.file = path.join(dataDir, 'sessions.json');
    this.list = [];
    try {
      this.list = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!Array.isArray(this.list)) this.list = [];
    } catch {
      this.list = [];
    }
    this.current = this.list.find((x) => !x.endedAt) || null;
  }

  save() {
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.list.slice(-MAX_SESSIONS), null, 2));
    fs.renameSync(tmp, this.file);
  }

  start(info) {
    if (this.current) this.end();
    this.current = { id: randomId(8), startedAt: new Date().toISOString(), endedAt: null, recordings: [], ...info };
    this.list.push(this.current);
    this.save();
    return this.current;
  }

  end(extra = {}) {
    if (!this.current) return null;
    Object.assign(this.current, { endedAt: new Date().toISOString() }, extra);
    const ended = this.current;
    this.current = null;
    this.save();
    return ended;
  }

  // 録画が終わったときの保存場所を、その配信に結びつける
  addRecording(filePath, id) {
    const target = this.get(id);
    if (!target) return;
    if (!target.recordings.includes(filePath)) target.recordings.push(filePath);
    this.save();
  }

  recent(n = 20) {
    return this.list.slice(-n).reverse();
  }

  get(id) {
    return this.list.find((x) => x.id === id) || null;
  }

  update(id, patch) {
    const s = this.get(id);
    if (!s) return null;
    Object.assign(s, patch);
    this.save();
    return s;
  }
}
