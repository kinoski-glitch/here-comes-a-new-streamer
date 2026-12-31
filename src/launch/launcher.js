// 配信に使うソフトを順番に起動する: VOICEVOX のエンジン → アバター → 配信ソフト(Streamlabs か OBS)。
// 決まった秒数では待たず、前のソフトの用意ができたのを確かめてから次へ進む。
import { Voicevox } from '../tts/voicevox.js';
import { sleep } from '../util/http.js';
import { createLogger } from '../util/log.js';
import { checkExePath, windowsDeps } from './windows.js';

const log = createLogger('起動');

const AVATARS = {
  vseeface: { label: 'VSeeFace', exe: 'VSeeFace.exe', pathKey: 'vseefacePath' },
  vts: { label: 'VTube Studio', exe: 'VTube Studio.exe', pathKey: 'vtsPath' },
};
// 配信ソフト(設定 broadcast.software)
const SOFTWARE = {
  streamlabs: { label: 'Streamlabs', exe: 'Streamlabs OBS.exe', pathKey: 'streamlabsPath', hint: 'ログインやお知らせの画面が出ていたら、閉じてください' },
  obs: { label: 'OBS', exe: 'obs64.exe', pathKey: 'obsPath', find: 'findObs', except: 'obs-studio-node', hint: 'OBS の「ツール」→「WebSocket サーバー設定」で有効になっているか、パネルに入れたパスワードが合っているかを確かめてください' },
};

const TIMING = {
  pollMs: 700,
  engineMs: 90000,
  avatarMs: 90000,
  softwareMs: 120000,
  // 窓ができたのに操作の窓口が返事をしないとき、あとどれだけ待つか
  readyGraceMs: 30000,
};

const waiting = (s) => ({ id: s.id, label: s.label, status: 'pending', detail: '' });

export class Launcher {
  constructor({ config, bus, deps = {}, timing = {}, engineVersion, onEngineReady, softwareReady } = {}) {
    this.config = config;
    this.bus = bus;
    this.deps = { ...windowsDeps, ...deps };
    this.timing = { ...TIMING, ...timing };
    this.engineVersion = engineVersion || (() => new Voicevox({ baseUrl: this.config.settings.tts.engineUrl }).version());
    this.onEngineReady = onEngineReady || (() => {});
    this.softwareReady = softwareReady || (() => false);
    this.engine = null; // このツールが起動したエンジン { child, gpu, exited }
    this.closed = false;
    this.status = { running: false, result: null, steps: this.plan().map(waiting) };
  }

  // かんたん配信は、起動するソフトがない
  get noSoftware() {
    return this.config.settings.broadcast.software === 'studio';
  }

  get settings() {
    return this.config.settings.launch;
  }

  get usesVoicevox() {
    return this.config.settings.tts.engine === 'voicevox';
  }

  voicevoxStep() {
    return { id: 'voicevox', label: 'VOICEVOX(読み上げの声)', run: () => this.startEngine() };
  }

  // 用意ができているものは、結果を残す
  kept(step) {
    return this.status.steps.find((x) => x.label === step.label && ['ok', 'warn'].includes(x.status)) || waiting(step);
  }

  // 一覧の全部を見た結果。まだのものがあれば null
  resultOf(steps) {
    if (!steps.length || steps.some((s) => s.status === 'pending')) return null;
    return ['error', 'warn'].find((k) => steps.some((s) => s.status === k)) || 'ok';
  }

  // 設定から、起動するものを順番に並べる
  plan() {
    const s = this.settings;
    const steps = [];
    if (s.voicevox && this.usesVoicevox) steps.push(this.voicevoxStep());
    const avatar = Object.hasOwn(AVATARS, s.avatar) ? AVATARS[s.avatar] : null;
    if (avatar) steps.push({ id: 'avatar', label: avatar.label, run: () => this.startAvatar(avatar) });
    const software = this.config.settings.broadcast.software === 'obs' ? SOFTWARE.obs : SOFTWARE.streamlabs;
    if (s.streamlabs && !this.noSoftware) steps.push({ id: 'software', label: software.label, run: () => this.startSoftware(software) });
    return steps;
  }

  // 起動するもの(声の種類・アバター・配信ソフト)の設定が変わったら、一覧を作り直す
  refresh() {
    if (this.status.running) return;
    const steps = this.plan();
    if (steps.map((s) => s.label).join() === this.status.steps.map((s) => s.label).join()) return;
    const next = steps.map((s) => this.kept(s));
    this.status = { running: false, result: this.resultOf(next), steps: next };
    this.publish();
  }

  publish() {
    this.bus.publish('launch', this.status);
  }

  // only: 'voicevox' なら、VOICEVOX だけを起動する(「読み上げ」の画面から)
  async run({ only = null } = {}) {
    if (this.status.running) throw new Error('いま起動しているところです');
    if (this.deps.platform !== 'win32') throw new Error('まとめて起動は Windows でだけ使えます');
    const plan = this.plan();
    if (only && !this.usesVoicevox) throw new Error('先に「読み上げ」で VOICEVOX を選んでください');
    if (only && !plan.some((s) => s.id === only)) plan.unshift(this.voicevoxStep()); // 「まとめて起動」では外している人
    if (!plan.length) throw new Error('起動するものが選ばれていません。「起動の設定」で選んでください');
    this.status = { running: true, result: null, steps: plan.map((s) => (only && s.id !== only ? this.kept(s) : waiting(s))) };
    this.publish();
    let failed = false;
    try {
      for (const [i, step] of plan.entries()) {
        if (only && step.id !== only) continue;
        const view = this.status.steps[i];
        view.status = 'starting';
        view.detail = '用意ができるのを待っています';
        this.publish();
        try {
          const r = await step.run();
          view.status = r.warn ? 'warn' : 'ok';
          view.detail = r.detail;
          log[r.warn ? 'warn' : 'info'](`${step.label}: ${r.detail}`);
          this.publish();
        } catch (err) {
          view.status = 'error';
          view.detail = err.message;
          failed = true;
          log.error(`${step.label}: ${err.message}`);
          break; // 前のものが使えないまま次へ進まない
        }
      }
    } finally {
      this.status.running = false;
      this.status.result = failed ? 'error' : this.resultOf(this.status.steps);
      this.publish();
    }
    return this.status;
  }

