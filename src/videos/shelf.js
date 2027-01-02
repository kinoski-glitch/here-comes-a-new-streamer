// 録画と場面の動画の一覧と、消し方。
// 出すのはこのツールと関係のある録画だけ。同じフォルダにあるほかの動画は、出さないし、消せない。
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { voiceCredit } from '../tts/voices.js';
import { makeDraft } from './draft.js';
import { planCut } from './cut.js';
import { binInfo, putInBin } from './trash.js';
import { VERSION, startFromName } from '../game/scenes/timeline.js';
import { createLogger } from '../util/log.js';
import { isOwnRecording } from '../studio/mp4.js';

const log = createLogger('動画の整理');
const TICKET_MS = 6 * 3600000; // 中身を見るための札の期限
const TICKETS = 20;

// Windows のエクスプローラーで、そのファイルを選んだ状態にして開く
function showInFolder(file) {
  if (process.platform !== 'win32') throw new Error('この機能は Windows だけで使えます');
  execFile('explorer.exe', [`/select,"${path.win32.normalize(file)}"`], { windowsVerbatimArguments: true }, () => {}); // うまくいっても、終わりの番号は 0 にならない
}

export class Shelf {
  constructor({ config, bus, sessions, timelines, scenes, analyzer, youtube, store, uploader, editor, voice, recordDirs = async () => [], recordingNow = () => null, trash = { binInfo, putInBin }, show = showInFolder }) {
    Object.assign(this, { config, bus, sessions, timelines, scenes, analyzer, youtube, store, uploader, editor, voice, recordDirs, recordingNow, trash, show });
    this.removing = false;
    this.tickets = new Map(); // 札 -> { file, until }
  }

  // 配信ソフトから「録画が終わった」と知らせが来たとき
  onRecorded(file) {
    this.store.addRecording(file);
    this.bus.publish('videos', { changed: true });
  }

