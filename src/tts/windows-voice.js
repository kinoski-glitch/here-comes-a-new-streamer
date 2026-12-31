// Windows に入っている声(追加で入れるものはない)。windows-voice.ps1 を1つ動かしておき、1行ずつ頼む
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./windows-voice.ps1', import.meta.url));
const run = () => spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
const NO_VOICE = 'Windows に日本語の声が入っていません。Windows の「設定」→「時刻と言語」→「音声認識」の「音声の管理」で、日本語を足してください';

export class WindowsVoice {
  constructor({ start = run, platform = process.platform, waitMs = 20000 } = {}) {
    Object.assign(this, { startImpl: start, platform, waitMs });
    this.waiting = new Map();
    this.next = 1;
  }

  open() {
    if (this.child) return;
    const child = (this.child = this.startImpl());
    const gone = () => {
      if (this.child !== child) return;
      this.child = null;
      for (const w of this.waiting.values()) w.reject(new Error('Windows の声のしくみが止まりました'));
      this.waiting.clear();
    };
    child.on('error', gone);
    child.on('exit', gone);
    child.stdin.on('error', () => {});
    createInterface({ input: child.stdout }).on('line', (line) => {
      let r;
      try {
        r = JSON.parse(line);
      } catch {
        return;
      }
      const w = this.waiting.get(r.id);
      this.waiting.delete(r.id);
      if (r.error) w?.reject(new Error(r.error === 'no-japanese-voice' ? NO_VOICE : r.error));
      else w?.resolve(r);
    });
  }

  ask(q) {
    if (this.platform !== 'win32') return Promise.reject(new Error('Windows の声は、Windows でだけ使えます'));
    this.open();
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error('Windows の声から返事がありません'));
        this.close(); // 次は新しく始める
      }, this.waitMs);
      const end = (fn) => (v) => {
        clearTimeout(t);
        fn(v);
      };
      this.waiting.set(id, { resolve: end(resolve), reject: end(reject) });
      this.child.stdin.write(`${JSON.stringify({ id, ...q })}\n`);
    });
  }

  // 日本語の声だけ
  async speakers() {
    const { voices } = await this.ask({ do: 'voices' });
    return [voices].flat().filter((v) => /^ja/i.test(v?.lang || '')).map((v) => ({ name: v.name }));
  }

  async version() {
    if (!(await this.speakers()).length) throw new Error(NO_VOICE);
    return 'Windows';
  }

  async synthesize(text, { windowsVoice = '', speed = 1, volume = 1 } = {}) {
    const num = (v, lo, hi) => Math.min(hi, Math.max(lo, Number.isFinite(Number(v)) ? Number(v) : 1));
    const { wav } = await this.ask({ do: 'speak', voice: windowsVoice, rate: num(speed, 0.5, 3), volume: num(volume, 0, 1), text });
    return Buffer.from(wav, 'base64');
  }

  close() {
    const c = this.child;
    this.child = null;
    for (const w of this.waiting.values()) w.reject(new Error('Windows の声を終えました'));
    this.waiting.clear();
    c?.kill();
  }
}
