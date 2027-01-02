// 配信のまとめ役。
// 配信ソフト(Streamlabs か OBS)で配信が始まった・終わったことを受け取って、記録・通知・MR の数え直しをする。
// マイク・通話の声・離席の切りかえもここで受け持つ。
import path from 'node:path';
import { MATCH_COUNTS } from '../config.js';
import { detectGame } from '../game/detect.js';
import { renderTemplate, formatDateJa } from '../util/text.js';
import { createLogger } from '../util/log.js';

const log = createLogger('配信');

const TIMING = {
  noRecordingMs: 15000, // 配信が始まってこれだけたっても録画していなければ知らせる
  afterEndMs: 8000, // 配信が終わってから、録画ファイルが閉じるのを待つ長さ
  recordingWaitMs: 120000, // 録画がまだ続いているときに、さらに待つ長さ
  sameStreamMs: 12 * 3600 * 1000, // 前の記録の続きとみなす、開始時刻のちがい
  outputMs: 20000, // 配信・録画を始めて(止めて)から、本当に変わるのを待つ長さ
  outputCheckMs: 400,
  freshMs: 180000, // このツールをあとから起動したとき、始まってこれ以内なら「始まった」と知らせる
};

export function callSourceName(call) {
  return `通話: ${call.name}`;
}

// パネルの操作の名前(casual-win など)と、数の名前
const COUNTS = { win: 'wins', lose: 'losses', 'casual-win': 'casualWins', 'casual-lose': 'casualLosses', 'hub-win': 'hubWins', 'hub-lose': 'hubLosses', 'room-win': 'roomWins', 'room-lose': 'roomLosses', 'other-win': 'otherWins', 'other-lose': 'otherLosses' };
const NO_MATCHES = { ...Object.fromEntries(MATCH_COUNTS.map((k) => [k, 0])), lastKind: '' };

const SITES = { twitch: 'Twitch', x: 'X', youtube: 'YouTube' };
// 題名の長さの上限(各サイトの決まり)
const TITLE_MAX = { twitch: 140, youtube: 100 };

export class StreamControl {
  constructor({ config, bus, software, discord, sessions, twitchTitle = null, gameDetector = detectGame, timing = {} }) {
    this.config = config;
    this.bus = bus;
    this.software = software; // 配信ソフトとのつなぎ目(broadcast/software.js)
    this.discord = discord;
    this.sessions = sessions;
    this.twitchTitle = twitchTitle; // Twitch の題名とゲーム名を変える。ログインしていなければ null を返す
    this.gameDetector = gameDetector;
    this.timing = { ...TIMING, ...timing };
    this.scenes = []; // [{ id, name }]
    this.audio = new Map(); // ソースの id -> { name, muted, mic }
    this.afkSaved = null;
    this.lostAt = null; // 配信ソフトとの接続が切れた時刻
    this.recordedSession = null; // 今の録画が、どの配信のものか
    this.restoring = null; // 離席で切った音を戻している途中
    this.refreshing = null;
    this.noRecordingTimer = null;
    this.onStreamEnded = null; // 配信が終わったら呼ぶ(自動分析など)
    this.attach();
  }

  get s() {
    return this.config.settings;
  }

  // 今の配信ソフトの設定(シーンとマイクの名前)
  get names() {
    return this.s[this.software.id];
  }