  // ---- 一覧 ----
  async recordings() {
    const timelines = this.timelines.all();
    const read = (name, size) => timelines.find((t) => t.name === name && t.size === size) || null;
    const sessionOf = new Map(this.sessions.recent(1000).flatMap((s) => (s.recordings || []).map((f) => [f, s])));
    const known = new Set([...this.store.data.recordings, ...sessionOf.keys()]);
    const files = [];
    for (const dir of await this.recordDirs()) {
      try {
        files.push(...fs.readdirSync(dir).map((n) => path.join(dir, n)));
      } catch {
        // 録画フォルダが読めなくても続ける
      }
    }
    const out = [];
    const seen = new Set();
    for (const file of [...known, ...files]) {
      const key = path.normalize(file).toLowerCase();
      const st = fs.statSync(file, { throwIfNoEntry: false });
      if (seen.has(key) || !st?.isFile()) continue;
      const timeline = read(path.basename(file), st.size);
      if (!known.has(file) && !timeline && (file === this.recordingNow() || !isOwnRecording(file))) continue; // このツールと関係のない動画と、録画の途中のもの
      seen.add(key);
      out.push({ file, name: path.basename(file), size: st.size, startedAt: timeline?.startedAt || new Date(startFromName(file) ?? st.mtimeMs).toISOString(), session: sessionOf.get(file) || null, timeline });
    }
    return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  // 待ち時間を切って作った動画(消したものは出さない)
  edits() {
    return this.store.data.edits.filter((e) => fs.existsSync(e.file)).sort((a, b) => b.madeAt.localeCompare(a.madeAt));
  }

  async findAny(file) {
    return this.edits().find((e) => e.file === file) || this.find(file);
  }

  async find(file) {
    const hit = (await this.recordings()).find((r) => r.file === file);
    if (!hit) throw new Error('その録画は一覧にありません。一覧を読み直してください');
    return hit;
  }

  async view() {
    const analyzed = new Set(this.analyzer.listResults().map((r) => r.file));
    const runs = this.scenes.all();
    const recordings = await this.recordings();
    return {
      login: { ok: this.youtube.isLoggedIn(), channel: this.config.settings.youtube.channelTitle },
      job: this.uploader.view(),
      edit: this.editor.view(),
      edits: this.edits().map((e) => ({ file: e.file, name: e.name, size: e.size, startedAt: e.startedAt, length: e.length, was: e.was, matches: e.matches.length, names: e.names ?? null, check: Boolean(e.check && fs.existsSync(e.check)), posted: this.store.isPosted(e.file), upload: this.uploadView(this.store.uploadOf(e.file)), using: this.using(e.file) })),
      recordings: recordings.map((r) => ({
        file: r.file, name: r.name, size: r.size, startedAt: r.startedAt,
        matches: r.timeline ? r.timeline.matches.length : null,
        old: Boolean(r.timeline) && r.timeline.version !== VERSION,
        scenes: runs.find((x) => x.name === r.name)?.scenes.length ?? null,
        analyzed: analyzed.has(r.name),
        upload: this.uploadView(this.store.uploadOf(r.file)),
        using: this.using(r.file),
        keep: this.store.isKept(r.file),
        posted: this.store.isPosted(r.file),
      })),
      scenes: runs.map((r) => ({ id: r.id, name: r.name, startedAt: r.startedAt, count: r.scenes.length, asked: r.scenes.filter((s) => s.ask?.state === 'done').length, ...this.scenes.videos(r.id) }))
        .filter((r) => r.files.length).map(({ files, ...r }) => ({ ...r, videos: files.length })).sort((a, b) => b.startedAt.localeCompare(a.startedAt)),
      uploads: this.store.data.uploads.filter((u) => u.state === 'done').map((u) => ({ ...this.uploadView(u), name: u.name, title: u.title, kept: fs.existsSync(u.file) })).reverse(),
    };
  }

  uploadView(u) {
    return u && { state: u.state, url: u.url || null, privacy: u.privacy, doneAt: u.doneAt || null, check: u.check || null };
  }

  // 使っている最中なら、その理由
  using(file) {
    if (this.uploader.open?.file === file) return 'YouTube への投稿が終わっていません';
    if (this.editor.job?.file === file) return '待ち時間を切った動画を作っているところです';
    if (this.analyzer.job?.file === file) return '分析しているところです';
    if (this.scenes.job?.file === file) return '負けた場面を探しているところです';
    if (this.scenes.queue.includes(file)) return '負けた場面を探す順番を待っています';
    return this.writing(file) ? '録画しているところです' : null;
  }

  // 消してはいけないなら、その理由
  locked(file) {
    return this.store.isKept(file) ? '「残す」の印が付いています' : this.using(file);
  }

  async keep(file, on) {
    await this.find(file);
    this.store.setKeep(file, on);
    this.bus.publish('videos', { changed: true });
    return { ok: true };
  }

  // 自分で投稿したという印。本当に投稿できたかは、このツールにはわからない
  async posted(file, on) {
    await this.findAny(file);
    this.store.setPosted(file, on);
    this.bus.publish('videos', { changed: true });
    return { ok: true };
  }

  // いま書いている最中の録画か
  writing(file) {
    if (file === this.recordingNow()) return true;
    const { recording, lastRecording } = this.bus.state;
    const st = fs.statSync(file, { throwIfNoEntry: false });
    return Boolean(recording && file !== lastRecording && st && Date.now() - st.mtimeMs < 60000);
  }

  // ---- 投稿の下書き ----
  async draft(file, { results = true } = {}) {
    const edit = this.edits().find((e) => e.file === file);
    const { timeline = null, session, startedAt } = edit ? { ...edit, session: (await this.recordings()).find((r) => r.name === edit.source)?.session } : await this.find(file);
    const { settings } = this.config;
    const matches = edit?.matches || (timeline ? this.timelines.matchesOf(timeline) : null);
    return makeDraft({
      template: settings.youtube.titleTemplate,
      title: session?.title || (settings.guide.use === 'record' ? '' : settings.stream.title), // 録画だけの人には、題名を聞いていない
      game: session?.game?.name || (matches ? 'スト6' : ''),
      startedAt,
      matches,
      results,
      voice: voiceCredit(settings.tts),
      hashtags: settings.guide.sf6 || matches ? settings.analysis.hashtags : '',
    });
  }

  async upload({ file, ...rest }) {
    await this.findAny(file);
    if (this.writing(file)) throw new Error('この録画は、まだ録画の途中です');
    return this.uploader.start({ file, ...rest });
  }

  // ---- 待ち時間を切った動画 ----
  async plan(file, noVoice) {
    const { timeline, name, startedAt } = await this.find(file);
    if (!timeline) throw new Error('この録画は、まだ試合に分けていません。先に「録画の分析」の「試合を読むだけ」(無料)を押してください');
    const { duration } = timeline.info;
    const started = Date.parse(startedAt);
    const rows = this.voice.load(started, started + duration * 1000).map((r) => ({ at: (r.time - started) / 1000, mic: r.mic, call: r.call, tts: r.tts }));
    return { rec: { file, name, startedAt, place: timeline.place, info: timeline.info }, plan: planCut({ duration, matches: this.timelines.matchesOf(timeline), rows, noVoice }) };
  }

  async preview(file, noVoice = false) {
    const { rec, plan } = await this.plan(file, noVoice);
    return { was: rec.info.duration, length: plan.length, matches: plan.matches.length, cuts: plan.keep.length, voiceSec: plan.voiceSec, unknownSec: plan.unknownSec, noisy: plan.noisy };
  }

  async edit(file, noVoice = false) {
    const { rec, plan } = await this.plan(file, noVoice);
    if (this.writing(file)) throw new Error('この録画は、まだ録画の途中です');
    if (rec.info.duration - plan.length < 1) throw new Error('切れる所がありません');
    return this.editor.start(rec, plan);
  }

  // 相手の名前などを隠した所を確かめる絵(できた動画の横に置いたもの)
  checkImage(file) {
    const e = this.edits().find((x) => x.file === file);
    if (!e?.check || !fs.existsSync(e.check)) throw new Error('この動画には、隠した所を確かめる絵がありません');
    return e.check;
  }

  async openFolder(file) {
    this.show((await this.findAny(file)).file);
    return { ok: true };
  }

  // ---- 中身を見る ----
  // 場面の動画の、見る順番と名前
  sceneList(id) {
    const run = this.scenes.load(id);
    if (!run) throw new Error('その場面の動画は一覧にありません。一覧を読み直してください');
    const files = new Map(this.scenes.videos(id).files.map((f) => [path.parse(f).name, f]));
    const label = (x, what) => `${x.match}試合目・ラウンド${x.round} ${what}`;
    return [...(run.rounds || []).map((r) => ({ ...r, label: label(r, '全体') })), ...run.scenes.map((s) => ({ ...s, label: label(s, `体力 ${s.before}% → ${s.after}%`) }))]
      .filter((x) => files.has(x.id))
      .sort((a, b) => a.match - b.match || a.round - b.round || a.from - b.from)
      .map((x) => ({ file: files.get(x.id), label: x.label }));
  }

  // その1本だけを見られる札を渡す。場面の動画は index 本目
  async watch({ kind, id, index = 0 }) {
    let file;
    let more = {};
    if (kind === 'scenes') {
      const list = this.sceneList(id);
      if (!list[index]) throw new Error('見られる場面の動画がありません');
      ({ file } = list[index]);
      more = { index, count: list.length, label: list[index].label };
    } else {
      ({ file } = kind === 'edit' ? this.edits().find((e) => e.file === id) || {} : await this.find(id));
      if (!file) throw new Error('その動画は一覧にありません。一覧を読み直してください');
      if (this.writing(file)) throw new Error('この録画は、まだ録画の途中です。終わると見られます');
    }
    const now = Date.now();
    for (const [t, x] of this.tickets) if (x.until < now) this.tickets.delete(t);
    while (this.tickets.size >= TICKETS) this.tickets.delete(this.tickets.keys().next().value);
    const ticket = randomBytes(24).toString('base64url');
    this.tickets.set(ticket, { file, until: now + TICKET_MS });
    return { ticket, ...more };
  }

  // 札のファイル。期限切れや知らない札なら null
  watching(ticket) {
    const x = this.tickets.get(ticket);
    return x && x.until >= Date.now() ? x.file : null;
  }

  // ---- 消す ----
  // items: [{ kind: 'recording' か 'edit', id: 場所 } か { kind: 'scenes', id: 録画の番号 }]
  async pick(items) {
    if (!Array.isArray(items) || !items.length || items.length > 200) throw new Error('消すものを選んでください');
    const recordings = await this.recordings();
    return items.map(({ kind, id }) => {
      if (kind === 'recording') {
        const r = recordings.find((x) => x.file === id);
        if (!r) throw new Error('その録画は一覧にありません。一覧を読み直してください');
        return { kind, id, name: r.name, size: r.size, target: r.file, using: this.locked(r.file), upload: this.store.uploadOf(r.file) };
      }
      if (kind === 'edit') {
        const e = this.edits().find((x) => x.file === id);
        if (!e) throw new Error('その動画は一覧にありません。一覧を読み直してください');
        return { kind, id, name: e.name, size: e.size, target: e.file, using: this.using(e.file), upload: this.store.uploadOf(e.file) };
      }
      const run = kind === 'scenes' && this.scenes.load(id);
      if (!run) throw new Error('その場面の動画は一覧にありません。一覧を読み直してください');
      return { kind, id, name: run.name, size: this.scenes.videos(id).size, target: this.scenes.folder(id), using: this.scenes.using(id), upload: null };
    });
  }

  // 消す前の下調べ。投稿した動画が今もあるか、ごみ箱に入るかを、そのときに確かめる
  async inspect(items) {
    const list = await this.pick(items);
    const bins = new Map();
    for (const x of list) {
      const root = path.parse(x.target).root.toUpperCase();
      if (!bins.has(root)) bins.set(root, { root, ...(await this.trash.binInfo(x.target).catch(() => ({ max: null, used: null }))), adding: 0 });
      const bin = bins.get(root);
      x.fits = bin.max !== null && x.size <= bin.max;
      if (x.fits && !x.using) bin.adding += x.size;
      if (x.upload?.state === 'done') {
        // 前に確かめたあとで、YouTube から消されているかもしれない
        x.youtube = await this.uploader.check(x.upload).then((c) => ({ state: c.state, privacy: c.privacy, reason: c.reason }), () => ({ state: 'unknown' }));
      } else if (x.kind !== 'scenes') x.youtube = { state: this.store.isPosted(x.target) ? 'hand' : 'none' };
    }
    return {
      items: list.map(({ kind, id, name, size, using, fits, youtube }) => ({ kind, id, name, size, using, fits, youtube })),
      // pushes: 入れると、いま入っているものや先に入れたものが、あふれて完全に消えるかもしれない
      bins: [...bins.values()].map((b) => ({ ...b, pushes: b.max !== null && b.adding > 0 && (b.used || 0) + b.adding > b.max })),
    };
  }

  // forever: ごみ箱に入らないので完全に消してよいと、使う人が別に答えたものの id
  async remove(items, forever = []) {
    if (this.removing) throw new Error('いま消しているところです');
    this.removing = true;
    const done = [];
    const failed = [];
    try {
      for (const x of await this.pick(items)) {
        try {
          const using = x.kind === 'scenes' ? this.scenes.using(x.id) : this.locked(x.target);
          if (using) throw new Error(using);
          const { max } = await this.trash.binInfo(x.target);
          const fits = max !== null && x.size <= max;
          if (!fits && !forever.includes(x.id)) throw new Error('ごみ箱に入らない大きさなので、消しませんでした');
          const away = fits ? (p) => this.trash.putInBin(p) : (p) => fs.promises.rm(p, { recursive: true });
          if (x.kind === 'scenes') await this.scenes.clearVideos(x.id, away);
          else await away(x.target);
          // 隠した所を確かめる絵も、いっしょに片づける
          const check = x.kind === 'edit' && this.store.data.edits.find((e) => e.file === x.target)?.check;
          if (check && fs.existsSync(check)) await this.trash.putInBin(check).catch((err) => log.warn('確かめる絵を片づけられませんでした', err.message));
          log.info(`${fits ? 'ごみ箱に入れました' : '完全に消しました'}: ${x.name}${x.kind === 'scenes' ? ' の場面の動画' : ''}`);
          done.push({ id: x.id, name: x.name, size: x.size, bin: fits });
        } catch (err) {
          log.warn(`消せませんでした(${x.name})`, err.message);
          failed.push({ id: x.id, name: x.name, error: err.message });
        }
      }
    } finally {
      this.removing = false;
      this.bus.publish('videos', { changed: true });
    }
    return { done, failed };
  }
}
