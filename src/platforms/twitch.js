// Twitch との連携。
// ・ログイン: 「デバイスコード方式」。パネルに出る短いコードを twitch.tv/activate に入れるだけ
//   (このツールが Twitch のパスワードを見ることはない)
// ・チャットとアラート: EventSub(WebSocket で Twitch から出来事が届く仕組み)
// ・配信開始時: タイトルとカテゴリー(ゲーム)を書きかえる
import { EventEmitter } from 'node:events';
import { request, postForm, revoke, sleep, HttpError } from '../util/http.js';
import { createLogger } from '../util/log.js';

const log = createLogger('Twitch');

export const TWITCH_SCOPES = [
  'channel:manage:broadcast', // タイトルとカテゴリーの変更
  'moderator:read:followers', // フォローのアラート
  'channel:read:subscriptions', // サブスクのアラート
  'bits:read', // ビッツのアラート
  'channel:read:redemptions', // チャンネルポイントのアラート
  'user:read:chat', // チャットを読む
  'user:write:chat', // チャットを打つ
];

// かんたん配信を選んでいるときだけ、配信の鍵を受け取る許可も求める
// このツールの Client ID(公開してよい番号。秘密の値ではない)。自分のアプリを使う人は、設定の twitch.clientId に入れる
const CLIENT_ID = '4tft6hf0f0hy8bkdxlf7nepr44h4y8';
const KEY_SCOPE = 'channel:read:stream_key';

const DEFAULT_URLS = {
  id: 'https://id.twitch.tv',
  api: 'https://api.twitch.tv/helix',
  eventsub: 'wss://eventsub.wss.twitch.tv/ws',
  emote: 'https://static-cdn.jtvnw.net/emoticons/v2',
};

const VALIDATE_EVERY = 60 * 60 * 1000;
const CHAT_MAX = 500;
const DROPPED = {
  msg_duplicate: '同じ文を続けて送れません(30秒待つか、文を少し変えてください)',
  slow_mode: '低速モードです。少し待ってから送ってください',
  emote_only_mode: 'エモートだけのモードになっています',
  automod_held: 'Twitch の自動の見張り(AutoMod)が、この文を止めています',
  channel_settings: 'チャンネルの設定で止められる言葉が入っています',
};

// 打ったチャットを送れる形にする。送れないものは、理由をつけて断る
export function cleanChat(text) {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!t) throw new Error('チャットの文が空です');
  if ([...t].length > CHAT_MAX) throw new Error(`長すぎます(${CHAT_MAX}文字まで)`);
  if (t.startsWith('/')) throw new Error('「/」で始まる命令は、ここからは使えません。Twitch の画面で打ってください');
  return t;
}

// EventSub のチャットを、このツール共通の形に直す
export function normalizeTwitchChat(e, emoteBase = DEFAULT_URLS.emote) {
  const parts = [];
  for (const f of e.message?.fragments || []) {
    if (f.type === 'emote' && f.emote?.id) {
      parts.push({ type: 'emote', name: f.text, url: `${emoteBase}/${encodeURIComponent(f.emote.id)}/default/dark/2.0` });
    } else if (f.text) {
      parts.push({ type: 'text', text: f.text });
    }
  }
  const badges = (e.badges || []).map((b) => b.set_id);
  return {
    id: `tw-${e.message_id}`,
    platform: 'twitch',
    user: {
      name: e.chatter_user_name || e.chatter_user_login,
      login: e.chatter_user_login,
      color: /^#[0-9a-f]{6}$/i.test(e.color || '') ? e.color : null,
      badges,
      isOwner: badges.includes('broadcaster'),
      isMod: badges.includes('moderator'),
      isMember: badges.includes('subscriber'),
    },
    parts,
    text: parts.filter((p) => p.type === 'text').map((p) => p.text).join('').trim(),
    time: Date.now(),
  };
}