  // ---- 配信ソフトの状態を受け取る ----
  attach() {
    const name = () => this.software.name;
    this.software.on('connected', () => {
      const id = this.software.id;
      this.sync()
        .then(() => log.info(`${name()} につながりました`))
        .catch((err) => {
          if (id !== this.software.id) return; // 読んでいるあいだに、ほかの配信ソフトに変えた
          log.warn(`${name()} の状態を読めませんでした`, err.message);
          this.setLink({ error: err.message });
        });
    });
    this.software.on('disconnected', (reason) => {
      this.lostAt = new Date().toISOString();
      clearTimeout(this.noRecordingTimer);
      if (reason === null) log.info(`${name()} を閉じました`);
      else log.warn(`${name()} との接続が切れました`);
      this.setLink({ connected: false, error: reason });
      const over = this.software.id === 'studio' && this.bus.state.streaming;
      this.bus.setState({ streaming: false, recording: false, liveSince: null, noRecording: false, calls: {} });
      // かんたん配信は、画面が閉じたら配信も終わり。ほかの配信ソフトは、つなぎ直したときに、続いているかを確かめてから閉じる
      if (over) this.closeSession();
    });
    this.software.on('failed', (reason) => this.setLink({ connected: false, error: reason }));
    // ほかの配信ソフトに変えた。前のソフトのシーンや音は、もう使わない
    this.software.on('changed', () => {
      this.scenes = [];
      this.audio = new Map();
      this.sceneId = null;
      this.afkSaved = null;
      this.showSoftware();
      this.bus.setState({ scene: null, afk: false, afkUntil: null, micMuted: false });
    });
    this.showSoftware();
  }

  showSoftware() {
    this.setLink({ id: this.software.id, name: this.software.name, connected: false, error: null, scenes: [], audio: [], mic: null });
  }

  setLink(patch) {
    this.bus.setState({ software: patch });
  }

  async sync() {
    const reload = () => this.loadScenes().then(() => this.loadAudio()).catch((err) => log.warn('シーンを読めませんでした', err.message));
    await this.software.watch({
      onStatus: () => this.refresh().catch((err) => log.warn('配信の状態を読めませんでした', err.message)),
      onScene: (id) => this.showScene(id),
      onScenes: reload,
      onAudio: (src, sounds) => this.onSource(src, sounds),
      onAudioList: () => this.loadAudio().catch(() => {}),
      onRecorded: (file) => this.onRecordingFile(file),
    });
    await this.loadScenes();
    await this.loadAudio();
    await this.refresh({ first: true });
    this.setLink({ connected: true, error: null });
  }

  async loadScenes() {
    this.scenes = await this.software.getScenes();
    this.setLink({ scenes: this.scenes.map((x) => x.name) });
    this.showScene(await this.software.activeScene());
  }

  showScene(id) {
    this.sceneId = id;
    const name = this.scenes.find((x) => x.id === id)?.name || null;
    const afk = Boolean(name) && name === this.names.sceneAfk;
    this.bus.setState({ scene: name, afk, ...(afk ? {} : { afkUntil: null }) });
    // 配信ソフトの画面から離席をやめたときも、切った音を戻す(マイクが切れたまま話してしまわないように)
    if (!afk && this.afkSaved) this.restoring = this.restoreAudio();
  }

  async restoreAudio() {
    const { muted } = this.afkSaved;
    this.afkSaved = null;
    for (const id of muted) {
      if (this.audio.has(id)) await this.mute(id, false).catch((err) => log.warn('音を元に戻せませんでした', err.message));
    }
  }

  // ---- 音 ----
  async loadAudio() {
    this.audio = new Map((await this.software.getAudio()).map(({ id, ...a }) => [id, a]));
    this.showAudio();
  }

  // sounds: 音のあるソースか
  onSource(src, sounds) {
    const known = this.audio.get(src.id);
    if (!known) {
      if (sounds) this.loadAudio().catch(() => {});
      return;
    }
    if (known.name === src.name && known.muted === src.muted) return;
    this.audio.set(src.id, { ...known, name: src.name, muted: src.muted });
    this.showAudio();
  }

  audioByName(name) {
    for (const [id, a] of this.audio) if (a.name === name) return { id, ...a };
    return null;
  }

  // 設定で決めたマイク。決めていなければ、マイクの種類の最初のもの
  mic() {
    if (this.names.micSource) return this.audioByName(this.names.micSource);
    for (const [id, a] of this.audio) if (a.mic) return { id, ...a };
    return null;
  }

  showAudio() {
    const mic = this.mic();
    const calls = {};
    for (const c of this.s.calls) {
      const a = this.audioByName(callSourceName(c));
      calls[c.id] = a ? !a.muted : null;
    }
    this.setLink({ audio: [...this.audio.values()].map((a) => a.name), mic: mic?.name || null });
    this.bus.setState({ micMuted: mic ? mic.muted : false, calls });
  }

