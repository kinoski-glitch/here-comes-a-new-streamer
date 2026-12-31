// 記録(ログ)をファイルにも残す。落ちたあとでも、何が起きたかを見られるように。
// チャットの文と、書いた人の名前は、もとの記録にも書かないこと(privacy.md の約束)
import fs from 'node:fs';
import path from 'node:path';
import { logEvents, logLine } from './log.js';

const KEEP_DAYS = 14;
const MAX_BYTES = 5e6; // 1日分の上限。同じエラーがくり返し出ても、ディスクをうめないように
const NAME = /^\d{4}-\d{2}-\d{2}\.log$/;

const dayOf = (d) => [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');

// 鍵の文字がまぎれこんでいたら伏せる。短いものは、ふつうの言葉まで消してしまうので見ない
export const hideSecrets = (text, secrets) => secrets.filter((v) => typeof v === 'string' && v.length >= 6).reduce((t, v) => t.replaceAll(v, '(伏せました)'), text);

export class LogFile {
  constructor({ dir, secrets = () => [], maxBytes = MAX_BYTES, now = () => new Date() }) {
    Object.assign(this, { dir, secrets, maxBytes, now });
    this.day = null;
    this.size = 0;
    this.write = (entry, stack) => this.add(entry, stack);
  }

  start() {
    logEvents.on('log', this.write);
    return this;
  }

  close() {
    logEvents.off('log', this.write);
  }

  // 書けなくても、配信は止めない
  add(entry, stack) {
    try {
      const day = dayOf(this.now());
      if (day !== this.day) this.open(day);
      if (this.size > this.maxBytes) return;
      let line = `${hideSecrets(logLine(entry) + (stack ? `\n${stack}` : ''), this.secrets())}\n`;
      this.size += Buffer.byteLength(line);
      if (this.size > this.maxBytes) line += '(記録が多すぎるので、今日はここまで)\n';
      fs.appendFileSync(path.join(this.dir, `${day}.log`), line);
    } catch {
      // ディスクがいっぱいなど
    }
  }

  open(day) {
    fs.mkdirSync(this.dir, { recursive: true });
    this.day = day;
    this.size = fs.statSync(path.join(this.dir, `${day}.log`), { throwIfNoEntry: false })?.size || 0;
    const old = fs.readdirSync(this.dir).filter((n) => NAME.test(n) && n !== `${day}.log`).sort().slice(0, 1 - KEEP_DAYS);
    for (const n of old) fs.rmSync(path.join(this.dir, n), { force: true });
  }
}

const MANY = 20;
const MANY_MS = 60000;

// どこにも受け止められなかったエラー。配信中に落とさないよう、記録に残して動き続ける。
// 続けて何度も起きるときだけ、片づけて終わる(give)
export function guard({ log, give, now = () => Date.now() }) {
  let times = [];
  return (err) => {
    const e = err instanceof Error ? err : new Error(String(err));
    log.error('思わぬエラーが起きました。動き続けます', e);
    const t = now();
    times = [...times.filter((x) => t - x < MANY_MS), t];
    if (times.length !== MANY) return;
    log.error('思わぬエラーが続くので、録画を閉じて終わります');
    give();
  };
}
