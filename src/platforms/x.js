// X(旧 Twitter)への投稿(X API v2)。
// ・ログイン: OAuth 2.0 + PKCE。X の開発者サイトで「ネイティブアプリ」として登録した Client ID を使う
// ・投稿: 画像をアップロード → 文章と画像を投稿
// ・料金: 使った分だけ払う方式(下の X_PRICES)
// X には配信のチャットを読む API や、配信タイトルを変える API はない。
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { request, postForm, HttpError } from '../util/http.js';
import { createLogger } from '../util/log.js';
import { YEN_PER_DOLLAR } from '../analysis/price.js';
import { randomId, xWeightedLength, X_MAX_WEIGHT, containsUrl } from '../util/text.js';

const log = createLogger('X');

// 公式の料金表(https://docs.x.com/x-api/getting-started/pricing)で確かめた値段。ドル。
// 自分の投稿を読むのは、開発者アプリの持ち主なら 0.001 と安いが、持ち主かどうかはわからないので高いほうで見こむ
export const X_PRICES = { checked: '2026-12-29', post: 0.015, postWithUrl: 0.2, readPost: 0.005, readUser: 0.01 };
const FIND_POSTS = 5; // アーカイブを探すときに読む、自分の投稿の数
const yen = (dollars) => Math.round(dollars * YEN_PER_DOLLAR * 10) / 10;
export const FIND_MAX_YEN = Math.ceil(yen(FIND_POSTS * X_PRICES.readPost + X_PRICES.readUser));

const DEFAULT_URLS = {
  authorize: 'https://x.com/i/oauth2/authorize',
  token: 'https://api.x.com/2/oauth2/token',
  api: 'https://api.x.com/2',
};
export const X_SCOPES = ['tweet.read', 'tweet.write', 'users.read', 'media', 'offline.access'];

export class X extends EventEmitter {
  constructor({ config, bus, fetchImpl = globalThis.fetch, urls = {}, port }) {
    super();
    this.config = config;
    this.bus = bus;
    this.fetchImpl = fetchImpl;
    this.urls = { ...DEFAULT_URLS, ...urls };
    this.port = port;
    this.pendingAuth = new Map();
  }

  get redirectUri() {
    return `http://127.0.0.1:${this.port}/auth/x/callback`;
  }

  status(status, detail = '') {
    this.bus.setPlatform('x', status, detail);
  }

  isLoggedIn() {
    return Boolean(this.config.getSecret('xRefreshToken') || this.config.getSecret('xAccessToken'));
  }

