// かんたん配信: 配信ソフトなしで、このツールだけで配信・録画する。
// 映像を重ねて圧縮するのは「配信の画面」(public/studio)。ここは、それを開き、届いたものを送り、録画する。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { EventEmitter } from 'node:events';
import { APP, OLD_BASE, RECORD_FOLDER, STUDIO_SCENES } from '../names.js';
import { Mp4Writer } from './mp4.js';
import { Publisher } from './publisher.js';
import { parseRtmp } from './rtmp.js';
import { ASKED, appAudio, ask, listScreens, listWindows, minimize, openBrowser, openPage, padInput } from './windows.js';
import { createLogger } from '../util/log.js';

const log = createLogger('かんたん配信');

// 画質。数字は Twitch の上限(6000kbps)におさまるようにした
export const QUALITY = {
  '1080p60': { width: 1920, height: 1080, fps: 60, videoKbps: 6000, name: 'きれい(1080p・60コマ)' },
  '720p60': { width: 1280, height: 720, fps: 60, videoKbps: 4500, name: 'ふつう(720p・60コマ)' },
  '720p30': { width: 1280, height: 720, fps: 30, videoKbps: 3000, name: '軽い(720p・30コマ)' },
};
// Twitch の公式の一覧(https://ingest.twitch.tv/ingests)の「Default」。近い受け口に自動でつながる(2026-12-30 確認)
export const TWITCH_URL = 'rtmps://ingest.global-contribute.live-video.net/app';
// YouTube の受け口。鍵だけで、その人のチャンネルに届く(2026-12-30 確認)
export const YOUTUBE_URL = 'rtmps://a.rtmps.youtube.com:443/live2';

const SCENES = [
  { id: 'main', name: STUDIO_SCENES.sceneMain },
  { id: 'afk', name: STUDIO_SCENES.sceneAfk },
];
const SOUNDS = [
  { id: 'mic', name: 'マイク', mic: true },
  { id: 'game', name: 'ゲームの音', mic: false },
];
const TIMING = { lostMs: 10000, blurMs: 2000, configMs: 8000, checkMs: 1000, audioRetryMs: 5000, againMs: 30000, adaptMs: 5000, followMs: 5000, closeAgainMs: 60000, readyMs: 25000, pickMs: 120000, micMs: 4000, liveMs: 18000, stepMs: 200, shotMs: 1000, slotMs: 30000, slotBlindMs: 15000, slotStepMs: 3000, renewMs: 10000 };
const FOLLOW_TRIES = 24; // ゲームを始めてから窓が出るまで、5秒おきに2分ほど待つ
const WAYS = ['prefer-hardware', 'no-preference', 'prefer-software']; // 圧縮のしかた(public/studio/studio.js)
const YOUTUBE_LIVE = 'https://www.youtube.com/livestreaming';
const X_LIVE = 'https://x.com/i/live-studio';
const isX = (url) => {
  try {
    return /(^|\.)x\.com$/.test(new URL(String(url).replace(/^rtmps?:/, 'https:')).hostname);
  } catch {
    return false;
  }
};
const STEPS = ['start', 'game', 'pick', 'self', 'press', 'ready']; // 準備のどこにいるか(public/studio/studio.js)
const WORK_MS = 10000; // PC が追いついているかは、この間のコマで見る
const HEAVY = 0.05; // 捨てたコマが、これをこえたら「追いついていない」
const HEAVY_MIN = 100; // 数が少ないうちは決めない
const MB = 1e6;
const DISK = { startMB: 500, stopMB: 300, tellMin: 60, everyMs: 10000 };
const PREVIEW_MS = 5000; // パネルが見なくなってから、小窓の絵を止めるまで
const PREVIEW_MAX = 400000;
const LIMIT = 256; // 1回に届く、映像と音の数の上限

export const defaultRecordDir = (home = os.homedir()) => path.join(home, 'Videos', RECORD_FOLDER);
export const oldRecordDir = (home = os.homedir()) => path.join(home, 'Videos', OLD_BASE); // 名前が決まる前の場所。前の録画が残っている