  // 設定(シーン・マイク・通話アプリ)が変わったとき
  settingsChanged() {
    if (!this.software.connected) return;
    this.showScene(this.sceneId);
    this.showAudio();
  }

  async mute(id, muted) {
    await this.software.setMuted(id, Boolean(muted));
    const a = this.audio.get(id);
    if (a) this.audio.set(id, { ...a, muted: Boolean(muted) });
    this.showAudio();
  }

  // ---- 配信と録画の状態 ----
  // 知らせが続けて来ても、読み直しは1つずつ順番に
  refresh(opts = {}) {
    const run = (this.refreshing || Promise.resolve()).catch(() => {}).then(() => this.readStatus(opts));
    this.refreshing = run;
    return run;
  }

  async readStatus({ first = false } = {}) {
    const now = await this.software.status();
    const was = this.bus.state;
    if (now.recording !== null && now.recording !== was.recording) this.bus.setState({ recording: now.recording });
    if (now.streaming === true && !was.streaming) await this.onLive(now.since || new Date().toISOString(), first);
    else if (now.streaming === false && (was.streaming || (first && this.sessions.current))) this.onOffline(first);
    if (this.bus.state.recording) {
      if (this.sessions.current) this.recordedSession = this.sessions.current.id;
      if (this.bus.state.noRecording) this.bus.setState({ noRecording: false });
    }
  }

  // このツールが見ていないあいだも続いていた配信か。
  // 配信ソフトの開始時刻は、回線が切れてつなぎ直すと新しくなるので、少しのちがいでは別の配信とみなさない
  isSameStream(since) {
    const start = Date.parse(since);
    if (this.lostAt) return start <= Date.parse(this.lostAt);
    return start - Date.parse(this.sessions.current.startedAt) < this.timing.sameStreamMs;
  }

  async onLive(since, first) {
    if (first && this.sessions.current && !this.isSameStream(since)) this.closeSession(true);
    const going = this.sessions.current;
    this.bus.setState({ streaming: true, liveSince: going?.startedAt || since, noRecording: false });
    clearTimeout(this.noRecordingTimer);
    this.noRecordingTimer = setTimeout(() => {
      if (!this.bus.state.streaming || this.bus.state.recording) return;
      log.warn('配信していますが、録画していません');
      this.bus.setState({ noRecording: true });
    }, this.timing.noRecordingMs);
    this.noRecordingTimer.unref?.();
    if (going) return;

    const game = await this.resolveGame();
    const mr = this.s.mr;
    this.sessions.start({ startedAt: since, game, title: this.s.stream.title, titles: { twitch: this.titleFor('twitch', game), x: this.titleFor('x', game) }, mrStart: mr.current, source: this.software.id });
    const known = mr.current !== null && mr.current !== undefined;
    this.config.update({ mr: { ...(known && { start: mr.current }), ...NO_MATCHES } });
    log.info(`配信が始まりました${game ? `(${game.name})` : ''}`);
    if (!first || Date.now() - Date.parse(since) < this.timing.freshMs) this.notifyLive(game);
  }

  notifyLive(game) {
    if (!this.s.discord.notifyOnLive || !this.config.getSecret('discordWebhookUrl')) return;
    const text = renderTemplate(this.s.discord.liveMessage, { ...this.titleValues(game), links: this.liveLinks().join('\n') });
    this.discord.post({ content: text }).then(
      () => log.info('Discord に知らせました'),
      (err) => log.warn('Discord に知らせられませんでした', err.message),
    );
  }

  // first: 切れているあいだに終わっていた配信。いつ終わったかは、切れた時刻で代える
  onOffline(first) {
    clearTimeout(this.noRecordingTimer);
    this.bus.setState({ streaming: false, liveSince: null, noRecording: false });
    this.closeSession(first);
  }