  beginLogin() {
    const clientId = this.config.settings.x.clientId;
    if (!clientId) throw new Error('先に X の Client ID を入れてください(手順は docs/setup.md)');
    const state = randomId(16);
    const verifier = randomId(48);
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    this.pendingAuth.set(state, { verifier, at: Date.now() });
    const u = new URL(this.urls.authorize);
    u.search = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: this.redirectUri,
      scope: X_SCOPES.join(' '),
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    }).toString();
    return { authUrl: u.toString() };
  }

  async finishLogin(query) {
    const entry = this.pendingAuth.get(query.state);
    if (!entry || Date.now() - entry.at > 10 * 60 * 1000) throw new Error('ログインの手続きが古いか、正しくありません。パネルからやり直してください');
    this.pendingAuth.delete(query.state);
    if (query.error) throw new Error(`X で許可されませんでした: ${query.error}`);
    const tok = await postForm(this.urls.token, {
      code: query.code,
      grant_type: 'authorization_code',
      client_id: this.config.settings.x.clientId,
      redirect_uri: this.redirectUri,
      code_verifier: entry.verifier,
    }, { fetchImpl: this.fetchImpl });
    this.saveTokens(tok);
    const me = await this.api('GET', '/users/me');
    this.config.update({ x: { username: me.data?.username || '', userId: me.data?.id || '' } });
    this.status('ok', `@${me.data?.username} で投稿できます`);
    log.info('ログインしました');
  }

  saveTokens(tok) {
    this.config.setSecret('xAccessToken', tok.access_token);
    if (tok.refresh_token) this.config.setSecret('xRefreshToken', tok.refresh_token);
    this.config.update({ x: { tokenExpiresAt: Date.now() + (tok.expires_in || 7200) * 1000 } });
  }

  logout() {
    this.config.setSecret('xAccessToken', '');
    this.config.setSecret('xRefreshToken', '');
    this.config.update({ x: { username: '', userId: '', tokenExpiresAt: 0 } });
    this.status('off', 'ログアウトしました');
  }

  async token() {
    const exp = this.config.settings.x.tokenExpiresAt || 0;
    if (Date.now() < exp - 2 * 60 * 1000 && this.config.getSecret('xAccessToken')) return this.config.getSecret('xAccessToken');
    const rt = this.config.getSecret('xRefreshToken');
    if (!rt) throw new Error('X にログインしていません');
    try {
      // X の更新用トークンは使うたびに新しくなる
      const tok = await postForm(this.urls.token, { grant_type: 'refresh_token', refresh_token: rt, client_id: this.config.settings.x.clientId }, { fetchImpl: this.fetchImpl });
      this.saveTokens(tok);
      return tok.access_token;
    } catch (err) {
      if (err instanceof HttpError && (err.status === 400 || err.status === 401)) {
        this.status('error', 'ログインの期限が切れました。もう一度ログインしてください');
        throw new Error('X のログインの期限が切れました。もう一度ログインしてください');
      }
      throw err;
    }
  }

  async api(method, path, { json, form } = {}) {
    const token = await this.token();
    const headers = { Authorization: `Bearer ${token}` };
    let body;
    if (json !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(json);
    } else if (form) {
      body = form;
    }
    return (await request(`${this.urls.api}${path}`, { method, headers, body, fetchImpl: this.fetchImpl, timeoutMs: 60000 })).data;
  }

  // 投稿する前の確かめ(文字数と、URL があると高くなること)
  check(text) {
    const weight = xWeightedLength(text);
    const hasUrl = containsUrl(text);
    return { weight, max: X_MAX_WEIGHT, tooLong: weight > X_MAX_WEIGHT, hasUrl, yen: yen(hasUrl ? X_PRICES.postWithUrl : X_PRICES.post), checked: X_PRICES.checked, yenPerDollar: YEN_PER_DOLLAR, findMaxYen: FIND_MAX_YEN };
  }

  // X ライブのアーカイブ(配信の投稿)を、自分の最近の投稿から探す。
  // 読むだけでも料金がかかる(FIND_MAX_YEN)
  async findLiveArchivePost({ since } = {}) {
    let uid = this.config.settings.x.userId;
    if (!uid) {
      const me = await this.api('GET', '/users/me');
      uid = me.data?.id;
      if (uid) this.config.update({ x: { userId: uid, username: me.data?.username || this.config.settings.x.username } });
    }
    if (!uid) throw new Error('X のユーザー情報が取れません');
    let res;
    try {
      res = await this.api('GET', `/users/${encodeURIComponent(uid)}/tweets?max_results=${FIND_POSTS}&exclude=replies,retweets&post.fields=created_at,entities`);
    } catch (err) {
      if (!(err instanceof HttpError) || err.status !== 400) throw err;
      res = await this.api('GET', `/users/${encodeURIComponent(uid)}/tweets?max_results=${FIND_POSTS}&exclude=replies,retweets&tweet.fields=created_at,entities`);
    }
    const sinceMs = since ? Date.parse(since) - 15 * 60 * 1000 : 0;
    const username = this.config.settings.x.username;
    for (const p of res.data || []) {
      const urls = (p.entities?.urls || []).map((u) => u.expanded_url || u.url || '');
      const isLive = urls.some((u) => /\/i\/broadcasts\//.test(u)) || /\/i\/broadcasts\//.test(p.text || '');
      const created = Date.parse(p.created_at || 0) || 0;
      if (isLive && created >= sinceMs) {
        return { id: p.id, url: `https://x.com/${username || 'i'}/status/${p.id}`, text: p.text || '', createdAt: p.created_at || null };
      }
    }
    return null;
  }

  // 投稿の URL か ID から、投稿の ID を取り出す
  static postIdFrom(input) {
    const s = String(input || '').trim();
    if (/^\d{5,20}$/.test(s)) return s;
    const m = s.match(/(?:x|twitter)\.com\/[^/]+\/status(?:es)?\/(\d{5,20})/i);
    return m ? m[1] : null;
  }

  // mode: 'quote'(本文の最後に URL を付けて引用の形にする。URL 付きの料金)
  //       'reply'(アーカイブへの返信) / 'plain'(ふつうの投稿)
  composeText(text, { mode = 'plain', target = null } = {}) {
    const t = String(text || '').trim();
    if (mode === 'quote' && target?.url) return `${t}\n${target.url}`;
    return t;
  }

  async post({ text, imagePng = null, mode = 'plain', target = null }) {
    if ((mode === 'quote' || mode === 'reply') && !target?.id) throw new Error('引用・返信するアーカイブの投稿が決まっていません');
    const t = this.composeText(text, { mode, target });
    if (!t) throw new Error('投稿する文章が空です');
    const c = this.check(t);
    if (c.tooLong && !this.config.settings.x.allowLong) throw new Error(`文字数が多すぎます(${c.weight}/${c.max}。日本語は1文字=2、URL は 23 と数えます)`);
    let mediaId = null;
    if (imagePng) {
      if (imagePng.length > 5 * 1024 * 1024) throw new Error('画像が 5MB をこえています');
      const form = new FormData();
      form.append('media', new Blob([imagePng], { type: 'image/png' }), 'result.png');
      form.append('media_category', 'tweet_image');
      const up = await this.api('POST', '/media/upload', { form });
      mediaId = up.data?.id || up.media_id_string || null;
      if (!mediaId) throw new Error('画像のアップロードの返事が読めません');
    }
    const payload = { text: t };
    if (mediaId) payload.media = { media_ids: [String(mediaId)] };
    if (mode === 'reply') payload.reply = { in_reply_to_tweet_id: String(target.id) };
    const res = await this.api('POST', '/tweets', { json: payload });
    const id = res.data?.id;
    const username = this.config.settings.x.username;
    log.info('投稿しました');
    return { id, url: id && username ? `https://x.com/${username}/status/${id}` : null, hasUrl: c.hasUrl };
  }

  async startIfReady() {
    const s = this.config.settings.x;
    if (!s.api || !s.enabled) return this.status('off', '使わない設定です');
    if (!this.isLoggedIn()) return this.status('off', '投稿にはログインが必要です(配信そのものは配信ソフトがします)');
    this.status('ok', `@${s.username || '?'} で投稿できます`);
  }
}