// EventSub のアラートを共通の形に直す。読み上げや表示に使わないもの(ギフトの受け取り側)は null
export function normalizeTwitchAlert(type, e) {
  const base = { platform: 'twitch', time: Date.now() };
  const tier = e.tier ? String(Number(e.tier) / 1000) : null;
  switch (type) {
    case 'channel.follow':
      return { ...base, type: 'follow', user: e.user_name };
    case 'channel.subscribe':
      if (e.is_gift) return null;
      return { ...base, type: 'sub', user: e.user_name, tier };
    case 'channel.subscription.message':
      return { ...base, type: 'sub', user: e.user_name, tier, months: e.cumulative_months, message: e.message?.text || '' };
    case 'channel.subscription.gift':
      return { ...base, type: 'gift', user: e.is_anonymous ? '匿名さん' : e.user_name, count: e.total, tier };
    case 'channel.cheer':
      return { ...base, type: 'cheer', user: e.is_anonymous ? '匿名さん' : e.user_name, amount: String(e.bits), message: e.message || '' };
    case 'channel.raid':
      return { ...base, type: 'raid', user: e.from_broadcaster_user_name, count: e.viewers };
    case 'channel.channel_points_custom_reward_redemption.add':
      return { ...base, type: 'redeem', user: e.user_name, reward: e.reward?.title || '', message: e.user_input || '' };
    default:
      return null;
  }
}

export class Twitch extends EventEmitter {
  constructor({ config, bus, fetchImpl = globalThis.fetch, WebSocketImpl = globalThis.WebSocket, urls = {} }) {
    super();
    this.config = config;
    this.bus = bus;
    this.fetchImpl = fetchImpl;
    this.WebSocketImpl = WebSocketImpl;
    this.urls = { ...DEFAULT_URLS, ...urls };
    this.ws = null;
    this.sessionId = null;
    this.watchdog = null;
    this.seen = new Set();
    this.seenOrder = [];
    this.login = null; // 進行中のデバイスコードのログイン
    this.stopped = false;
    this.scopes = null; // もらっている許可。確かめるまでは null
    this.validateTimer = null;
  }

  get clientId() {
    return this.config.settings.twitch.clientId || CLIENT_ID;
  }

  get user() {
    const t = this.config.settings.twitch;
    return t.userId ? { id: t.userId, login: t.login, name: t.displayName } : null;
  }

  isLoggedIn() {
    return Boolean(this.config.getSecret('twitchAccessToken') && this.user);
  }

  status(status, detail = '') {
    this.bus.setPlatform('twitch', status, detail);
  }

  // ---- ログイン(デバイスコード方式) ----
  async startDeviceLogin() {
    const res = await postForm(`${this.urls.id}/oauth2/device`, { client_id: this.clientId, scopes: this.wantScopes().join(' ') }, { fetchImpl: this.fetchImpl });
    const loginId = Symbol('login');
    this.login = loginId;
    const info = { userCode: res.user_code, verificationUri: res.verification_uri, expiresIn: res.expires_in };
    this.status('waiting', `twitch.tv/activate でコード ${res.user_code} を入れてください`);
    this.pollDevice(loginId, res).catch((err) => {
      if (this.login === loginId) {
        this.login = null;
        this.status('error', err.message);
        log.error('ログインできませんでした', err);
      }
    });
    return info;
  }

  async pollDevice(loginId, dev) {
    const deadline = Date.now() + dev.expires_in * 1000;
    let interval = Math.max(1, dev.interval || 5) * 1000;
    while (Date.now() < deadline) {
      await sleep(interval);
      if (this.login !== loginId) return; // 取り消された
      try {
        const tok = await postForm(`${this.urls.id}/oauth2/token`, {
          client_id: this.clientId,
          scopes: this.wantScopes().join(' '),
          device_code: dev.device_code,
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        }, { fetchImpl: this.fetchImpl });
        this.saveTokens(tok);
        this.login = null;
        await this.loadUser();
        log.info(`${this.user.name} としてログインしました`);
        this.watchToken();
        this.connectEventSub();
        return;
      } catch (err) {
        const msg = String(err.body?.message || err.message);
        if (/authorization_pending/.test(msg)) continue;
        if (/slow_down/.test(msg)) {
          interval += 5000;
          continue;
        }
        throw new Error(`ログインできませんでした: ${msg}`);
      }
    }
    throw new Error('コードの有効期限が切れました。もう一度「Twitch にログイン」を押してください');
  }

  saveTokens(tok) {
    this.config.setSecret('twitchAccessToken', tok.access_token);
    if (tok.refresh_token) this.config.setSecret('twitchRefreshToken', tok.refresh_token);
    this.config.update({ twitch: { tokenExpiresAt: Date.now() + (tok.expires_in || 3600) * 1000 } });
  }

  // PC の中の合い鍵を消してから、Twitch に許可の取り消しを送る。取り消せたかを返す(届かなくても、ログアウトはできている)
  async logout() {
    const token = this.config.getSecret('twitchAccessToken');
    this.login = null;
    this.disconnect();
    this.scopes = null;
    this.config.setSecret('twitchAccessToken', '');
    this.config.setSecret('twitchRefreshToken', '');
    this.config.update({ twitch: { userId: '', login: '', displayName: '', tokenExpiresAt: 0 } });
    this.bus.setState({ chatSend: 'off' });
    this.status('off', 'ログアウトしました');
    return { revoked: !token || (await revoke(`${this.urls.id}/oauth2/revoke`, { client_id: this.clientId, token }, this.fetchImpl)) };
  }