  closeSession(first) {
    if (!this.sessions.current) return;
    const mr = this.s.mr;
    const ended = this.sessions.end({ mrEnd: mr.current, ...Object.fromEntries(MATCH_COUNTS.map((k) => [k, mr[k]])), ...(first && this.lostAt ? { endedAt: this.lostAt } : {}) });
    log.info('配信が終わりました');
    if (!first) this.afterEnd(ended.id);
  }

  // 録画が閉じて、ファイルの場所がわかってから、配信後の仕事(自動分析など)を始める
  afterEnd(id, deadline = Date.now() + this.timing.afterEndMs + this.timing.recordingWaitMs) {
    setTimeout(() => {
      const waiting = this.bus.state.recording && this.recordedSession === id;
      if (waiting && Date.now() < deadline) return this.afterEnd(id, deadline);
      const session = this.sessions.get(id);
      if (session) this.onStreamEnded?.(session);
    }, this.timing.afterEndMs).unref?.();
  }

  onRecordingFile(file) {
    if (typeof file !== 'string' || !file) return;
    const p = path.win32.normalize(file);
    this.bus.setState({ lastRecording: p });
    // 配信していないときの録画は、前の配信に結びつけない
    const id = this.sessions.current?.id || this.recordedSession;
    if (id) this.sessions.addRecording(p, id);
    if (!this.sessions.current) this.recordedSession = null;
    this.onRecorded?.(p);
  }

  // ---- マイク ----
  async setMic(muted) {
    this.requireLink();
    const mic = this.mic();
    if (!mic) throw new Error(`${this.software.name} にマイクが見つかりません。パネルの「配信ソフト・送り先」でマイクを選んでください${this.software.id === 'obs' ? '。一覧にもないときは、OBS の「設定 → 音声」の「マイク音声」で選びます' : ''}`);
    await this.mute(mic.id, muted);
    return { micMuted: Boolean(muted) };
  }

  async toggleMic() {
    return this.setMic(!this.mic()?.muted);
  }

  // ---- 配信と録画を始める・止める(スマホから。)----
  // title: 配信を始めるときの題名。空なら、前のまま始める
  async output(kind, on, { title = '' } = {}) {
    const key = kind === 'stream' ? 'streaming' : 'recording';
    const what = `${kind === 'stream' ? '配信' : '録画'}を${on ? '始め' : '止め'}`;
    if (this.switching) throw new Error('いま切りかえているところです。少し待ってください');
    this.switching = true;
    let titles = [];
    try {
      if (!this.software.opens) this.requireLink();
      const now = (await this.software.status())[key];
      if (now === null) throw new Error('配信ソフトが切りかえの途中です。少し待ってから、もう一度押してください');
      if (now !== on) {
        if (on && this.software.opens) await this.resolveGame();
        if (on && kind === 'stream' && title) {
          if (this.software.opens) this.saveTitle(title); // かんたん配信は、始めるときに自分で入れる
          else {
            titles = await this.sendTitle(title).catch((err) => {
              log.warn('配信の題名を変えられませんでした。配信はこのまま始めます', err.message);
              return [{ name: this.software.name, ok: false, error: err.message }];
            });
          }
        }
        let failed = null;
        // 返事を待つあいだに変わることも、返事が来ないこともある(PC に確認の窓が出たとき)。本当に変わったかで決める
        const run = Promise.resolve(this.software.output(kind, on)).catch((err) => {
          if (!/返事がありません/.test(err.message)) failed = err;
        });
        if (this.software.opens) await run;
        const until = Date.now() + this.timing.outputMs;
        while ((await this.software.status())[key] !== on) {
          if (failed) throw failed;
          if (Date.now() > until) throw new Error(`${what}られたか、確かめられません。PC の ${this.software.name} に、確認の窓やエラーが出ていないか見てください`);
          await new Promise((r) => setTimeout(r, this.timing.outputCheckMs));
        }
        log.info(`${what}ました(スマホかパネルから)`);
      }
      await this.refresh();
      return { [key]: on, ...(titles.length && { titles }) };
    } finally {
      this.switching = false;
    }
  }

