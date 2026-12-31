// 入力表示の並びの記録。並びや技の割り当てを変えるたびに、時刻と絵を残す。
// 録画からボタンを読むときに、録画したときの並びで読むため。
import fs from 'node:fs';
import path from 'node:path';
import { drawing } from '../../public/shared/controller.js';
import { createLogger } from '../util/log.js';

const log = createLogger('入力表示の並び');
const KEEP = 500;

export class ControllerLog {
  // file が null なら、ファイルに残さず覚えておくだけ
  constructor(file = null) {
    this.file = file;
    this.list = []; // [{ at, art }] 古い順
    try {
      if (file) this.list = JSON.parse(fs.readFileSync(file, 'utf8')).filter((x) => Number.isFinite(x?.at) && Array.isArray(x.art?.parts));
    } catch (err) {
      if (err.code !== 'ENOENT') log.warn('並びの記録が読めないので、新しく作ります', err.message);
    }
  }

  // 今の設定を残す。絵が前と同じなら、何もしない
  note(controller, at = Date.now()) {
    const art = drawing(controller);
    if (JSON.stringify(this.list.at(-1)?.art) === JSON.stringify(art)) return;
    this.list = [...this.list, { at, art }].slice(-KEEP);
    if (!this.file) return;
    try {
      fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.list));
      fs.renameSync(`${this.file}.tmp`, this.file);
    } catch (err) {
      log.warn('並びの記録を残せませんでした', err.message);
    }
  }

  // その時刻の絵。記録より前なら undefined
  at(ms) {
    return this.list.findLast((x) => x.at <= ms)?.art;
  }
}
