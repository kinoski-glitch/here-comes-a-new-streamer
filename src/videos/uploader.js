// 録画を YouTube に投稿する。1度に1本、少しずつ送り、止まっても続きから送る。
// 配信中・録画中・SF6 が動いているあいだは、回線を取り合わないように止まって待つ。
import fs from 'node:fs';
import path from 'node:path';
import { checkText } from './draft.js';
import { probeVideo, runFfmpeg } from '../game/scenes/health.js';
import { detectGame } from '../game/detect.js';
import { HttpError, sleep } from '../util/http.js';
import { createLogger } from '../util/log.js';
import { randomId } from '../util/text.js';

const log = createLogger('YouTube への投稿');
const SF6 = 'StreetFighter6.exe';
export const PRIVACY = ['unlisted', 'private', 'public'];
const PART = 8 * 1024 * 1024; // 1回に送る量(256KB の倍数でないと受けつけられない)
const MAX_SIZE = 256 * 1024 ** 3;
const MAX_SECONDS = 12 * 3600;
const LONG_SECONDS = 15 * 60; // これより長い動画は、電話番号の確認がすんだチャンネルだけ
const SPEED_MS = 60000; // 残り時間は、この長さの速さから出す
const CHECK_DAYS = 3; // YouTube の処理が終わったかを、何日まで確かめるか
// YouTube の公式の対応表にある形式。ほか(MKV など)は、送る前に MP4 に入れ替える
const TYPES = { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.avi': 'video/x-msvideo', '.flv': 'video/x-flv' };

const FAILED = {
  codec: '映像の形式に対応していませんでした', conversion: '変換できませんでした', emptyFile: '中身が空でした', invalidFile: '動画として読めませんでした',
  tooSmall: '小さすぎました', uploadAborted: '投稿が途中で止まりました', copyright: '著作権の決まりで断られました', claim: '権利者の申し立てで断られました',
  duplicate: '同じ動画がもうあります', length: '長すぎます(電話番号の確認が要ります: youtube.com/verify)', inappropriate: 'コミュニティの決まりで断られました', termsOfUse: '利用規約で断られました',
};

// 映像と音はそのままで、入れ物だけを MP4 に替える
export const toMp4 = (ffmpegPath, input, output, { signal } = {}) =>
  runFfmpeg(ffmpegPath, ['-i', input, '-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy', '-map_metadata', '-1', '-f', 'mp4', output], { signal });

const RETRY = new Set([408, 429, 500, 502, 503, 504]);
const canRetry = (err) => err instanceof HttpError && (!err.status || RETRY.has(err.status)); // 番号がないのは、つながらなかったとき
const expired = (err) => err instanceof HttpError && (err.status === 404 || err.status === 410);

export class Uploader {
  constructor({ config, bus, youtube, store, tmpDir, findGame = () => detectGame([]), tools = {}, timing = {} }) {
    Object.assign(this, { config, bus, youtube, store, tmpDir, findGame });
    this.tools = { probeVideo, toMp4, freeBytes: (dir) => { const s = fs.statfsSync(dir); return s.bavail * s.bsize; }, ...tools };
    this.timing = { quietMs: 20000, retryMs: 5000, retryMaxMs: 5 * 60000, retries: 40, checkMs: 2 * 60000, ...timing };
    this.job = null; // いま送っているもの
    this.running = Promise.resolve();
    this.checkTimer = null;
    this.looked = { at: -Infinity, playing: false };
  }

  // 終わっていない投稿(1本だけ)
  get open() {
    return this.store.data.uploads.find((u) => u.state !== 'done') || null;
  }

  // このツールを起動したとき。送りかけがあれば続きから送り、いらなくなった一時ファイルを消す
  resumeSaved() {
    const { open } = this;
    let names = [];
    try {
      names = fs.readdirSync(this.tmpDir);
    } catch {
      // まだ1度も使っていない
    }
    for (const n of names) if (/^upload-[\w-]+\.mp4$/.test(n) && n !== path.basename(this.tmpFile(open || {}))) fs.rmSync(path.join(this.tmpDir, n), { force: true });
    if (open?.state === 'sending') this.kick();
    this.watch();
  }

  tmpFile(entry) {
    return path.join(this.tmpDir, `upload-${entry.id}.mp4`);
  }

  // ---- パネルからの操作 ----
  async start({ file, title, description, privacy, promotion = false, again = false }) {
    if (!this.youtube.isLoggedIn()) throw new Error('YouTube にログインしていません。「ログイン・連携」でログインしてください');
    if (!PRIVACY.includes(privacy)) throw new Error('公開のしかたを選んでください');
    const text = checkText({ title, description });
    this.refuseIfOpen();
    if (!again && this.store.uploadOf(file)) throw new Error('この録画は、もう投稿してあります');
    const { size } = fs.statSync(file);
    const { duration } = await this.tools.probeVideo(this.config.settings.analysis.ffprobePath, file);
    if (size > MAX_SIZE || duration > MAX_SECONDS) throw new Error('YouTube に送れるのは、12時間・256GB までです');
    if (duration > LONG_SECONDS) {
      const long = await this.youtube.longUploads();
      if (long === 'eligible') throw new Error('15分より長い動画を送るには、YouTube で電話番号の確認が要ります。https://www.youtube.com/verify で確認してから、もう一度押してください');
      if (long === 'disallowed') throw new Error('このチャンネルは、YouTube に15分より長い動画を止められています。YouTube Studio の「設定 → チャンネル → 機能の利用資格」で確かめてください');
    }
    this.refuseIfOpen(); // 調べているあいだに、もう1度押されたとき
    const entry = { id: randomId(6), file, name: path.basename(file), size, ...text, privacy, promotion: Boolean(promotion), state: 'sending', startedAt: new Date().toISOString(), sent: 0, total: null };
    this.config.setSecret('youtubeUploadUrl', '');
    this.store.data.uploads.push(entry);
    this.store.save();
    log.info(`投稿を始めました(${entry.name})`);
    this.kick();
    return { id: entry.id };
  }

  refuseIfOpen() {
    if (this.open) throw new Error('終わっていない投稿があります。先にそれを終わらせるか、取り消してください');
  }

  need() {
    if (!this.open) throw new Error('送りかけの投稿はありません');
    return this.open;
  }

  stop() {
    Object.assign(this.need(), { state: 'stopped', error: null });
    this.job?.ctrl.abort();
    this.store.save();
    this.publish();
    return { ok: true };
  }

  async resume() {
    const entry = this.need();
    if (entry.state === 'sending') return { ok: true };
    await this.running; // 止めたばかりなら、終わるのを待つ
    if (this.open !== entry) throw new Error('送りかけの投稿はありません');
    Object.assign(entry, { state: 'sending', error: null });
    this.store.save();
    this.kick();
    return { ok: true };
  }

  async cancel() {
    const entry = this.need();
    entry.state = 'stopped';
    this.job?.ctrl.abort();
    await this.running;
    if (entry.state === 'done') throw new Error('ちょうど送り終わったので、取り消せませんでした。いらないときは YouTube Studio で消してください');
    this.store.data.uploads = this.store.data.uploads.filter((u) => u !== entry);
    this.store.save();
    this.config.setSecret('youtubeUploadUrl', '');
    fs.rmSync(this.tmpFile(entry), { force: true });
    log.info(`投稿を取り消しました(${entry.name})`);
    this.publish();
    return { ok: true };
  }

  // このツールを閉じるとき。送りかけは、次に起動したときに続きから送る
  close() {
    this.job?.ctrl.abort();
    clearInterval(this.checkTimer);
    this.checkTimer = null;
    return this.running;
  }

  // ---- 送る ----
  kick() {
    if (this.job) return;
    const entry = this.open;
    const ctrl = new AbortController();
    this.job = { ctrl, message: '準備しています', waiting: '', marks: [], ratio: null };
    this.publish();
    this.running = this.run(entry, ctrl.signal)
      .then((videoId) => {
        Object.assign(entry, { state: 'done', videoId, url: `https://youtu.be/${videoId}`, doneAt: new Date().toISOString(), sent: entry.total, error: null, check: { state: 'processing', at: new Date().toISOString() } });
        this.config.setSecret('youtubeUploadUrl', '');
        fs.rmSync(this.tmpFile(entry), { force: true });
        log.info(`YouTube に送り終わりました(${entry.name})。YouTube 側の処理を待っています`);
      })
      .catch((err) => {
        if (ctrl.signal.aborted) return; // 止めた・取り消した・このツールを閉じた
        Object.assign(entry, { state: 'error', error: err.message });
        log.warn('YouTube への投稿が止まりました', err.message);
      })
      .finally(() => {
        this.job = null;
        this.store.save();
        this.publish();
        this.watch();
      });
  }

  say(patch) {
    if (!this.job) return;
    Object.assign(this.job, patch);
    this.publish();
  }

  // 送ってはいけない理由。なければ空の文字
  async busy() {
    const { streaming, recording } = this.bus.state;
    if (streaming) return '配信が終わると続けます';
    if (recording) return '録画が終わると続けます';
    if (Date.now() - this.looked.at >= this.timing.quietMs) {
      const game = await this.findGame().catch(() => null);
      this.looked = { at: Date.now(), playing: game?.exe === SF6 };
    }
    return this.looked.playing ? 'SF6 を閉じると続けます' : '';
  }

  async quiet(signal) {
    for (;;) {
      if (signal.aborted) throw new Error('中止しました');
      const waiting = await this.busy();
      if (waiting !== this.job.waiting) this.say({ waiting, marks: [] });
      if (!waiting) return;
      await sleep(this.timing.quietMs, signal);
    }
  }

  // 送るファイルを用意する。YouTube の対応表にない形式は、MP4 に入れ替える
  async source(entry, signal) {
    let st;
    try {
      st = fs.statSync(entry.file);
    } catch {
      throw new Error('録画のファイルが見つかりません');
    }
    if (st.size !== entry.size) throw new Error('録画のファイルが、投稿を始めたときと変わっています。取り消して、やり直してください');
    const type = TYPES[path.extname(entry.file).toLowerCase()];
    if (type) return { file: entry.file, size: st.size, type };
    const output = this.tmpFile(entry);
    if (entry.mp4Size && fs.statSync(output, { throwIfNoEntry: false })?.size === entry.mp4Size) return { file: output, size: entry.mp4Size, type: 'video/mp4' };

    this.config.setSecret('youtubeUploadUrl', ''); // 作り直すと中身が少し変わるかもしれないので、初めから送る
    fs.mkdirSync(this.tmpDir, { recursive: true });
    fs.rmSync(output, { force: true });
    if (this.tools.freeBytes(this.tmpDir) < entry.size * 1.05 + 1024 ** 3) throw new Error(`MP4 に入れ替えるための空きが足りません。このツールのあるドライブに、${Math.ceil((entry.size * 1.05) / 1024 ** 3) + 1}GB の空きを作ってください`);
    for (;;) {
      await this.quiet(signal);
      const paused = new AbortController();
      const timer = setInterval(async () => {
        const made = fs.statSync(output, { throwIfNoEntry: false })?.size || 0;
        this.say({ message: 'MP4 に入れ替えています(画質はそのまま)', ratio: Math.min(0.99, made / entry.size) });
        if (await this.busy()) paused.abort();
      }, Math.min(2000, this.timing.quietMs));
      try {
        await this.tools.toMp4(this.config.settings.analysis.ffmpegPath, entry.file, output, { signal: AbortSignal.any([signal, paused.signal]) });
        break;
      } catch (err) {
        fs.rmSync(output, { force: true });
        if (signal.aborted || !paused.signal.aborted) throw err;
      } finally {
        clearInterval(timer);
      }
    }
    entry.mp4Size = fs.statSync(output).size;
    this.store.save();
    return { file: output, size: entry.mp4Size, type: 'video/mp4' };
  }

  async run(entry, signal) {
    const { file, size, type } = await this.source(entry, signal);
    entry.total = size;
    let url = this.config.getSecret('youtubeUploadUrl');
    let next = url ? null : 0; // 次に送る所。null は、どこまで届いたかを YouTube に聞く
    let whole = Boolean(entry.total) && entry.sent + PART >= entry.total; // 最後の分まで送ったか
    let fails = 0;
    let restarts = 0;
    let savedAt = Date.now();
    const handle = await fs.promises.open(file, 'r');
    try {
      for (;;) {
        await this.quiet(signal);
        try {
          if (!url) {
            url = await this.youtube.startUpload({ size, type, title: entry.title, description: entry.description, privacy: entry.privacy, promotion: entry.promotion, signal });
            this.config.setSecret('youtubeUploadUrl', url);
            next = 0;
          }
          let data = null;
          if (next !== null && next < size) {
            data = Buffer.alloc(Math.min(PART, size - next));
            await handle.read(data, 0, data.length, next);
            whole ||= next + data.length === size;
          }
          const r = await this.youtube.sendPart(url, { data, from: next ?? 0, size, type, signal });
          if (r.videoId) return r.videoId;
          if (next !== null && r.next <= next) throw new HttpError('YouTube に届いた量が増えません');
          fails = 0;
          next = r.next;
          entry.sent = next;
          const now = Date.now();
          const marks = [...this.job.marks.filter((m) => now - m.at < SPEED_MS), { at: now, sent: next }];
          this.say({ message: 'YouTube に送っています', ratio: next / size, marks });
          if (now - savedAt > 10000) {
            savedAt = now;
            this.store.save();
          }
        } catch (err) {
          if (signal.aborted) throw err;
          if (url && expired(err)) {
            if (whole) throw new Error('送り終わるところで返事がなくなりました。投稿できているかもしれないので、先に YouTube Studio で確かめてください。なければ、取り消してからやり直してください');
            if (++restarts > 3) throw new Error('YouTube の送り先が何度も期限切れになりました。時間をおいて「続きから送る」を押してください');
            log.warn('送り先の期限が切れたので、初めから送り直します');
            this.config.setSecret('youtubeUploadUrl', '');
            url = '';
            entry.sent = 0;
            whole = false;
            continue;
          }
          if (!canRetry(err) || ++fails > this.timing.retries) throw err;
          if (url) next = null;
          const wait = Math.min(this.timing.retryMaxMs, this.timing.retryMs * 2 ** (fails - 1));
          this.say({ message: `YouTube につながりません。${Math.max(1, Math.round(wait / 1000))}秒後にやり直します`, marks: [] });
          await sleep(wait, signal);
        }
      }
    } finally {
      await handle.close();
    }
  }

  // ---- 送ったあと、YouTube の処理が終わったか ----
  pending() {
    return this.store.data.uploads.filter((u) => u.state === 'done' && u.check.state === 'processing' && Date.now() - Date.parse(u.doneAt) < CHECK_DAYS * 86400000);
  }

  watch() {
    if (!this.pending().length) {
      clearInterval(this.checkTimer);
      this.checkTimer = null;
      return;
    }
    this.checkTimer ??= setInterval(async () => {
      for (const u of this.pending()) await this.check(u).catch((err) => log.warn('投稿した動画の様子を確かめられませんでした', err.message));
      this.watch();
    }, this.timing.checkMs);
    this.checkTimer.unref?.();
  }

  async check(entry) {
    const was = entry.check.state;
    const s = await this.youtube.videoStatus(entry.videoId);
    const at = new Date().toISOString();
    const fresh = Date.now() - Date.parse(entry.doneAt) < 10 * 60000; // 送ってすぐは、まだ一覧に出ないことがある
    if (!s || s.upload === 'deleted') entry.check = { state: fresh && was === 'processing' ? 'processing' : 'missing', at };
    else if (s.upload === 'processed') entry.check = { state: 'ok', at, privacy: s.privacy };
    else if (s.upload === 'failed' || s.upload === 'rejected') entry.check = { state: 'failed', at, reason: FAILED[s.reason] || s.reason || '理由は書かれていません' };
    else entry.check = { state: 'processing', at, privacy: s.privacy };
    this.store.save();
    if (entry.check.state !== was) {
      if (entry.check.state === 'ok') log.info(`YouTube に投稿できました(${entry.name})`);
      else log.warn(`投稿した動画の様子が変わりました(${entry.name}): ${entry.check.reason || entry.check.state}`);
      this.publish();
    }
    return entry.check;
  }

  // ---- パネルに出す形 ----
  view() {
    const { open, job } = this;
    if (!open) return null;
    const [first, last] = [job?.marks[0], job?.marks.at(-1)];
    const speed = first && last.at - first.at > 3000 ? (last.sent - first.sent) / ((last.at - first.at) / 1000) : null; // 1秒に送った量
    const { id, name, title, privacy, state, error = null, sent, total } = open;
    return { id, name, title, privacy, state, error, sent, total, message: job?.message || '', waiting: job?.waiting || '', ratio: job?.ratio ?? (total ? sent / total : 0), speed, leftSec: speed ? Math.round((total - last.sent) / speed) : null };
  }

  publish() {
    this.bus.publish('videos', { job: this.view() });
  }
}
