// 配信中だけ、YouTube の自分の配信のチャット・視聴者数・アラートを取りに行く。
// YouTube には1日の上限があるので、使った分を数えて、長い配信でも最後まで足りるように間をあける。
import fs from 'node:fs';
import { normalizeYouTubeMessage } from '../platforms/youtube.js';
import { sleep } from '../util/http.js';
import { createLogger } from '../util/log.js';

const log = createLogger('YouTube ライブ');

const COST = { find: 1, viewers: 1, chat: 5 };
const LIMIT = 9500; // 1日10,000のうち、ここまで。残りは、投稿できたかを見る分
const HOUR = 3600000;
const TIMING = { find: 30000, findSlow: 120000, findFast: 10 * 60000, viewers: 60000, chatMin: 5000, chatMax: 120000, retry: 30000, retryMax: 300000, off: 5000, past: 60000, hidden: 15000 };
const KEEP_PAST = 40; // つないだときに出す、それまでのチャットの数
const KEEP_IDS = 3000;
const CHAT_OFF = 'この YouTube の配信は、チャットがオフです';

// 上限が戻る日の区切り(太平洋時間の0時)
const dayOf = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(ms);

export const reasonOf = (err) => err?.body?.error?.errors?.[0]?.reason || '';

// チャットを次に聞くまでの時間。残りの分を、7時間の配信(過ぎそうなら、あと2時間半)で割る。
// チャットが動いているときは早めるが、半分使ったら、配分を守るほうを先にする
export function chatPace({ used, elapsed, busy, ask = 0 }, { chatMin, chatMax } = TIMING) {
  const calls = Math.max(1, (LIMIT - used) / COST.chat);
  const ms = (Math.max(2.5 * HOUR, 7 * HOUR - elapsed) / calls) * (busy && used < LIMIT / 2 ? 0.6 : 1);
  return Math.max(ask, Math.min(chatMax, Math.max(chatMin, ms)));
}