  saveTitle(title) {
    if (title !== this.s.stream.title) this.config.update({ stream: { title } });
  }

  // 配信の題名を、送り先のサイトに入れる。サイトごとの結果を返す
  async sendTitle(title) {
    this.requireLink();
    this.saveTitle(title);
    const game = await this.resolveGame();
    const live = this.bus.state.streaming;
    const out = [];
    for (const site of await this.software.titleSites()) {
      const r = { site, name: SITES[site], title: this.titleFor(site, game), ok: false };
      out.push(r);
      const errors = [];
      let category = null;
      if (site === 'twitch') {
        try {
          const done = await this.twitchTitle?.({ title: r.title, category: game?.category });
          if (done?.categoryId) category = { id: done.categoryId, name: done.category };
          if (!done) errors.push('このツールで Twitch にログインしていません');
        } catch (err) {
          errors.push(err.message);
        }
      } else if (live) errors.push('配信中は変えられません');
      if (!live) await this.software.setTitle(site, r.title, category).catch((err) => errors.push(err.message));
      if (errors.length) r.error = errors.join('。');
      else r.ok = true;
    }
    const bad = out.filter((r) => !r.ok);
    if (bad.length) log.warn(`配信の題名を変えられないかもしれません: ${bad.map((r) => `${r.name}(${r.error})`).join('、')}`);
    if (out.length > bad.length) log.info(`配信の題名を入れました(${out.filter((r) => r.ok).map((r) => r.name).join('・')})`);
    return out;
  }

  requireLink() {
    if (!this.software.connected) throw new Error(`${this.software.name} につながっていません。${this.software.name} を起動してください`);
  }

  // ---- 通話の声(Discord・LINE など) ----
  async setCall(id, onStream) {
    const call = this.s.calls.find((c) => c.id === id);
    if (!call) throw new Error('その通話アプリは登録されていません');
    this.requireLink();
    const src = this.audioByName(callSourceName(call));
    if (!src) throw new Error(`${this.software.name} に「${callSourceName(call)}」という名前のソースがありません`);
    await this.mute(src.id, !onStream);
    this.config.update({ calls: this.s.calls.map((c) => (c.id === id ? { ...c, onStream: Boolean(onStream) } : c)) });
    return { id, onStream: Boolean(onStream) };
  }

  // ---- シーンと離席 ----
  async setScene(name) {
    this.requireLink();
    const scene = this.scenes.find((x) => x.name === name);
    if (!scene) throw new Error(`${this.software.name} に「${name || '(空)'}」というシーンがありません。パネルの「配信ソフト・送り先」でシーンを選んでください`);
    await this.software.setScene(scene.id);
    this.showScene(scene.id);
    return { scene: name };
  }

  async enterAfk(minutes) {
    if (this.bus.state.afk) return { afk: true };
    const mic = this.mic();
    const saved = { scene: this.bus.state.scene, muted: [] };
    await this.setScene(this.names.sceneAfk);
    const targets = [];
    if (this.s.afk.muteMic && mic) targets.push(mic);
    if (this.s.afk.muteCalls) for (const c of this.s.calls) targets.push(this.audioByName(callSourceName(c)));
    for (const a of targets) {
      if (!a || a.muted) continue;
      try {
        await this.mute(a.id, true);
        saved.muted.push(a.id);
      } catch (err) {
        // 離席中に声が乗りつづけるのはいちばん困るので、黙って進めない
        log.error(`「${a.name}」の音を切れませんでした`, err.message);
        this.afkSaved = saved;
        throw new Error(`離席の画面にしましたが、「${a.name}」の音を切れませんでした。${this.software.name} で切ってください`);
      }
    }
    this.afkSaved = saved;
    const mins = Number(minutes ?? this.s.afk.minutes) || 0;
    const until = mins > 0 ? new Date(Date.now() + mins * 60000).toISOString() : null;
    this.bus.setState({ afkUntil: until });
    return { afk: true, afkUntil: until };
  }

