// YouTube との連携(YouTube Data API v3)。
// ・ログイン: Google の「デスクトップ アプリ」用 OAuth。ブラウザで許可すると、
//   この PC(127.0.0.1)に戻ってくる。PKCE(合言葉の使い捨て)で横取りを防ぐ
// ・配信中のチャットと視聴者数: 見るだけ。いつ聞くかは stream/youtube-live.js が決める
// ・動画の投稿: 続きから送れる形(resumable)で少しずつ送る。いつ送るかは videos/uploader.js が決める
import { createHash } from 'node:crypto';
import { request, postForm, revoke, HttpError } from '../util/http.js';
import { createLogger } from '../util/log.js';
import { randomId } from '../util/text.js';

const log = createLogger('YouTube');

const DEFAULT_URLS = {
  auth: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  revoke: 'https://oauth2.googleapis.com/revoke',
  api: 'https://youtube.googleapis.com/youtube/v3',
  upload: 'https://www.googleapis.com/upload/youtube/v3/videos',
};
// 投稿と、投稿できたかを見るための権限だけ。動画を消せる権限はもらわない
export const YOUTUBE_SCOPES = ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly'];
const GAMING_CATEGORY = '20';

export function pkcePair() {
  const verifier = randomId(48);
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

// 断られた理由。知らないものは、Google の文をそのまま出す
const REASONS = {
  uploadLimitExceeded: 'YouTube の1日に投稿できる本数を超えました。明日、もう一度送ってください',
  quotaExceeded: 'YouTube API の1日の上限に達しました(日本時間の16時か17時に戻ります)',
  youtubeSignupRequired: 'この Google アカウントには、YouTube のチャンネルがありません',
  invalidTitle: '題名を YouTube が受けつけませんでした。文字を変えてください',
  invalidDescription: '説明を YouTube が受けつけませんでした。文字を変えるか、短くしてください',
  accessNotConfigured: 'Google Cloud で「YouTube Data API v3」が有効になっていません(手順書の 7-1)',
  insufficientPermissions: '投稿の権限がありません。「ログイン・連携」で YouTube にログインし直して、権限の印を2つとも付けてください',
};

function uploadError(status, body) {
  const e = body?.error || {};
  const reason = e.errors?.[0]?.reason;
  return new HttpError(REASONS[reason] || `YouTube に断られました(${status}): ${String(e.message || '理由は書かれていません').slice(0, 300)}`, { status, body: { reason } });
}

const readBody = async (res) => {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

// API のチャットを、このツール共通の形に直す。アラートになるものは alert も返す
export function normalizeYouTubeMessage(item) {
  const sn = item.snippet || {};
  const au = item.authorDetails || {};
  const user = {
    name: au.displayName || '名無し',
    login: au.channelId || '',
    color: null,
    badges: [au.isChatOwner && 'owner', au.isChatModerator && 'moderator', au.isChatSponsor && 'member', au.isVerified && 'verified'].filter(Boolean),
    isOwner: Boolean(au.isChatOwner),
    isMod: Boolean(au.isChatModerator),
    isMember: Boolean(au.isChatSponsor),
  };
  const base = { id: `yt-${item.id}`, platform: 'youtube', time: Date.parse(sn.publishedAt) || Date.now() };
  const { superChatDetails: sc, superStickerDetails: st, newSponsorDetails: ns, memberMilestoneChatDetails: mm, membershipGiftingDetails: mg } = sn;
  let text = '';
  let alert = null;
  if (sn.type === 'textMessageEvent') text = sn.textMessageDetails?.messageText ?? sn.displayMessage;
  else if (sn.type === 'superChatEvent') {
    text = sc?.userComment;
    alert = { type: 'superchat', amount: sc?.amountDisplayString || '', message: text || '' };
  } else if (sn.type === 'superStickerEvent') alert = { type: 'superchat', amount: st?.amountDisplayString || '', message: 'スーパーステッカー' };
  else if (sn.type === 'newSponsorEvent') alert = { type: 'member', tier: ns?.memberLevelName || '' };
  else if (sn.type === 'memberMilestoneChatEvent') {
    text = mm?.userComment;
    alert = { type: 'member', months: mm?.memberMonth, tier: mm?.memberLevelName || '', message: text || '' };
  } else if (sn.type === 'membershipGiftingEvent') alert = { type: 'membergift', count: mg?.giftMembershipsCount || 1 };
  // 投票や、受け取ったギフトなどは出さない
  text = String(text || '').trim();
  return {
    chat: text ? { ...base, user, parts: [{ type: 'text', text }], text } : null,
    alert: alert && { ...base, user: user.name, ...alert },
  };
}

export class YouTube {
  constructor({ config, bus, fetchImpl = globalThis.fetch, urls = {}, port }) {
    this.config = config;
    this.bus = bus;
    this.fetchImpl = fetchImpl;
    this.urls = { ...DEFAULT_URLS, ...urls };
    this.port = port;
    this.pendingAuth = new Map(); // state -> verifier
  }

  get redirectUri() {
    return `http://127.0.0.1:${this.port}/auth/youtube/callback`;
  }

  status(status, detail = '') {
    this.bus.setPlatform('youtube', status, detail);
  }

  isLoggedIn() {
    return Boolean(this.config.getSecret('youtubeRefreshToken'));
  }

  // ---- ログイン ----
  beginLogin() {
    const { clientId } = this.config.settings.youtube;
    if (!clientId || !this.config.getSecret('youtubeClientSecret')) throw new Error('先に YouTube(Google)の Client ID とクライアント シークレットを入れてください(手順は docs/setup.md)');
    const state = randomId(16);
    const { verifier, challenge } = pkcePair();
    this.pendingAuth.set(state, { verifier, at: Date.now() });
    const u = new URL(this.urls.auth);
    u.search = new URLSearchParams({
      client_id: clientId,
      redirect_uri: this.redirectUri,
      response_type: 'code',
      scope: YOUTUBE_SCOPES.join(' '),
      access_type: 'offline',
      prompt: 'consent',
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
    if (query.error) throw new Error(`Google で許可されませんでした: ${query.error}`);
    const tok = await postForm(this.urls.token, {
      code: query.code,
      client_id: this.config.settings.youtube.clientId,
      client_secret: this.config.getSecret('youtubeClientSecret'),
      redirect_uri: this.redirectUri,
      grant_type: 'authorization_code',
      code_verifier: entry.verifier,
    }, { fetchImpl: this.fetchImpl });
    // 許可の画面では、権限の印を1つずつ外せる
    const granted = String(tok.scope || '').split(' ');
    if (!YOUTUBE_SCOPES.every((s) => granted.includes(s))) throw new Error('権限が足りません。もう一度ログインして、許可の画面で印を2つとも付けてください');
    this.saveTokens(tok);
    const ch = await this.api('GET', '/channels?part=snippet&mine=true');
    const c = ch.items?.[0];
    this.config.update({ youtube: { channelId: c?.id || '', channelTitle: c?.snippet?.title || '' } });
    this.status('ok', `${c?.snippet?.title || 'チャンネル'} でログイン中`);
    log.info('ログインしました');
  }

  saveTokens(tok) {
    this.config.setSecret('youtubeAccessToken', tok.access_token);
    if (tok.refresh_token) this.config.setSecret('youtubeRefreshToken', tok.refresh_token);
    this.config.update({ youtube: { tokenExpiresAt: Date.now() + (tok.expires_in || 3600) * 1000 } });
  }

  // PC の中の合い鍵を消してから、Google に許可の取り消しを送る。取り消せたかを返す(届かなくても、ログアウトはできている)
  async logout() {
    const token = this.config.getSecret('youtubeRefreshToken') || this.config.getSecret('youtubeAccessToken');
    this.config.setSecret('youtubeAccessToken', '');
    this.config.setSecret('youtubeRefreshToken', '');
    this.config.update({ youtube: { channelId: '', channelTitle: '', tokenExpiresAt: 0 } });
    this.status('off', 'ログアウトしました');
    return { revoked: !token || (await revoke(this.urls.revoke, { token }, this.fetchImpl)) };
  }

  // fresh: 期限の前でも作り直す(断られたとき)
  async token({ fresh = false } = {}) {
    const exp = this.config.settings.youtube.tokenExpiresAt || 0;
    if (!fresh && Date.now() < exp - 2 * 60 * 1000 && this.config.getSecret('youtubeAccessToken')) return this.config.getSecret('youtubeAccessToken');
    const rt = this.config.getSecret('youtubeRefreshToken');
    if (!rt) throw new Error('YouTube にログインしていません');
    try {
      const tok = await postForm(this.urls.token, {
        client_id: this.config.settings.youtube.clientId,
        client_secret: this.config.getSecret('youtubeClientSecret'),
        refresh_token: rt,
        grant_type: 'refresh_token',
      }, { fetchImpl: this.fetchImpl });
      this.saveTokens(tok);
      return tok.access_token;
    } catch (err) {
      if (err instanceof HttpError && err.status === 400) {
        this.status('error', 'ログインの期限が切れました。もう一度ログインしてください(何度も切れるときは docs/setup.md の 7-2)');
        throw new Error('YouTube のログインの期限が切れました。もう一度ログインしてください');
      }
      throw err;
    }
  }

  async api(method, pathAndQuery, { signal } = {}) {
    const ask = async (opts) => (await request(`${this.urls.api}${pathAndQuery}`, { method, headers: { Authorization: `Bearer ${await this.token(opts)}` }, signal, fetchImpl: this.fetchImpl })).data;
    try {
      return await ask();
    } catch (err) {
      if (err.status !== 401) throw err;
      return ask({ fresh: true }); // 期限の前に使えなくなっていた
    }
  }

  // ---- 配信中のチャットと視聴者数 ----
  // いま配信している、自分の枠。なければ null
  async activeBroadcast(opts) {
    const r = await this.api('GET', '/liveBroadcasts?part=id,snippet&broadcastStatus=active&broadcastType=all&maxResults=10', opts);
    const at = (b) => Date.parse(b.snippet?.actualStartTime) || 0;
    const b = (r.items || []).filter((x) => x.id).sort((a, c) => at(c) - at(a))[0]; // いくつもあれば、いちばん新しいもの
    return b ? { id: b.id, chatId: b.snippet?.liveChatId || null } : null;
  }

  // 映像が届くのを待っている、自分の枠(先の予定は除く)。なければ null。auto: 映像が届いたら自動で始まるか
  async readyBroadcast(opts) {
    const r = await this.api('GET', '/liveBroadcasts?part=id,snippet,status,contentDetails&broadcastStatus=upcoming&broadcastType=all&maxResults=10', opts);
    const b = (r.items || []).find((x) => x.id && x.status?.lifeCycleStatus === 'ready' && !(Date.parse(x.snippet?.scheduledStartTime) > Date.now()));
    return b ? { id: b.id, auto: Boolean(b.contentDetails?.enableAutoStart) } : null;
  }

  // 視聴者数。だれも見ていないとき、YouTube は 0 ではなく、数そのものを返さない(数を隠しているときも同じ)。
  // 「--」だと、つながっていないように見えるので、0 とする(2026年12月31日に、本物の配信で確かめた)
  async liveViewers(id, opts) {
    const d = (await this.api('GET', `/videos?part=liveStreamingDetails&id=${encodeURIComponent(id)}`, opts)).items?.[0]?.liveStreamingDetails;
    const n = Number.parseInt(d?.concurrentViewers, 10);
    if (Number.isFinite(n)) return n;
    return d && !d.actualEndTime ? 0 : null; // 終わった配信は、わからないまま
  }

  chatPage(chatId, pageToken, opts) {
    const q = new URLSearchParams({ liveChatId: chatId, part: 'id,snippet,authorDetails', hl: 'ja', maxResults: '200' });
    if (pageToken) q.set('pageToken', pageToken);
    return this.api('GET', `/liveChat/messages?${q}`, opts);
  }

  // ---- 動画の投稿 ----
  // 15分より長い動画を送れるチャンネルか。allowed / eligible(電話番号の確認がまだ)/ disallowed / longUploadsUnspecified
  async longUploads() {
    const r = await this.api('GET', '/channels?part=status&mine=true');
    if (!r.items?.length) throw new Error(REASONS.youtubeSignupRequired);
    return r.items[0].status?.longUploadsStatus || 'longUploadsUnspecified';
  }

  // 投稿した動画の、いまの様子。なければ null
  async videoStatus(id) {
    const r = await this.api('GET', `/videos?part=status&id=${encodeURIComponent(id)}`);
    const s = r.items?.[0]?.status;
    return s ? { upload: s.uploadStatus, reason: s.failureReason || s.rejectionReason || null, privacy: s.privacyStatus } : null;
  }

  // Authorization を付けて送る。期限切れと言われたら、一度だけ作り直してやり直す
  async send(url, { headers, ...init }) {
    let res;
    for (const fresh of [false, true]) {
      const token = await this.token({ fresh });
      // 「まだ続きがある」の返事(308)は、行き先の変更ではないので、追いかけない
      res = await request(url, { ...init, headers: { ...headers, Authorization: `Bearer ${token}` }, raw: true, redirect: 'manual', fetchImpl: this.fetchImpl });
      if (res.status !== 401) break;
      await res.body?.cancel();
    }
    return res;
  }

  // 送り先を作る。返す URL は、それだけで続きを送れるものなので、鍵と同じに扱う
  async startUpload({ size, type, title, description, privacy, promotion, signal }) {
    const body = {
      snippet: { title, description, categoryId: GAMING_CATEGORY, defaultLanguage: 'ja', defaultAudioLanguage: 'ja' },
      status: { privacyStatus: privacy, selfDeclaredMadeForKids: false },
      paidProductPlacementDetails: { hasPaidProductPlacement: promotion },
    };
    const res = await this.send(`${this.urls.upload}?uploadType=resumable&part=snippet,status,paidProductPlacementDetails`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Length': String(size), 'X-Upload-Content-Type': type },
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok) throw uploadError(res.status, await readBody(res));
    await res.body?.cancel();
    const url = res.headers.get('location') || '';
    this.checkUploadUrl(url);
    return url;
  }

  // 鍵を付けて送るので、Google のほかの所へは送らない
  checkUploadUrl(url) {
    if (!URL.canParse(url) || new URL(url).origin !== new URL(this.urls.upload).origin) throw new Error('YouTube から、動画の送り先を受け取れませんでした');
  }

  // from 番目から data を送る。data がなければ、どこまで届いているかを聞くだけ。
  // 返すのは { next: 次に送る所 } か、全部届いたときの { videoId }
  async sendPart(url, { data = null, from = 0, size, type, signal }) {
    this.checkUploadUrl(url);
    const range = data ? `bytes ${from}-${from + data.length - 1}/${size}` : `bytes */${size}`;
    const res = await this.send(url, {
      method: 'PUT',
      headers: { 'Content-Range': range, ...(data ? { 'Content-Type': type } : {}) },
      body: data || undefined,
      timeoutMs: 10 * 60 * 1000,
      signal,
    });
    if (res.status === 308) {
      await res.body?.cancel();
      const m = String(res.headers.get('range') || '').match(/^bytes=0-(\d+)$/);
      return { next: m ? Number(m[1]) + 1 : 0 };
    }
    const body = await readBody(res);
    if (!res.ok) throw uploadError(res.status, body);
    if (!body?.id) throw new Error('YouTube から、投稿した動画の番号を受け取れませんでした。YouTube Studio で確かめてください');
    return { videoId: body.id };
  }

  startIfReady() {
    const s = this.config.settings.youtube;
    if (!s.clientId) return this.status('off', 'クライアント ID が未設定です');
    if (!this.isLoggedIn()) return this.status('off', 'ログインしていません');
    this.status('ok', `${s.channelTitle || 'チャンネル'} でログイン中`);
  }
}