export class YouTubeLive {
  constructor({ config, bus, youtube, onAlert = () => {}, refused = () => false, renew = () => {}, file = null, off = false, timing = {} }) {
    this.config = config;
    this.bus = bus;
    this.youtube = youtube;
    this.refused = refused; // かんたん配信で、YouTube に送れなかったか
    this.renew = renew; // かんたん配信で、YouTube だけをつなぎ直す
    this.onAlert = onAlert;
    this.file = file;
    this.timing = { ...TIMING, ...timing };
    this.live = null; // { id, chatId, token }
    this.seen = new Set();
    this.use = { day: '', used: 0 };
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (typeof saved.day === 'string' && Number.isFinite(saved.used)) this.use = { day: saved.day, used: saved.used };
    } catch {
      // はじめて使う
    }
    if (off) return;
    bus.on('state', (s) => {
      if (s.streaming && !this.run && !this.closed) this.start();
      else if (!s.streaming && this.run) this.stop();
    });
  }

  // 配信していて、YouTube に聞くことがあるか。ほかの配信ソフトの送り先は見えないので、ログインしていれば聞く
  wanted() {
    const s = this.config.settings;
    return this.youtube.isLoggedIn() && (s.broadcast.software !== 'studio' || s.studio.toYoutube);
  }

  // チャットを打つ所と、見る所。配信が見つかっていなければ、ライブの管理画面
  links() {
    const id = this.live?.id;
    if (!id) return { chat: 'https://www.youtube.com/livestreaming', watch: 'https://www.youtube.com/livestreaming' };
    const v = encodeURIComponent(id);
    return { chat: `https://www.youtube.com/live_chat?is_popout=1&v=${v}`, watch: `https://www.youtube.com/watch?v=${v}` };
  }

  // 映像を待っている枠があるか。ログインしていないか、聞けないときは null
  async ready() {
    if (!this.youtube.isLoggedIn() || this.used >= LIMIT) return null;
    this.spend(COST.find);
    return Boolean(await this.youtube.readyBroadcast().catch((err) => (log.warn('YouTube の枠を見られませんでした', err.message), null)));
  }

  // ---- 1日の上限 ----
  get used() {
    return this.use.day === dayOf(Date.now()) ? this.use.used : 0;
  }

  spend(n) {
    this.use = { day: dayOf(Date.now()), used: this.used + n };
    if (!this.file) return;
    try {
      fs.writeFileSync(this.file, JSON.stringify(this.use));
    } catch {
      // 数えられなくても、読むのは続ける
    }
  }

  ask(cost, what) {
    this.spend(cost);
    return what({ signal: this.run.signal });
  }

  // ---- くり返し ----
  start() {
    this.run = new AbortController();
    this.startedAt = Date.now();
    this.slot = null; // 前に聞いたとき、映像を待っていた枠
    const { signal } = this.run;
    this.loop(signal).catch((err) => {
      if (!signal.aborted) log.warn('YouTube のチャットを読むのをやめました', err.message);
    });
  }

  stop() {
    const run = this.run;
    this.run = null;
    run?.abort();
    this.lose();
  }

  close() {
    this.closed = true;
    this.stop();
  }

  show(patch) {
    const { on, note, hidden } = this.bus.state.youtubeLive;
    const next = { on, note, hidden: false, ...patch };
    if (next.on !== on || next.note !== note || next.hidden !== hidden) this.bus.setState({ youtubeLive: next });
  }

  // hidden: 映像は送っているのに、まだ公開されていない
  lose(note = '', hidden = false) {
    this.live = null;
    this.show({ on: false, note, hidden });
    if (this.bus.state.viewers.youtube !== null) this.bus.setState({ viewers: { youtube: null } });
  }

  async loop(signal) {
    let fails = 0;
    const t = this.timing;
    while (!signal.aborted) {
      let wait;
      try {
        if (!this.wanted()) {
          this.lose();
          wait = t.off;
        } else if (this.used >= LIMIT) {
          this.lose('YouTube に1日に聞ける回数を使い切りました。日本時間の16時か17時に戻ります');
          wait = t.retryMax;
        } else {
          wait = this.live ? await this.step() : await this.find();
          if (fails && this.live) this.show({ note: this.live.chatOff ? CHAT_OFF : '' });
          fails = 0;
        }
      } catch (err) {
        if (signal.aborted) return;
        wait = this.trouble(err, fails++);
      }
      await sleep(wait, signal);
    }
  }

  // 自分の配信を探す。YouTube の画面で「ライブ配信を開始」を押すまで見つからないこともある
  async find() {
    const t = this.timing;
    const found = await this.ask(COST.find, (o) => this.youtube.activeBroadcast(o));
    if (!found) {
      const software = this.config.settings.broadcast.software;
      const refused = this.refused();
      const late = Date.now() - this.startedAt >= t.hidden; // 始めてすぐは、YouTube の用意を待つ
      this.lose(software !== 'studio' ? '' : refused ? 'YouTube に映像を送れていません。「配信ソフト・送り先」の「送り先」に、理由と「もう一度つなぐ」が出ています' : 'YouTube の配信が、まだ見つかりません。YouTube の画面に「ライブ配信を開始」が出ていたら、押してください', software === 'studio' && !refused && late);
      if (software === 'studio' && !refused && late) await this.nudge();
      return Date.now() - this.startedAt < t.findFast ? t.find : t.findSlow;
    }
    const now = Date.now();
    // 同じ配信にもう一度つないだときは、続きから
    this.live = { ...found, token: this.last?.id === found.id ? this.last.token : null, chatAt: now, viewersAt: now, busyAt: 0, chatOff: !found.chatId };
    this.last = this.live;
    this.show({ on: true, note: found.chatId ? '' : CHAT_OFF });
    log.info('YouTube の配信を見つけました');
    return 0;
  }

  // 枠があるのに始まらない。画面を開くのが、映像より遅かった。枠ごとに1回だけ、つなぎ直す
  async nudge() {
    const slot = await this.ask(COST.find, (o) => this.youtube.readyBroadcast(o));
    const again = slot && slot.id === this.slot?.id;
    this.slot = slot;
    if (!again || !slot.auto || this.nudged === slot.id) return;
    this.nudged = slot.id;
    log.info('YouTube の枠が始まらないので、YouTube だけつなぎ直します');
    this.renew();
  }

  // 時間が来たものを聞いて、次までの時間を返す
  async step() {
    const { live, timing: t } = this;
    const { chat, alerts } = this.config.settings.youtube;
    const reading = (chat || alerts) && !live.chatOff;
    if (reading && Date.now() >= live.chatAt) await this.readChat();
    if (this.live !== live) return t.find; // 配信が終わっていた
    if (Date.now() >= live.viewersAt) {
      live.viewersAt = Date.now() + t.viewers;
      const youtube = await this.ask(COST.viewers, (o) => this.youtube.liveViewers(live.id, o));
      if (this.live === live && this.bus.state.viewers.youtube !== youtube) this.bus.setState({ viewers: { youtube } });
    }
    const next = Math.min(live.viewersAt, reading && !live.chatOff ? live.chatAt : Infinity);
    return Math.min(Math.max(0, next - Date.now()), t.off); // 設定を変えたときに、長く待たせない
  }

  async readChat() {
    const { live, timing: t } = this;
    const asked = Date.now();
    live.chatAt = asked + t.retry; // 失敗したとき
    let res;
    try {
      res = await this.ask(COST.chat, (o) => this.youtube.chatPage(live.chatId, live.token, o));
    } catch (err) {
      const reason = reasonOf(err);
      if (reason === 'liveChatEnded') return this.lose();
      if (reason === 'liveChatDisabled' || reason === 'liveChatNotFound') {
        live.chatOff = true;
        return this.show({ note: CHAT_OFF });
      }
      if (reason === 'pageTokenInvalid') {
        live.token = null; // はじめから読み直す。同じものは seen で除く
        return;
      }
      if (reason === 'rateLimitExceeded') return; // 早すぎた。間をあけてもう一度
      throw err;
    }
    const first = !live.token;
    if (res.nextPageToken) live.token = res.nextPageToken;
    this.deliver(res.items || [], first, live);
    if (res.offlineAt) return this.lose();
    live.chatAt = asked + chatPace({ used: this.used, elapsed: asked - this.startedAt, busy: asked - live.busyAt < 2 * 60000, ask: Number(res.pollingIntervalMillis) || 0 }, t);
  }

  deliver(items, first, live) {
    const { chat, alerts } = this.config.settings.youtube;
    const old = Date.now() - this.timing.past;
    const list = items.filter((x) => x?.id && !this.seen.has(x.id)).map((x) => {
      this.seen.add(x.id);
      return normalizeYouTubeMessage(x);
    });
    while (this.seen.size > KEEP_IDS) this.seen.delete(this.seen.values().next().value);
    for (const m of first ? list.slice(-KEEP_PAST) : list) {
      const past = first && (m.chat || m.alert)?.time < old;
      if (m.chat && chat) this.bus.publish('chat', past ? { ...m.chat, past } : m.chat);
      if (m.alert && alerts && !past) this.onAlert(m.alert);
      if (!past) live.busyAt = Date.now();
    }
  }

  // うまくいかなかった。理由を出して、間をあけてもう一度
  trouble(err, fails) {
    const { retry, retryMax } = this.timing;
    const reason = reasonOf(err);
    if (reason === 'quotaExceeded' || reason === 'dailyLimitExceeded') {
      this.spend(Math.max(0, LIMIT - this.used));
      return 0;
    }
    if (!fails) log.warn('YouTube のチャットと視聴者数を読めませんでした', err.message);
    const known = { liveStreamingNotEnabled: 'このチャンネルは、YouTube のライブがまだ使えません', insufficientPermissions: '「ログイン・連携」で YouTube にログインし直して、権限の印を2つとも付けてください', accessNotConfigured: 'Google Cloud で「YouTube Data API v3」が有効になっていません(手順書の 7-1)' };
    this.show({ note: `YouTube のチャットと視聴者数を読めません。${known[reason] || (this.youtube.isLoggedIn() && !/期限/.test(err.message) ? '自動でもう一度試します' : '「ログイン・連携」で YouTube にログインし直してください')}` });
    if (this.bus.state.viewers.youtube !== null) this.bus.setState({ viewers: { youtube: null } }); // 古い数を出しつづけない
    return Math.min(retryMax, retry * 2 ** Math.min(fails, 5));
  }
}