const pad = (n) => String(n).padStart(2, '0');
export const recordName = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}.mp4`;

// 届いたかたまりを分ける: [種類 1][キー 1][時刻 8][長さ 4][中身] のくり返し
export function readPackets(buf) {
  const out = [];
  let at = 0;
  while (at < buf.length) {
    if (buf.length - at < 14 || out.length >= LIMIT) throw new Error('映像のデータの形が正しくありません');
    const length = buf.readUInt32LE(at + 10);
    if (length > buf.length - at - 14) throw new Error('映像のデータの形が正しくありません');
    const kind = String.fromCharCode(buf[at]);
    if (kind !== 'v' && kind !== 'a') throw new Error('映像のデータの形が正しくありません');
    out.push({ kind, key: buf[at + 1] === 1, ts: buf.readDoubleLE(at + 2), data: buf.subarray(at + 14, at + 14 + length) });
    at += 14 + length;
  }
  return out;
}

// 書きこめる残りのバイト数。わからなければ null(そのまま録る)
const freeBytes = (dir) => fs.promises.statfs(dir).then((s) => s.bavail * s.bsize, () => null);

export class StudioSoftware extends EventEmitter {
  id = 'studio';
  name = 'かんたん配信';
  opens = true;

  // twitchKey: Twitch から配信の鍵を受け取る / twitchTitle: Twitch のタイトルとゲーム名を入れる / youtubeReady: YouTube の枠が映像を待っているか(わからなければ null)/ layout: いまのゲームの並び
  constructor({ config, bus, port, dataDir, twitchKey, twitchTitle = async () => {}, youtubeReady = async () => null, layout, tools = {}, connect, timing = {} }) {
    super();
    Object.assign(this, { config, bus, port, dataDir, twitchKey, twitchTitle, youtubeReady, layout, connect });
    this.tools = { openBrowser, openPage, ask, listWindows, listScreens, appAudio, padInput, minimize, freeBytes, now: () => Date.now(), ...tools };
    this.timing = { ...TIMING, ...timing };
    this.scene = 'main';
    this.muted = { mic: false, game: false };
    this.page = null; // 配信の画面から最後に届いた様子
    this.connected = false;
    this.want = { stream: false, record: false };
    this.outs = [];
    this.past = []; // 終わった配信の、送り先ごとの結果
    this.previewUntil = 0;
    this.preview = null; // パネルの小窓に出す絵 { data, n: 番号, at }
    this.blur = false;
    this.target = null; // 映しているもの { pid, exe, title }。画面の共有なら screen(画面の番号)もある。そのときの pid は、遊んでいるゲーム(音のため)
    this.listeners = new Set();
    this.rate = 1; // 回線に合わせて下げた割合
    this.opening = false;
    this.follow = { exe: undefined, left: 0, at: 0 };
    this.greeted = false; // いまの窓から、もう返事が届いたか
    this.keptAt = -Infinity; // 配信中に × で閉じられて、開き直した時刻
    this.closed = null; // × で閉じられて止めたもの(stream / record)。パネルに出す
    this.works = []; // 圧縮のようす { at, frames, drops }
    this.way = null; // いまの圧縮のしかた
    this.disk = { at: 0, minutes: null }; // 録画先に、あと何分ぶん入るか
    this.recordNote = null; // 録画が途中で止まったわけ。次に録るまで出す
  }

  get s() {
    return this.config.settings.studio;
  }

  start() {
    this.on_ = true;
    this.timer = setInterval(() => this.check(), this.timing.checkMs);
    this.timer.unref?.();
  }

  stop() {
    this.on_ = false;
    clearInterval(this.timer);
    this.stopAsking();
    this.finish();
    this.lost('かんたん配信をやめました');
    this.closeWindow();
  }

  async watch(handlers) {
    this.handlers = handlers;
  }

  // ---- 決まった形(broadcast/software.js)----
  async getScenes() {
    return SCENES;
  }

  async activeScene() {
    return this.scene;
  }

  async setScene(id) {
    if (!SCENES.some((x) => x.id === id)) throw new Error('そのシーンはありません');
    this.scene = id;
    this.show();
    this.handlers?.onScene(id);
  }

  async getAudio() {
    return SOUNDS.map((x) => ({ ...x, muted: this.muted[x.id] }));
  }

  async setMuted(id, muted) {
    if (!(id in this.muted)) throw new Error('その音はありません');
    this.muted[id] = Boolean(muted);
    this.show();
    this.handlers?.onAudio({ id, name: SOUNDS.find((x) => x.id === id).name, muted: this.muted[id] }, true);
  }

  async status() {
    return { streaming: Boolean(this.liveSince), recording: Boolean(this.writer), since: this.liveSince || null };
  }

  // スマホから始める・止める。配信の画面がまだなら、開いて、準備ができたら最小化してゲームに戻す
  async output(kind, on) {
    if (on && !this.connected) await this.getReady();
    if (kind === 'record') return on ? this.startRecord() : this.stopRecord();
    if (!on) return this.stopStream();
    await this.startStream();
    await this.until(() => this.liveSince || !this.want.stream, this.timing.liveMs);
    if (!this.want.stream) throw new Error(this.failures?.[0] || '配信を始められませんでした');
  }

  async getReady() {
    if (!this.child) await this.open();
    if (!(await this.until(() => this.connected, this.timing.readyMs))) throw new Error('配信の画面の準備ができていません。PC で「配信の画面」を見て、映すものを選んでください');
    if (!(await this.until(() => !this.page?.micAsk, this.timing.micMs))) throw new Error('マイクが使えません。PC の「配信の画面」の左上で「許可」を押してから、もう一度始めてください');
    if (this.child?.pid) await this.tools.minimize(this.child.pid);
  }

  async until(test, ms) {
    for (let left = ms; !test(); left -= this.timing.stepMs) {
      if (left <= 0) return false;
      await new Promise((r) => setTimeout(r, this.timing.stepMs));
    }
    return true;
  }

  async recordDir() {
    return this.s.recordDir || defaultRecordDir();
  }

  // ---- 配信の画面を開く ----
  // screen: パネルで選んだ画面(モニター)の番号。pid: パネルで選んだ窓。なければ、遊んでいるゲームの窓を探す
  // keep: 遊んでいるゲームの窓がなければ、前に映していた窓をまた映す
  async open({ pid, screen, keep = this.want.stream || this.want.record } = {}) {
    if (this.opening) throw new Error('いま開いているところです');
    this.opening = true;
    try {
      const same = keep && !pid && screen === undefined ? this.target?.screen : undefined; // 共有している画面を、また映す
      const want = screen ?? same;
      const [list, screens] = await Promise.all([this.tools.listWindows(), want === undefined ? [] : this.tools.listScreens()]);
      const names = this.gameNames();
      const shared = screens.find((x) => x.id === want);
      if (screen !== undefined && !shared) throw new Error('その画面は、もうありません。選び直してください');
      this.follow = { exe: names[0], left: pid ? 0 : FOLLOW_TRIES, at: this.tools.now() }; // 手で選んだ窓は、ゲームが変わるまで変えない
      const before = keep ? this.target?.pid : null;
      const byPid = (id) => list.find((w) => w.pid === id);
      const playing = list.find((w) => names.includes(w.exe.toLowerCase()));
      this.target = (shared ? { pid: playing?.pid ?? null, exe: '', title: shared.title, screen: shared.id, no: shared.no } : pid ? byPid(pid) : playing || (before && byPid(before))) || null;
      if (pid && !this.target) throw new Error('その窓は、もうありません。選び直してください');
      this.closeWindow();
      this.shareScreen(screen !== undefined);
      if (!this.want.stream) this.stopAsking();
      this.greeted = false;
      this.closed = null;
      const profile = path.join(this.dataDir, 'studio-browser');
      const child = this.tools.openBrowser({ url: `http://127.0.0.1:${this.port}/studio/`, profile, ...(shared ? { screen: shared.no } : { title: this.target?.title }) });
      this.child = child;
      child.on?.('error', (err) => log.warn('配信の画面を開けませんでした', err.message));
      child.on?.('exit', (code) => {
        if (this.child !== child) return; // こちらで閉じた
        this.child = null;
        if (code === 0 && this.greeted) this.closedByHand(); // 落ちたときは 0 以外。check() が開き直す
      });
      this.playAudio();
      return { game: this.brief() };
    } finally {
      this.opening = false;
    }
  }

  brief() {
    const t = this.target;
    return t && { exe: t.exe, title: t.title, ...(t.screen === undefined ? {} : { screen: true }) };
  }

  // 画面の共有を始めた・やめたことを、画面の並びに伝える。picked: いま人が選んだ(前に選んだ並びは忘れる)
  shareScreen(picked = false) {
    const on = this.target?.screen !== undefined;
    if (on === this.bus.state.screenShare && !picked) return;
    this.bus.setState({ screenShare: on, ...(picked ? { layoutPick: null } : {}) });
    this.bus.publish('layout', {});
  }

  // 窓を × で閉じた。録画だけなら止める。配信中は1回だけ開き直し、すぐまた閉じたら止める
  closedByHand() {
    const { stream, record } = this.want;
    const now = this.tools.now();
    if (stream && now - this.keptAt > this.timing.closeAgainMs) {
      this.keptAt = now;
      this.reopen({}, '画面が閉じられたため').catch(() => this.lost('配信の画面を開き直せませんでした'));
      this.ask({ text: '配信の画面が閉じられたので、開き直しています。\n配信は続いています。止めますか?', close: 'このまま続ける', action: '配信を止める' }, () => this.want.stream && this.stopStream());
      return;
    }
    this.keptAt = -Infinity;
    this.stopAsking();
    if (stream) this.stopStream({ keep: true });
    if (this.writer) this.stopRecord({ keep: true });
    this.closed = stream ? 'stream' : record ? 'record' : null;
    if (this.closed) log.info(`窓が閉じられたので、${stream ? '配信' : '録画'}を止めました`);
    this.lost();
    if (this.closed === 'record') this.ask({ text: '録画を止めて、保存しました。', close: 'OK', action: '続きを録画する' }, () => this.recordAgain());
  }

  // 小さな窓で聞く。右のボタンが押されたら act をする
  ask(words, act) {
    this.stopAsking();
    const child = this.tools.ask({ title: APP, ...words });
    this.asking = child;
    child.on('error', (err) => log.warn('小さな窓を出せませんでした', err.message));
    child.on('exit', (code) => {
      if (this.asking !== child) return;
      this.asking = null;
      if (code === ASKED) Promise.resolve().then(act).catch((err) => log.warn(err.message));
    });
  }

  stopAsking() {
    const child = this.asking;
    this.asking = null;
    child?.kill();
  }

  async recordAgain() {
    if (this.child || this.want.record) return; // もう自分で始めている
    await this.open({ keep: true });
    // ゲームの窓がもうなければ、配信の画面で選んでもらう
    if (!(await this.until(() => this.connected || !this.child, this.timing.pickMs)) || !this.connected) return;
    await this.getReady();
    if (!this.want.record) await this.startRecord();
  }

  closeWindow() {
    this.child?.kill();
    this.child = null;
    this.stopAudio();
  }

  windows() {
    return this.tools.listWindows();
  }

  async screens() {
    return (await this.tools.listScreens()).map(({ id, title }) => ({ id, title }));
  }

  // ---- ゲームの音 ----
  playAudio() {
    this.stopAudio();
    if (!this.target?.pid) return;
    const { pid } = this.target;
    const child = this.tools.appAudio(pid);
    this.audio = child;
    child.on?.('error', () => {});
    child.stdout?.on('data', (d) => {
      this.soundAt = this.tools.now();
      for (const res of this.listeners) if (res.writableLength < 200000) res.write(d);
    });
    child.on?.('exit', () => {
      if (this.audio !== child) return;
      this.audio = null;
      this.audioTimer = setTimeout(() => this.target?.pid === pid && this.playAudio(), this.timing.audioRetryMs);
      this.audioTimer.unref?.();
    });
  }

  stopAudio() {
    clearTimeout(this.audioTimer);
    const child = this.audio;
    this.audio = null;
    child?.kill();
  }

  // ---- コントローラーのボタン ----
  // ブラウザは、前に出ているあいだしかボタンを読めない。ゲーム中も出せるように、こちらで読んで入力表示に渡す
  playPad() {
    if (this.pad || this.padTimer) return;
    const child = this.tools.padInput();
    this.pad = child;
    let rest = '';
    child.on?.('error', () => {});
    child.stdout?.on('data', (d) => {
      const lines = (rest + d).split('\n');
      rest = lines.pop().slice(-200);
      for (const line of lines) {
        const v = line.trim();
        if (v === '-') this.bus.publish('pad', null);
        else if (/^\d+( -?\d+){6}$/.test(v)) this.bus.publish('pad', v.split(' ').map(Number));
      }
    });
    child.on?.('exit', () => {
      if (this.pad !== child) return;
      this.pad = null;
      this.padTimer = setTimeout(() => {
        this.padTimer = null;
        if (this.page) this.playPad();
      }, this.timing.audioRetryMs);
      this.padTimer.unref?.();
    });
  }

  stopPad() {
    clearTimeout(this.padTimer);
    this.padTimer = null;
    const child = this.pad;
    this.pad = null;
    child?.kill();
  }

  listen(res) {
    this.listeners.add(res);
    res.on('close', () => this.listeners.delete(res));
  }

  // ---- 配信の画面とのやりとり ----
  // 配信の画面が、いま何をすればよいか
  view() {
    const s = this.s;
    const q = QUALITY[s.quality] || QUALITY['1080p60'];
    return {
      recordOnly: this.config.settings.guide?.use === 'record',
      scene: this.scene,
      muted: { ...this.muted },
      blur: this.blur,
      encode: this.want.stream || this.want.record,
      quality: { ...q, videoKbps: Math.round(q.videoKbps * this.rate) },
      layout: this.layout(),
      game: this.target ? { title: this.target.title, screen: this.target.screen ?? null, auto: this.target.screen === undefined || Boolean(this.target.no) } : null,
      mic: { device: s.micDevice, volume: s.micVolume, clean: s.micClean },
      gameVolume: s.gameVolume,
      face: s.face,
      camera: { device: s.face === 'camera' ? s.camera : '', key: s.cameraKey },
      audioDelayMs: s.audioDelayMs,
      preview: this.tools.now() < this.previewUntil,
    };
  }

  show() {
    if (this.on_) this.bus.publish('studio', this.view());
  }

  // 配信の画面から、2秒おきと、変わったときに届く
  hello(info = {}) {
    if (!this.on_) throw new Error('「配信ソフト・送り先」で、かんたん配信を選んでください');
    this.seen = this.tools.now();
    if (info.ready !== true) this.greeted = true; // 前の窓が残っていても、その返事とまちがえない
    const was = this.page;
    const page = {
      ready: info.ready === true,
      step: STEPS.includes(info.step) ? info.step : null,
      stepWhy: typeof info.stepWhy === 'string' ? info.stepWhy.slice(0, 200) : null,
      video: info.video === true,
      mic: info.mic === true,
      micAsk: info.micAsk === true,
      camera: info.camera === true,
      cameraNote: ['ask', 'denied', 'none'].includes(info.cameraNote) ? info.cameraNote : null,
      error: typeof info.error === 'string' ? info.error.slice(0, 300) : null,
      mics: names(info.mics),
      cameras: names(info.cameras),
      level: { mic: ratio(info.level?.mic), game: ratio(info.level?.game) },
    };
    // 前の画面が残っているあいだに、新しい画面が開いた
    if (!page.ready && this.connected && !this.again) this.lost(page.error || '配信の画面の準備が途切れました');
    this.page = page;
    this.playPad();
    if (info.blur !== undefined) {
      this.blurred = info.blur === true;
      this.emit('blur');
    }
    this.noteWork(info.work || {});
    if (this.page.ready && this.greeted) this.again = null; // 開き直すあいだの、前の画面の返事では終わりにしない
    if (this.page.ready && this.target?.screen !== undefined && !this.page.micAsk && this.child?.pid && this.tidied !== this.child) {
      this.tidied = this.child; // 配信の画面が、自分の中に映りこまないように
      this.tools.minimize(this.child.pid);
    }
    if (this.page.ready && !this.connected) {
      this.connected = true;
      this.emit('connected');
    }
    if (page.stepWhy && page.stepWhy !== was?.stepWhy) log.warn('画面を取りこめませんでした', page.stepWhy);
    if (this.page.error && this.page.error !== was?.error) log.warn('配信の画面', this.page.error);
    this.tell();
    return this.view();
  }

  noteWork({ frames, drops, way }) {
    this.way = WAYS.includes(way) ? way : null;
    const now = this.tools.now();
    const count = (v) => (Number.isFinite(v) ? Math.min(1000, Math.max(0, v)) : 0);
    this.works = [...this.works, { at: now, frames: count(frames), drops: count(drops) }].filter((w) => now - w.at < WORK_MS);
    const was = this.heavy;
    const [done, lost] = ['frames', 'drops'].map((k) => this.works.reduce((n, w) => n + w[k], 0));
    this.heavy = done + lost >= HEAVY_MIN && lost / (done + lost) > HEAVY;
    if (this.heavy && !was) log.warn(`PC が追いつかず、映像のコマが減っています(${this.s.quality}、${this.way || '準備中'}。10秒で ${lost} コマ)`);
  }

  tell() {
    this.bus.publish('studio-state', this.state());
  }

  state() {
    return {
      open: Boolean(this.page), closed: this.closed, ready: this.connected, page: this.page, game: this.brief(),
      sound: this.soundAt ? this.tools.now() - this.soundAt < 3000 : false,
      stream: this.want.stream, record: Boolean(this.writer), file: this.writer?.file || null, seconds: Math.round(this.writer?.seconds || 0),
      outs: this.outs.length ? this.outs.map((o) => o.view()) : this.past, rate: this.rate, heavy: Boolean(this.heavy) && (this.want.stream || this.want.record), way: this.way, diskMinutes: this.writer && this.disk.minutes !== null && this.disk.minutes < DISK.tellMin ? this.disk.minutes : null, recordNote: this.recordNote, recordDir: this.s.recordDir || defaultRecordDir(),
      quality: Object.entries(QUALITY).map(([id, q]) => ({ id, name: q.name })),
    };
  }

  check() {
    const now = this.tools.now();
    // 配信中・録画中に閉じたら、開き直して続ける(ゲームを変えたときも同じ)
    if (this.again) {
      if (now - this.again > this.timing.againMs) this.lost('配信の画面を開き直せませんでした');
    } else if (this.page && now - this.seen > this.timing.lostMs) {
      if (this.want.stream || this.want.record) this.reopen({}, '画面から知らせが来なくなったため').catch(() => this.lost('配信の画面を開き直せませんでした'));
      else this.lost('配信の画面が閉じました。使うときは、もう一度開いてください');
    }
    this.adapt();
    this.watchDisk().catch((err) => log.warn('録画先の空きを調べられませんでした', err.message));
    this.followGame().catch((err) => log.warn('ゲームの窓を変えられませんでした', err.message));
  }

  // why: 記録に残すわけ。あとで途切れたわけを調べられるように
  async reopen(options, why = 'パネルで「開き直す」か窓を選んだため') {
    const { again, greeted } = this;
    if (this.want.stream || this.want.record) {
      this.again = this.tools.now();
      this.greeted = false; // 新しい画面の返事を待つ
      log.warn('配信の画面を開き直して、続けます', why);
    }
    try {
      return await this.open(options);
    } catch (err) {
      Object.assign(this, { again, greeted }); // 開き直せなかった。前の画面のまま
      throw err;
    }
  }

  // いまのゲームの、窓を持っているかもしれないプログラムの名前
  gameNames() {
    const { exe, process: body } = this.bus.state.game.current || {};
    return [exe, body, exe?.replace(/\.exe$/i, '-Win64-Shipping.exe')].filter(Boolean).map((x) => x.toLowerCase());
  }

  // ちがうゲームを始めた。窓が出るのを少し待って、映す窓を変える
  async followGame() {
    const names = this.gameNames();
    const now = this.tools.now();
    if (this.follow.exe !== names[0]) this.follow = { exe: names[0], left: FOLLOW_TRIES, at: 0 };
    const f = this.follow;
    if (!this.child || this.opening || this.again || !names.length || names.includes(this.target?.exe.toLowerCase())) return;
    if (!f.left || now - f.at < this.timing.followMs) return;
    f.left -= 1;
    f.at = now;
    const list = await this.tools.listWindows();
    const found = list.find((w) => names.includes(w.exe.toLowerCase()));
    if (found && this.target?.screen !== undefined) {
      if (this.target.pid === found.pid) return;
      this.target.pid = found.pid; // 画面の共有中は、映すものは変えずに、ゲームの音だけを足す
      this.playAudio();
    } else if (found) await this.reopen({}, 'ゲームが変わったため');
  }

  lost(reason) {
    // 配信も録画もしていないときに閉じたのは、ふつうのこと。エラーとして出さない
    const calm = !this.want.stream && !this.want.record && !this.page?.error;
    this.again = null;
    this.page = null;
    this.head = null;
    this.preview = null;
    this.works = [];
    this.heavy = false;
    this.way = null;
    this.stopPad();
    if (!this.child && this.target?.screen !== undefined) this.target = null; // 次は、選び直すまで共有しない
    this.shareScreen();
    if (!this.connected) return this.tell();
    this.connected = false;
    this.endRecord();
    this.endOuts();
    this.want = { stream: false, record: false };
    this.liveSince = null;
    this.tell(); // 全部を片づけてから伝える(途中だと、パネルに「準備ができました」が残る)
    this.emit('disconnected', calm ? null : reason);
  }

  // 圧縮の設定が届いた
  setHead(info) {
    const avcC = Buffer.from(String(info.avcC || ''), 'base64');
    const asc = Buffer.from(String(info.asc || ''), 'base64');
    if (avcC.length < 7 || avcC.length > 4096 || avcC[0] !== 1 || asc.length < 2 || asc.length > 64) throw new Error('映像の設定が読めません');
    const { width, height, fps, videoKbps } = this.view().quality;
    const head = { width, height, fps, videoKbps, avcC, asc, bytesPerSec: (videoKbps + 160) * 125 };
    const session = String(info.session || '').slice(0, 40);
    const changed = this.session !== undefined && (this.session !== session || !this.head?.avcC.equals(avcC));
    this.session = session;
    this.head = head;
    if (changed) {
      for (const o of this.outs) o.reconfigure(head);
      if (this.writer) this.nextRecord(); // 画質が変わったら、録画は次のファイルに
    }
    this.emit('head');
  }

  push(buf) {
    for (const p of readPackets(buf)) {
      for (const o of this.outs) o.write(p);
      try {
        this.writer?.write(p);
      } catch (err) {
        log.error('録画を書けませんでした', err.message);
        this.cutRecord('録画を書けなくなったので、そこまでで保存しました。録画先のディスクの空きを確かめてください');
      }
    }
  }

  waitHead() {
    if (this.head) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(t);
        resolve();
      };
      const t = setTimeout(() => {
        this.off('head', done);
        reject(new Error(this.page?.error || '配信の画面から映像が届きません。画面を開き直してください'));
      }, this.timing.configMs);
      this.once('head', done);
    });
  }

  needReady() {
    if (!this.connected) throw new Error('先に「配信の画面を開く」を押して、準備ができるのを待ってください');
  }

  // ---- 配信 ----
  targets() {
    const s = this.s;
    const out = [];
    if (s.toTwitch) out.push({ target: { id: 'twitch', name: 'Twitch', url: TWITCH_URL }, getKey: async () => this.config.getSecret('twitchStreamKey') || this.twitchKey() });
    if (s.toYoutube) {
      const key = this.config.getSecret('youtubeStreamKey');
      if (!key) throw new Error('YouTube の鍵(ストリームキー)が入っていません。「配信ソフト・送り先」の「送り先」で入れてください');
      out.push({ target: { id: 'youtube', name: 'YouTube', url: YOUTUBE_URL }, getKey: async () => key });
    }
    if (s.toSecond) {
      parseRtmp(s.secondUrl);
      const key = this.config.getSecret('secondStreamKey');
      if (!key) throw new Error(`${s.secondName || 'もう1つの送り先'} の鍵(ストリームキー)が入っていません`);
      out.push({ target: { id: 'second', name: s.secondName || 'もう1つの送り先', url: s.secondUrl }, getKey: async () => key });
    }
    if (!out.length) throw new Error('送り先が選ばれていません。「配信ソフト・送り先」で送り先を選んでください');
    return out;
  }

  async startStream() {
    this.needReady();
    if (this.want.stream) throw new Error('もう配信しています');
    const list = this.targets();
    this.want.stream = true;
    this.past = [];
    this.rate = 1;
    this.show();
    try {
      for (const t of list) t.key = await t.getKey(); // 鍵がないときは、始める前に伝える
      if (this.s.toTwitch) await this.twitchTitle().catch((err) => log.warn('Twitch のタイトルを変えられませんでした。配信はこのまま始めます', err.message));
      await this.waitHead();
      if (!this.want.stream) return this.state();
      this.outs = list.map((t) => this.publisher(t));
      const slot = this.openPages();
      for (const o of this.outs) {
        if (o.target.id !== 'youtube' || !slot) o.start(this.head);
        else slot.then(() => this.outs.includes(o) && o.start(this.head));
      }
    } catch (err) {
      this.want.stream = false;
      this.show();
      throw err;
    }
    if (this.s.record && !this.want.record) await this.startRecord().catch((err) => log.warn('録画を始められませんでした', err.message));
    this.tell();
    return this.state();
  }

  // 各サイトの、配信の管理の画面を開く。開くだけで、操作はしない。YouTube の枠を待つときは、待ち終わる約束を返す
  openPages() {
    const show = (url, name) => this.tools.openPage(url, this.target?.pid).then(() => true, (err) => (log.warn(`${name} の画面を開けませんでした。配信は続けます`, err.message), false));
    const x = this.s.toSecond && this.s.openX && isX(this.s.secondUrl);
    if (!this.s.toYoutube || !this.s.openYoutube) {
      if (x) show(X_LIVE, 'X');
      return null;
    }
    const slot = this.youtubeSlot(show(YOUTUBE_LIVE, 'YouTube'));
    if (x) slot.then(() => this.want.stream && show(X_LIVE, 'X')); // 人が操作する X の画面を、前にする
    return slot;
  }

  // YouTube は、画面を開いて枠ができたあとに映像が届くと、自動で公開される。先に送ると、始まらない
  async youtubeSlot(page) {
    const t = this.timing;
    let failed = false;
    page.then((ok) => (failed = !ok));
    for (let past = 0; past < t.slotMs && this.want.stream && !failed; past += t.slotStepMs) {
      const ready = await this.youtubeReady().catch(() => null);
      if (ready || (ready === null && past >= t.slotBlindMs)) return;
      await new Promise((r) => setTimeout(r, t.slotStepMs));
    }
  }

  // YouTube だけを、間をあけてつなぎ直す
  renewYoutube() {
    const at = this.outs.findIndex((o) => o.target.id === 'youtube' && o.state === 'live');
    const t = this.targets().find((x) => x.target.id === 'youtube');
    if (!this.want.stream || at < 0 || !t) return;
    this.outs[at].stop();
    const o = this.publisher(t);
    this.outs[at] = o;
    setTimeout(() => this.outs.includes(o) && o.start(this.head), this.timing.renewMs).unref?.();
    this.tell();
  }

  publisher({ target, getKey }) {
    const p = new Publisher({ target, getKey, connect: this.connect });
    p.on('state', () => this.onOut());
    p.on('need-key', () => this.bus.publish('studio', { key: true }));
    return p;
  }

  // 送れなかった所だけ、つなぎ直す。鍵と住所は、いま保存してあるもの
  async retryOut(id) {
    const at = this.outs.findIndex((o) => o.target.id === id && o.state === 'failed');
    if (!this.want.stream || at < 0) throw new Error('つなぎ直す送り先がありません');
    const t = this.targets().find((x) => x.target.id === id);
    if (!t) throw new Error('「配信ソフト・送り先」の「送り先」で、印を付けてください');
    const old = this.outs[at];
    await t.getKey();
    if (!this.want.stream || this.outs[at] !== old) return this.state(); // 聞いているあいだに、止めたか、つなぎ直した
    this.outs[at] = this.publisher(t);
    this.outs[at].start(this.head);
    this.tell();
    return this.state();
  }

  onOut() {
    if (!this.liveSince && this.outs.some((o) => o.state === 'live')) {
      this.liveSince = new Date().toISOString();
      this.handlers?.onStatus();
    }
    if (this.outs.length && this.outs.every((o) => o.state === 'failed')) this.stopStream({ keep: true });
    this.tell();
  }

  // 送るのをやめて、結果だけを残す
  endOuts() {
    if (!this.outs.length) return;
    this.past = this.outs.map((o) => (o.state === 'failed' ? o.view() : { ...o.view(), state: 'stopped', error: null }));
    for (const o of this.outs) o.stop();
    this.outs = [];
  }

  // 配信も録画も終わったら、配信の画面を閉じる
  rest() {
    if (this.want.stream || this.want.record || !this.page) return;
    if (this.child) {
      this.closeWindow();
      this.lost();
    } else this.bus.publish('studio', { close: true }); // このツールを開き直す前からある画面。自分で閉じてもらう
  }

  // keep: 送れなくて止まったとき。すぐやり直せるように、配信の画面を残す
  stopStream({ keep = false } = {}) {
    this.failures = this.outs.filter((o) => o.state === 'failed').map((o) => `${o.target.name}: ${o.error}`);
    this.endOuts();
    this.want.stream = false;
    this.liveSince = null;
    this.show();
    this.handlers?.onStatus();
    if (this.writer && this.s.record) this.stopRecord({ keep: true });
    this.tell();
    if (!keep) this.rest();
    return this.state();
  }

  // 回線が細いときは、画質を下げる。落ち着いたら少しずつ戻す
  adapt() {
    const now = this.tools.now();
    if (!this.liveSince || now - (this.adaptAt || 0) < this.timing.adaptMs) return;
    const wait = Math.max(0, ...this.outs.map((o) => o.waitingSec));
    const rate = wait > 0.7 ? Math.max(0.4, this.rate * 0.75) : wait < 0.1 ? Math.min(1, this.rate + 0.05) : this.rate;
    if (rate === this.rate) return;
    this.adaptAt = now;
    this.rate = rate;
    this.show();
    this.tell();
  }

  // ---- 録画 ----
  async startRecord() {
    this.needReady();
    if (this.writer) throw new Error('もう録画しています');
    this.want.record = true;
    this.recordNote = null;
    this.show();
    try {
      const dir = await this.recordDir();
      await fs.promises.mkdir(dir, { recursive: true });
      const free = await this.tools.freeBytes(dir);
      if (free !== null && free < DISK.startMB * MB) throw new Error('録画先のディスクに、空きがほとんどありません。いらないファイルを消すか、録画の場所を変えてください');
      this.setDisk(free);
      await this.waitHead();
      if (!this.want.record) return this.state(); // 待っているあいだに止めた
      this.writer = new Mp4Writer(path.join(dir, recordName(new Date(this.tools.now()))), this.head);
    } catch (err) {
      this.want.record = false;
      this.show();
      throw err;
    }
    this.bus.publish('studio', { key: true });
    this.handlers?.onStatus();
    this.tell();
    return this.state();
  }

  setDisk(free) {
    const perMin = (this.view().quality.videoKbps + 160) * 125 * 60;
    this.disk = { at: this.tools.now(), minutes: free === null ? null : Math.max(0, Math.floor((free - DISK.stopMB * MB) / perMin)) };
  }

  // 録画先がいっぱいになる前に、こわれない形で止める。配信は続ける
  async watchDisk() {
    const w = this.writer;
    if (!w || this.tools.now() - this.disk.at < DISK.everyMs) return;
    this.disk.at = this.tools.now(); // 調べているあいだに、もう一度始めない
    const free = await this.tools.freeBytes(path.dirname(w.file));
    if (this.writer !== w) return;
    this.setDisk(free);
    if (free !== null && free < DISK.stopMB * MB) {
      log.warn('録画先の空きがなくなりそうなので、録画を止めました');
      this.cutRecord('録画先のディスクの空きがなくなりそうなので、録画を止めて保存しました');
    }
  }

  // こちらの都合で録画だけを止める
  cutRecord(why) {
    this.recordNote = why;
    this.stopRecord({ keep: true });
  }

  nextRecord() {
    const dir = path.dirname(this.writer.file);
    this.endRecord();
    let name = recordName(new Date(this.tools.now()));
    if (fs.existsSync(path.join(dir, name))) name = name.replace('.mp4', ' 2.mp4');
    this.writer = new Mp4Writer(path.join(dir, name), this.head);
  }

  endRecord() {
    const w = this.writer;
    if (!w) return null;
    this.writer = null;
    const file = w.close();
    if (w.error) log.warn('録画の仕上げができませんでした。録画は、書けた所まで見られます', w.error.message);
    if (file) this.handlers?.onRecorded(file);
    return file;
  }

  stopRecord({ keep = false } = {}) {
    this.want.record = false;
    const file = this.endRecord();
    this.show();
    this.handlers?.onStatus();
    this.tell();
    if (!keep) this.rest();
    return { ...this.state(), saved: file };
  }

  finish() {
    if (this.want.stream) this.stopStream();
    if (this.writer) this.stopRecord();
  }

  // ---- パネルの小窓 ----
  setPreview(data) {
    if (data[0] !== 0xff || data[1] !== 0xd8 || data.length > PREVIEW_MAX) throw new Error('小窓の絵の形が正しくありません');
    this.shots = (this.shots || 0) + 1;
    this.preview = { data, n: this.shots, at: this.tools.now() };
    this.emit('preview');
  }

  // パネルが見ているあいだだけ、絵を渡してもらう。after の番号より新しい絵を、少しだけ待つ
  async nextPreview(after) {
    const p = this.seePreview();
    if (p && p.n !== after) return p;
    await new Promise((resolve) => {
      const done = () => {
        clearTimeout(t);
        this.off('preview', done);
        resolve();
      };
      const t = setTimeout(done, this.timing.shotMs);
      this.on('preview', done);
    });
    const next = this.seePreview();
    return next && next.n !== after ? next : null;
  }

  seePreview() {
    const now = this.tools.now();
    const asleep = now >= this.previewUntil;
    this.previewUntil = now + PREVIEW_MS;
    if (asleep) this.show();
    return this.preview && now - this.preview.at < PREVIEW_MS ? this.preview : null;
  }

  // ---- ネタバレ隠し(TrialScene が使う)----
  setBlur(on) {
    this.blur = on;
    this.blurred = undefined;
    return new Promise((resolve) => {
      const done = () => {
        if (this.blurred !== on) return;
        end();
      };
      const end = () => {
        clearTimeout(t);
        this.off('blur', done);
        resolve(on && this.blurred === true);
      };
      const t = setTimeout(end, this.timing.blurMs);
      this.on('blur', done);
      this.show();
    });
  }
}

const ratio = (v) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);
const names = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x).slice(0, 30).map((x) => x.slice(0, 200)) : []);

// TrialScene(並びとネタバレ隠し)に合わせる。並びは配信の画面が自分で合わせるので、ここでは伝えるだけ
export const studioScene = (studio) => ({
  sceneName: STUDIO_SCENES.sceneMain,
  arrange: async () => {
    studio.show();
    return { unseen: [] };
  },
  setSource: async () => {},
  isBlurred: async () => studio.blur,
  setBlur: (_, on) => studio.setBlur(on),
});
