// YouTube の代わりをする、本物の HTTP サーバー。続きから送る形(resumable)のまねをする。
// 308 の返事や、途中で切れる回線は、fetch の代わりをする関数では確かめられないため
import http from 'node:http';

export class FakeYouTube {
  constructor() {
    this.sessions = new Map(); // 番号 -> { size, meta, data }
    this.videos = new Map(); // 番号 -> status
    this.log = []; // 届いた問い合わせ
    this.trouble = []; // 次からの PUT で起こすこと。番号(その返事をする)/ 'cut'(受け取らずに切る)/ 'half'(半分だけ受け取る)/ 'lost'(受け取ったのに返事をしない)
    this.long = 'allowed';
    this.scope = 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly';
    this.refreshed = 0;
    this.goodToken = null; // 決めると、この鍵のほかは 401
    this.startError = null; // { status, reason }
    this.live = null; // 配信中の枠 { id, chatId, viewers }
    this.chat = []; // いまあるチャット(liveChatMessage)
    this.chatError = null; // 次のチャットの返事を、この理由で断る
    this.offlineAt = undefined;
  }

  async start() {
    this.server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => this.handle(req, res, Buffer.concat(chunks)));
      req.on('error', () => {});
    });
    await new Promise((r) => this.server.listen(0, '127.0.0.1', r));
    this.base = `http://127.0.0.1:${this.server.address().port}`;
    return this;
  }

  get urls() {
    return { auth: 'https://accounts.google.com/o/oauth2/v2/auth', token: `${this.base}/token`, revoke: `${this.base}/revoke`, api: `${this.base}/v3`, upload: `${this.base}/upload` };
  }

  stop() {
    this.server.closeAllConnections();
    return new Promise((r) => this.server.close(r));
  }

  handle(req, res, body) {
    const url = new URL(req.url, this.base);
    const json = (status, value, headers = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(value));
    };
    const fail = (status, reason = 'x') => json(status, { error: { code: status, message: 'だめでした', errors: [{ reason }] } });
    this.log.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers, bytes: body.length });

    if (url.pathname === '/revoke') {
      this.revoked = new URLSearchParams(body.toString()).get('token');
      return this.revoked === 'R' ? json(200, {}) : fail(400, 'invalid_token');
    }
    if (url.pathname === '/token') {
      const p = new URLSearchParams(body.toString());
      if (p.get('grant_type') === 'refresh_token') this.refreshed++;
      return json(200, { access_token: `A${this.refreshed}`, refresh_token: 'R', expires_in: 3600, scope: this.scope });
    }
    if (!req.headers.authorization || (this.goodToken && req.headers.authorization !== `Bearer ${this.goodToken}`)) return fail(401, 'authError');
    if (url.pathname === '/v3/channels') return json(200, { items: [{ id: 'UC1', snippet: { title: 'テストch' }, status: { longUploadsStatus: this.long } }] });
    if (url.pathname === '/v3/liveBroadcasts' && url.searchParams.get('broadcastStatus') === 'upcoming') return json(200, { items: this.slots || [] }); // 映像を待っている枠
    if (url.pathname === '/v3/liveBroadcasts') return json(200, { items: this.live ? [{ id: this.live.id, snippet: { liveChatId: this.live.chatId, actualStartTime: '2026-12-31T00:00:00Z' } }] : [] });
    if (url.pathname === '/v3/liveChat/messages') {
      if (this.chatError) {
        const reason = this.chatError;
        this.chatError = null;
        return fail(reason === 'pageTokenInvalid' ? 400 : 403, reason);
      }
      const from = Number(url.searchParams.get('pageToken')?.slice(1)) || 0;
      return json(200, { items: this.chat.slice(from), nextPageToken: `P${this.chat.length}`, pollingIntervalMillis: 1, offlineAt: this.offlineAt });
    }
    if (url.pathname === '/v3/videos' && url.searchParams.get('part') === 'liveStreamingDetails') return json(200, { items: [{ liveStreamingDetails: this.live?.viewers === undefined ? {} : { concurrentViewers: String(this.live.viewers) } }] });
    if (url.pathname === '/v3/videos') {
      const status = this.videos.get(url.searchParams.get('id'));
      return json(200, { items: status ? [{ status }] : [] });
    }
    if (req.method === 'POST' && url.pathname === '/upload') {
      if (this.startError) return fail(this.startError.status, this.startError.reason);
      const id = `S${this.sessions.size + 1}`;
      this.sessions.set(id, { size: Number(req.headers['x-upload-content-length']), type: req.headers['x-upload-content-type'], meta: JSON.parse(body.toString()), data: Buffer.alloc(0) });
      res.writeHead(200, { location: `${this.base}/upload?uploadType=resumable&upload_id=${id}` });
      return res.end();
    }
    if (req.method === 'PUT' && url.pathname === '/upload') return this.put(req, res, body, url.searchParams.get('upload_id'), { json, fail });
    return fail(404);
  }

  put(req, res, body, id, { json, fail }) {
    const s = this.sessions.get(id);
    if (!s) return fail(404);
    const range = req.headers['content-range'];
    const part = range.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
    const trouble = part ? this.trouble.shift() : null;
    if (typeof trouble === 'number') return fail(trouble);
    if (trouble === 'cut') return req.socket.destroy();
    if (part) {
      const [from, to, size] = part.slice(1).map(Number);
      if (from !== s.data.length || to - from + 1 !== body.length || size !== s.size) return fail(400, 'badRange');
      if (to + 1 !== size && body.length % (256 * 1024)) return fail(400, 'badSize');
      s.data = Buffer.concat([s.data, trouble === 'half' ? body.subarray(0, 256 * 1024 * Math.floor(body.length / 2 / 256 / 1024)) : body]);
    } else if (range !== `bytes */${s.size}`) return fail(400, 'badRange');
    if (s.data.length === s.size) {
      s.videoId ??= `V${id}`;
      if (!this.videos.has(s.videoId)) this.videos.set(s.videoId, { uploadStatus: 'uploaded', privacyStatus: s.meta.status.privacyStatus });
      if (trouble === 'lost') return req.socket.destroy();
      return json(201, { id: s.videoId });
    }
    if (trouble === 'lost') return req.socket.destroy();
    res.writeHead(308, s.data.length ? { range: `bytes=0-${s.data.length - 1}` } : {});
    return res.end();
  }
}