  async refresh() {
    const rt = this.config.getSecret('twitchRefreshToken');
    if (!rt) throw new Error('もう一度 Twitch にログインしてください');
    try {
      const tok = await postForm(`${this.urls.id}/oauth2/token`, { client_id: this.clientId, grant_type: 'refresh_token', refresh_token: rt }, { fetchImpl: this.fetchImpl });
      this.saveTokens(tok);
    } catch (err) {
      if (err instanceof HttpError && (err.status === 400 || err.status === 401)) {
        this.status('error', 'ログインの期限が切れました。もう一度ログインしてください');
        throw new Error('Twitch のログインの期限が切れました。もう一度ログインしてください');
      }
      throw err;
    }
  }

  async token() {
    const exp = this.config.settings.twitch.tokenExpiresAt || 0;
    if (Date.now() > exp - 5 * 60 * 1000) await this.refresh();
    return this.config.getSecret('twitchAccessToken');
  }

  async helix(method, pathAndQuery, body) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await this.token();
      try {
        const headers = { Authorization: `Bearer ${token}`, 'Client-Id': this.clientId };
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        const res = await request(`${this.urls.api}${pathAndQuery}`, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
          fetchImpl: this.fetchImpl,
        });
        return res.data;
      } catch (err) {
        if (err instanceof HttpError && err.status === 401 && attempt === 0) {
          await this.refresh();
          continue;
        }
        throw err;
      }
    }
    throw new Error('Twitch に受け付けてもらえませんでした');
  }

  // トークンがまだ使えるかと、もらっている許可を確かめる(Twitch の決まりで、起動のときと1時間ごと)
  async validate() {
    for (let attempt = 0; attempt < 2 && this.isLoggedIn(); attempt++) {
      try {
        const token = await this.token();
        const res = await request(`${this.urls.id}/oauth2/validate`, { headers: { Authorization: `OAuth ${token}` }, fetchImpl: this.fetchImpl });
        if (token !== this.config.getSecret('twitchAccessToken')) return; // 待つあいだにログインし直した
        this.scopes = Array.isArray(res.data?.scopes) ? res.data.scopes : [];
        break;
      } catch (err) {
        if (!(err instanceof HttpError && err.status === 401 && attempt === 0)) {
          log.warn('Twitch のログインを確かめられませんでした', err.message);
          break;
        }
        try {
          await this.refresh();
        } catch (e) {
          log.warn('Twitch のログインを作り直せませんでした', e.message);
          break;
        }
      }
    }
    this.bus.setState({ chatSend: this.chatSend() });
  }

  watchToken() {
    clearInterval(this.validateTimer);
    this.validateTimer = setInterval(() => this.validate(), VALIDATE_EVERY);
    this.validateTimer.unref?.();
    return this.validate();
  }

  wantScopes() {
    return this.config.settings.broadcast?.software === 'studio' ? [...TWITCH_SCOPES, KEY_SCOPE] : TWITCH_SCOPES;
  }

  // 配信の鍵(ストリームキー)。保存せず、配信のたびに受け取る
  async streamKey() {
    if (!this.isLoggedIn()) throw new Error('Twitch にログインしていません。「ログイン・連携」→「Twitch」でログインしてください');
    if (this.scopes && !this.scopes.includes(KEY_SCOPE)) throw new Error('Twitch に配信するには、もう一度 Twitch にログインしてください(配信の鍵を受け取る許可が要ります)');
    const res = await this.helix('GET', `/streams/key?broadcaster_id=${encodeURIComponent(this.user.id)}`);
    const key = res.data?.[0]?.stream_key;
    if (!key) throw new Error('Twitch から配信の鍵を受け取れませんでした');
    return key;
  }

  chatSend() {
    if (!this.config.settings.twitch.enabled || !this.isLoggedIn()) return 'off';
    return !this.scopes || this.scopes.includes('user:write:chat') ? 'ok' : 'scope';
  }

  // 自分のチャンネルのチャットに書きこむ。送れた文は、ほかの人の文と同じように EventSub から戻ってくる
  async sendChat(text) {
    const message = cleanChat(text);
    const can = this.chatSend();
    if (can === 'off') throw new Error('Twitch にログインしていません');
    if (can === 'scope') throw new Error('チャットを打つには、もう一度 Twitch にログインしてください');
    let r;
    try {
      const res = await this.helix('POST', '/chat/messages', { broadcaster_id: this.user.id, sender_id: this.user.id, message });
      r = res.data?.[0];
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;
      if (!err.status) throw new Error('Twitch から返事がありません。送れたかどうかは、チャットの一覧で確かめてください');
      if (err.status === 429) throw new Error('続けて送りすぎました。少し待ってください');
      if (err.status === 401) throw new Error('チャットを打つには、もう一度 Twitch にログインしてください');
      throw new Error(`Twitch に断られました(${err.status})`);
    }
    if (!r?.is_sent) throw new Error(`送れませんでした: ${DROPPED[r?.drop_reason?.code] || r?.drop_reason?.message || '理由はわかりません'}`);
    return { ok: true };
  }

  async loadUser() {
    const res = await this.helix('GET', '/users');
    const u = res.data?.[0];
    if (!u) throw new Error('Twitch のユーザー情報が取れません');
    this.config.update({ twitch: { userId: u.id, login: u.login, displayName: u.display_name } });
    return u;
  }

  // 今の視聴者数。配信が始まった直後など、Twitch がまだ配信中とみなしていないときは null
  async viewerCount() {
    if (!this.config.settings.twitch.enabled || !this.isLoggedIn()) return null;
    const res = await this.helix('GET', `/streams?user_id=${encodeURIComponent(this.user.id)}`);
    const n = res.data?.[0]?.viewer_count;
    return Number.isFinite(n) ? n : null;
  }

  async findCategoryId(name) {
    if (!name) return null;
    const exact = await this.helix('GET', `/games?name=${encodeURIComponent(name)}`);
    if (exact.data?.[0]) return { id: exact.data[0].id, name: exact.data[0].name };
    const search = await this.helix('GET', `/search/categories?query=${encodeURIComponent(name)}&first=1`);
    if (search.data?.[0]) return { id: search.data[0].id, name: search.data[0].name };
    return null;
  }

  // 配信タイトルとカテゴリーを書きかえる
  async updateChannel({ title, category }) {
    if (!this.isLoggedIn()) throw new Error('Twitch にログインしていません');
    const body = {};
    if (title) body.title = title.slice(0, 140);
    let found = null;
    if (category) {
      found = await this.findCategoryId(category);
      if (found) body.game_id = found.id;
    }
    await this.helix('PATCH', `/channels?broadcaster_id=${encodeURIComponent(this.user.id)}`, body);
    return { title: body.title, category: found?.name || null, categoryId: found?.id || null, categoryMissing: Boolean(category && !found) };
  }

  // ---- EventSub(チャットとアラート) ----
  connectEventSub(url = this.urls.eventsub, { isReconnect = false } = {}) {
    if (!this.isLoggedIn()) return;
    this.stopped = false;
    const ws = new this.WebSocketImpl(url);
    const old = this.ws;
    this.ws = ws;
    this.pendingReconnect = isReconnect;
    // つなぎ直しのあいだ、新しいほうが「ようこそ」を言うまでは古いほうにも知らせが届く。取りこぼさないよう受け取る
    this.retiring = isReconnect ? old : null;
    ws.addEventListener('message', (ev) => {
      let msg;
      try {
        msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'));
      } catch {
        return;
      }
      this.onEventSub(ws, msg, old).catch((err) => log.error('EventSub の処理で問題が起きました', err));
    });
    ws.addEventListener('close', () => {
      if (ws !== this.ws) return; // つなぎ直しで古いほうを閉じた
      clearTimeout(this.watchdog);
      if (this.stopped) return;
      this.status('error', 'Twitch との接続が切れました。つなぎ直します');
      setTimeout(() => {
        if (!this.stopped && this.ws === ws) this.connectEventSub();
      }, 3000).unref?.();
    });
    ws.addEventListener('error', () => {});
  }

  resetWatchdog(seconds) {
    clearTimeout(this.watchdog);
    this.keepaliveSec = seconds || this.keepaliveSec || 10;
    this.watchdog = setTimeout(() => {
      log.warn('Twitch から一定時間なにも届かないので、つなぎ直します');
      const ws = this.ws;
      this.ws = null;
      try {
        ws?.close();
      } catch {
        // 閉じられなくても続ける
      }
      this.connectEventSub();
    }, (this.keepaliveSec + 10) * 1000);
    this.watchdog.unref?.();
  }

  async onEventSub(ws, msg, oldWs) {
    const type = msg.metadata?.message_type;
    if (ws !== this.ws) {
      // 退く途中の接続からは、知らせ(チャット・アラート)だけ受け取る。重なりは message_id で除く
      if (ws === this.retiring && type === 'notification') this.handleNotification(msg);
      return;
    }
    if (type === 'session_welcome') {
      this.sessionId = msg.payload.session.id;
      this.resetWatchdog(msg.payload.session.keepalive_timeout_seconds);
      if (oldWs && oldWs !== ws) {
        if (this.retiring === oldWs) this.retiring = null;
        try {
          oldWs.close();
        } catch {
          // 古い接続は閉じられなくてもよい
        }
      }
      if (!this.pendingReconnect) await this.subscribeAll();
      this.status('ok', this.receiving());
      return;
    }
    this.resetWatchdog();
    if (type === 'session_reconnect') {
      this.connectEventSub(msg.payload.session.reconnect_url, { isReconnect: true });
      return;
    }
    if (type === 'revocation') {
      log.warn(`受け取りが取り消されました: ${msg.payload?.subscription?.type}`);
      return;
    }
    if (type !== 'notification') return;
    this.handleNotification(msg);
  }

  handleNotification(msg) {
    const id = msg.metadata?.message_id;
    if (id) {
      if (this.seen.has(id)) return;
      this.seen.add(id);
      this.seenOrder.push(id);
      if (this.seenOrder.length > 500) this.seen.delete(this.seenOrder.shift());
    }
    const subType = msg.payload.subscription.type;
    const e = msg.payload.event;
    const { chat, alerts } = this.config.settings.twitch;
    if (subType === 'channel.chat.message') {
      if (!chat) return;
      this.bus.publish('chat', normalizeTwitchChat(e, this.urls.emote));
      return;
    }
    if (!alerts) return;
    const alert = normalizeTwitchAlert(subType, e);
    if (alert) this.emit('alert', { id: `tw-${id || Date.now()}`, ...alert });
  }

  // 受け取るものは設定で選べる。届いた時に見分けるので、切りかえはすぐ効く
  receiving() {
    const { chat, alerts } = this.config.settings.twitch;
    const what = [chat && 'チャット', alerts && 'アラート'].filter(Boolean).join('と');
    return `${this.user.name} ${what ? `の${what}を受け取り中` : 'につながっています(チャットもアラートも受け取らない設定です)'}`;
  }

  settingsChanged() {
    if (this.ws && this.bus.state.platforms.twitch.status === 'ok') this.status('ok', this.receiving());
  }

  async subscribeAll() {
    const uid = this.user.id;
    const subs = [
      ['channel.chat.message', '1', { broadcaster_user_id: uid, user_id: uid }],
      ['channel.follow', '2', { broadcaster_user_id: uid, moderator_user_id: uid }],
      ['channel.subscribe', '1', { broadcaster_user_id: uid }],
      ['channel.subscription.message', '1', { broadcaster_user_id: uid }],
      ['channel.subscription.gift', '1', { broadcaster_user_id: uid }],
      ['channel.cheer', '1', { broadcaster_user_id: uid }],
      ['channel.raid', '1', { to_broadcaster_user_id: uid }],
      ['channel.channel_points_custom_reward_redemption.add', '1', { broadcaster_user_id: uid }],
    ];
    const failed = [];
    for (const [type, version, condition] of subs) {
      try {
        await this.helix('POST', '/eventsub/subscriptions', { type, version, condition, transport: { method: 'websocket', session_id: this.sessionId } });
      } catch (err) {
        failed.push(type);
        log.warn(`「${type}」を受け取れません(アフィリエイト以上でないと使えないものもあります)`, err.message);
      }
    }
    if (failed.length) log.info(`受け取れなかったもの: ${failed.join(', ')}`);
  }

  disconnect() {
    this.stopped = true;
    clearInterval(this.validateTimer);
    clearTimeout(this.watchdog);
    const ws = this.ws;
    this.ws = null;
    try {
      this.retiring?.close();
    } catch {
      // 閉じられなくても続ける
    }
    this.retiring = null;
    try {
      ws?.close();
    } catch {
      // 閉じられなくても続ける
    }
  }

  async startIfReady() {
    if (!this.config.settings.twitch.enabled) return this.status('off', '使わない設定です');
    if (!this.isLoggedIn()) return this.status('off', 'ログインしていません');
    try {
      await this.token();
      this.connectEventSub();
      this.watchToken();
    } catch (err) {
      this.status('error', err.message);
    }
  }
}