  // check が true を返すまで待つ。待ちきれなければ false
  async waitUntil(check, ms) {
    const end = Date.now() + ms;
    while (!this.closed) {
      if (await check()) return true;
      if (Date.now() >= end) return false;
      await sleep(this.timing.pollMs);
    }
    throw new Error('このツールを終えたので、やめました');
  }

  async launch(file, args, options, label) {
    try {
      return await this.deps.startProgram(file, args, options);
    } catch (err) {
      // 場所には Windows のユーザー名が入るので、理由の記号だけを出す
      throw new Error(`${label}を起動できませんでした(${err.code || '理由は不明'})`);
    }
  }

  // ---- VOICEVOX ----
  async engineAnswers() {
    try {
      await this.engineVersion();
      return true;
    } catch {
      return false;
    }
  }

  async startEngine() {
    const s = this.settings;
    const gpu = Boolean(s.voicevoxGpu);
    const mode = gpu ? 'GPU' : 'CPU';
    let url;
    try {
      url = new URL(this.config.settings.tts.engineUrl);
    } catch {
      throw new Error('VOICEVOX の場所(「読み上げ」の画面)が正しくありません');
    }

    // GPU と CPU を切りかえたときは、このツールが起動したエンジンだけを入れかえる
    if (this.engine && !this.engine.exited && this.engine.gpu !== gpu) await this.stopEngine();

    if (await this.engineAnswers()) {
      this.onEngineReady();
      return { detail: this.engine && !this.engine.exited ? `起動ずみ(${mode})` : '起動ずみ(ほかで起動したものを使います)' };
    }
    if (!['127.0.0.1', 'localhost'].includes(url.hostname)) throw new Error('VOICEVOX の場所が、この PC ではありません。そちらの PC で起動してください');

    const found = s.voicevoxPath || this.deps.findVoicevoxEngine();
    if (!found) throw new Error('VOICEVOX のエンジンが見つかりません。VOICEVOX を一度起動すると入ることがあります');
    const file = checkExePath(found, 'run.exe', this.deps.exists);

    const args = gpu ? ['--use_gpu'] : [];
    if (url.port && url.port !== '50021') args.push('--port', url.port);
    // 前に起動したエンジンがまだ準備中なら、もう1つは起動せずに待つ
    if (!this.engine || this.engine.exited) {
      const child = await this.launch(file, args, { keep: false }, 'VOICEVOX のエンジン');
      const engine = { child, gpu, exited: false };
      child.once('exit', () => {
        engine.exited = true;
      });
      this.engine = engine;
    }
    const engine = this.engine;
    const ok = await this.waitUntil(async () => {
      if (engine.exited) throw new Error('VOICEVOX のエンジンが、起動の途中で終わってしまいました');
      return this.engineAnswers();
    }, this.timing.engineMs);
    if (!ok) throw new Error('VOICEVOX のエンジンが返事をしません。VOICEVOX のアプリを起動して、声が出るか確かめてください');
    this.onEngineReady();
    return { detail: `起動しました(${mode})` };
  }

  async stopEngine() {
    const engine = this.engine;
    this.engine = null;
    if (!engine || engine.exited) return;
    engine.child.kill();
    const end = Date.now() + 5000;
    while (!engine.exited && Date.now() < end) await sleep(50);
  }

  // ---- アバター ----
  async startAvatar({ label, exe, pathKey }) {
    const already = await this.deps.isRunning(exe);
    if (!already) {
      const file = checkExePath(this.settings[pathKey], exe, this.deps.exists);
      await this.launch(file, [], { keep: true }, label);
    }
    if (!(await this.waitUntil(() => this.deps.hasWindow(exe), this.timing.avatarMs))) throw new Error(`${label} の窓が出てきません`);
    return { detail: already ? '起動ずみ' : '起動しました' };
  }

  // ---- 配信ソフト ----
  async startSoftware({ label, exe, pathKey, find, except, hint }) {
    const already = await this.deps.isRunning(exe, { except });
    if (!already) {
      const file = checkExePath(this.settings[pathKey] || (find && this.deps[find]()) || '', exe, this.deps.exists);
      await this.launch(file, [], { keep: true }, label);
    }
    let windowAt = null;
    let connected = false;
    await this.waitUntil(async () => {
      connected = await this.softwareReady();
      if (connected) return true;
      if (windowAt === null && (await this.deps.hasWindow(exe, { except }))) windowAt = Date.now();
      return windowAt !== null && Date.now() - windowAt >= this.timing.readyGraceMs;
    }, this.timing.softwareMs);
    const did = already ? '起動ずみ' : '起動しました';
    if (connected) return { detail: did };
    if (windowAt === null) throw new Error(`${label} の窓が出てきません`);
    return { warn: true, detail: `${did}。ただし、このツールからの操作に返事がありません(${hint})。配信はできますが、マイクや離席のボタンは使えません` };
  }

  async close() {
    this.closed = true;
    await this.stopEngine();
  }
}