  async leaveAfk() {
    const before = this.afkSaved?.scene;
    await this.setScene(this.scenes.some((x) => x.name === before) ? before : this.names.sceneMain);
    await this.restoring; // 切った音が戻るまで待つ(showScene が始める)
    return { afk: false };
  }

  async toggleAfk(minutes) {
    this.requireLink();
    return this.bus.state.afk ? this.leaveAfk() : this.enterAfk(minutes);
  }

  // ---- ゲームとタイトル ----
  async resolveGame() {
    const g = this.s.game;
    let detected = null;
    try {
      detected = await this.gameDetector(g.mappings || []);
    } catch (err) {
      log.warn('動いているゲームを調べられませんでした', err.message);
    }
    let current = detected;
    if (g.mode === 'manual' && g.manual) {
      const m = (g.mappings || []).find((x) => x.name === g.manual || x.category === g.manual);
      current = m ? { exe: m.exe, name: m.name, category: m.category } : { exe: null, name: g.manual, category: g.manual };
    }
    this.bus.setState({ game: { detected, current } });
    return current;
  }

  titleValues(game) {
    const mr = this.s.mr;
    const d = new Date();
    return {
      game: game?.name || '',
      gameFull: game?.category || game?.name || '',
      title: this.s.stream.title || '',
      date: `${d.getMonth() + 1}/${d.getDate()}`,
      dateJa: formatDateJa(d),
      mr: mr.current ?? '',
      character: mr.character || '',
    };
  }

  titleFor(platform, game, title = '') {
    const tpl = this.s[platform]?.titleTemplate || '{title}';
    const text = renderTemplate(tpl, { ...this.titleValues(game), ...(title && { title }) }).replace(/【】/g, '').replace(/\s+/g, ' ').trim();
    return [...text].slice(0, TITLE_MAX[platform]).join('');
  }

  // title: まだ保存していない題名で見る / sites: 始めるときに題名を入れるサイト
  async previewTitles(title = '') {
    const game = await this.resolveGame();
    const ids = this.software.connected ? await this.software.titleSites().catch(() => []) : [];
    const sites = ids.map((site) => ({ site, name: SITES[site], title: this.titleFor(site, game, title) }));
    return { game, twitch: this.titleFor('twitch', game, title), x: this.titleFor('x', game, title), sites };
  }

  // 見に来てもらうための URL(わかるものだけ)
  liveLinks() {
    const links = [];
    const login = this.s.twitch.login;
    // かんたん配信では、送り先がわかる。ほかの配信ソフトの送り先は、ここからは見えない
    const studio = this.s.broadcast.software === 'studio' ? this.s.studio : null;
    if (this.s.twitch.enabled && login && studio?.toTwitch !== false) links.push(`https://www.twitch.tv/${encodeURIComponent(login)}`);
    if (studio?.toYoutube && this.s.youtube.channelId) links.push(`https://www.youtube.com/channel/${encodeURIComponent(this.s.youtube.channelId)}/live`);
    return links;
  }

  // ---- MR(マスターレート)の手入力 ----
  updateMr(action, value) {
    const mr = { ...this.s.mr };
    const kind = action.replace(/^undo-/, '');
    const count = Object.hasOwn(COUNTS, kind) && COUNTS[kind];
    if (count) {
      const undo = action.startsWith('undo-');
      mr[count] = Math.max(0, (mr[count] || 0) + (undo ? -1 : 1));
      if (!undo) mr.lastKind = kind.includes('-') ? kind.split('-')[0] : 'ranked';
    }
    else if (action === 'set') {
      const n = Number(value);
      if (!Number.isFinite(n) || n < 0 || n > 9999) throw new Error('MR は 0〜9999 の数で入れてください');
      if (mr.start === null || mr.start === undefined) mr.start = n;
      mr.current = n;
    } else if (action === 'reset') {
      Object.assign(mr, NO_MATCHES, { start: mr.current });
    } else throw new Error('知らない操作です');
    this.config.update({ mr });
    return this.s.mr;
  }
}
