// Windows の OCR を、1つのプログラムを動かしたままにして順番に呼ぶ(毎回起動すると 0.5 秒かかるため)。
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';

const SCRIPT = path.join(import.meta.dirname, 'ocr.ps1');
const START_MS = 15000;
const READ_MS = 5000;

const startScript = () => spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });

export class Ocr {
  constructor({ start = startScript } = {}) {
    this.startImpl = start;
    this.child = null;
    this.waiting = []; // 返事を待っている順番
  }

  async open() {
    const child = this.startImpl();
    this.child = child;
    const lost = () => this.child === child && this.fail(new Error('Windows の OCR が止まりました'));
    child.once('error', lost);
    child.once('exit', lost);
    child.stdin.on('error', () => {});
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      if (this.child !== child) return;
      let msg = {};
      try {
        msg = JSON.parse(line);
      } catch {
        /* 形のくずれた返事は、読めなかったことにする */
      }
      this.waiting.shift()?.resolve(msg);
    });
    const hello = await this.wait(START_MS);
    if (!hello.ready) {
      this.close();
      throw new Error('Windows の OCR が使えません(「設定 → 時刻と言語 → 言語」で日本語の「光学式文字認識」を入れてください)');
    }
    return this;
  }

  wait(ms) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail(new Error('Windows の OCR から返事がありません')), ms);
      const end = (fn) => (v) => {
        clearTimeout(timer);
        fn(v);
      };
      this.waiting.push({ resolve: end(resolve), reject: end(reject) });
    });
  }

  async read({ w, h, data }) {
    if (!this.child) throw new Error('Windows の OCR が動いていません');
    const answer = this.wait(READ_MS);
    this.child.stdin.write(`${w} ${h} ${Buffer.from(data.buffer, data.byteOffset, data.length).toString('base64')}\n`);
    return (await answer).text || '';
  }

  fail(err) {
    const list = this.waiting;
    this.close();
    for (const x of list) x.reject(err);
  }

  close() {
    const child = this.child;
    this.child = null;
    this.waiting = [];
    child?.kill();
  }
}
