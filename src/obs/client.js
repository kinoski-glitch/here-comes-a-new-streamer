// OBS をこのツールから操作するための接続(obs-websocket 第5版の決まりに従う)。
// OBS 28 以降には obs-websocket が最初から入っている。
// 「ツール → WebSocket サーバー設定」で有効にし、パスワードをこのツールに入れる。
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { randomId } from '../util/text.js';

const OP = {
  Hello: 0,
  Identify: 1,
  Identified: 2,
  Reidentify: 3,
  Event: 5,
  Request: 6,
  RequestResponse: 7,
  RequestBatch: 8,
  RequestBatchResponse: 9,
};
const NO_PASSWORD = 'OBS の WebSocket サーバーのパスワードを、パネルの「配信ソフト・送り先」に入れてください';
const PASSWORD_RETRY_MS = 60000;
const EVENTS_ALL = 0x7ff; // 頻度の高い出来事(音量メーターなど)以外はすべて受け取る

const CLOSE_REASONS = {
  4009: 'OBS の WebSocket サーバーのパスワードがちがいます。パネルの「配信ソフト・送り先」で入れ直してください',
  4010: 'OBS の版が合いません(OBS 28 以降にしてください)',
  4002: 'OBS が受け付けないデータを送りました',
};

export function obsAuth(password, salt, challenge) {
  const secret = createHash('sha256').update(password + salt).digest('base64');
  return createHash('sha256').update(secret + challenge).digest('base64');
}

export class ObsRequestError extends Error {
  constructor(requestType, status) {
    super(`OBS が「${requestType}」を断りました: ${status?.comment || `コード ${status?.code}`}`);
    this.code = status?.code;
    this.requestType = requestType;
  }
}

export class ObsClient extends EventEmitter {
  constructor({ WebSocketImpl = globalThis.WebSocket } = {}) {
    super();
    this.WebSocketImpl = WebSocketImpl;
    this.ws = null;
    this.pending = new Map();
    this.identified = false;
    this.wanted = false;
    this.retryTimer = null;
    this.retryDelay = 1000;
    this.url = '';
    this.password = '';
    this.lastError = null;
  }

  get connected() {
    return this.identified;
  }

  // つなぎ続ける(切れたら少しずつ間をあけて、つなぎ直す)
  start(url, password) {
    this.url = url;
    this.password = password || '';
    this.wanted = true;
    this.retryDelay = 1000;
    this.closeSocket('OBS につなぎ直しています');
    this.open();
  }

  stop() {
    this.wanted = false;
    this.closeSocket('OBS との接続を閉じました');
  }

  // 今の接続を閉じる。つなぎ直しの予約も取り消す(残すと、あとで2本目の接続ができて、OBS の知らせを二重に受けてしまう)
  closeSocket(reason) {
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const was = this.identified;
    this.identified = false;
    this.failPending();
    if (was) this.emit('disconnected', reason);
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // すでに閉じている
      }
    }
    this.ws = null;
  }

  scheduleRetry() {
    if (!this.wanted) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.open(), this.retryDelay);
    this.retryTimer.unref?.();
    this.retryDelay = Math.min(this.retryDelay * 2, 15000);
  }

  failPending() {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error('OBS との接続が切れました'));
    }
    this.pending.clear();
  }

  open() {
    if (!this.wanted) return;
    if (this.ws) this.closeSocket('OBS につなぎ直しています');
    let ws;
    try {
      ws = new this.WebSocketImpl(this.url, 'obswebsocket.json');
    } catch (err) {
      this.lastError = `OBS の接続先が正しくありません: ${err.message}`;
      this.emit('connect-failed', this.lastError);
      return this.scheduleRetry();
    }
    this.ws = ws;
    ws.addEventListener('message', (ev) => this.onMessage(ws, ev.data));
    ws.addEventListener('close', (ev) => this.onClose(ws, ev.code, ev.reason));
    ws.addEventListener('error', () => {
      // 中身は close のほうで扱う
    });
  }

  onClose(ws, code) {
    if (ws !== this.ws) return; // こちらから閉じた接続(closeSocket で片づけ済み)
    const was = this.identified;
    this.identified = false;
    this.ws = null;
    this.failPending();
    this.lastError = (code === 4009 && !this.password && NO_PASSWORD) || CLOSE_REASONS[code] || (was ? 'OBS との接続が切れました' : 'OBS につながりません(OBS が起動しているか、WebSocket サーバーが有効か確かめてください)');
    if (was) this.emit('disconnected', this.lastError);
    else this.emit('connect-failed', this.lastError);
    // パスワードちがいは、すぐに試しても同じ。OBS のほうを直したときのために、ときどきだけ試す
    if (code === 4009) this.retryDelay = PASSWORD_RETRY_MS;
    this.scheduleRetry();
  }

  send(ws, op, d) {
    ws.send(JSON.stringify({ op, d }));
  }

  onMessage(ws, raw) {
    if (ws !== this.ws) return; // 閉じた古い接続から遅れて届いたものは捨てる
    let msg;
    try {
      msg = JSON.parse(typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8'));
    } catch {
      return;
    }
    const { op, d } = msg;
    if (op === OP.Hello) {
      const identify = { rpcVersion: 1, eventSubscriptions: EVENTS_ALL };
      if (d.authentication) {
        identify.authentication = obsAuth(this.password, d.authentication.salt, d.authentication.challenge);
      }
      this.obsWebSocketVersion = d.obsWebSocketVersion;
      this.send(ws, OP.Identify, identify);
    } else if (op === OP.Identified) {
      this.identified = true;
      this.retryDelay = 1000;
      this.lastError = null;
      this.emit('connected', { obsWebSocketVersion: this.obsWebSocketVersion });
    } else if (op === OP.Event) {
      this.emit('event', d.eventType, d.eventData || {});
    } else if (op === OP.RequestResponse || op === OP.RequestBatchResponse) {
      const p = this.pending.get(d.requestId);
      if (!p) return;
      this.pending.delete(d.requestId);
      clearTimeout(p.timer);
      if (op === OP.RequestBatchResponse) return p.resolve(d.results || []);
      if (d.requestStatus?.result) p.resolve(d.responseData || {});
      else p.reject(new ObsRequestError(d.requestType, d.requestStatus));
    }
  }

  call(type, data, { timeoutMs = 15000 } = {}) {
    if (!this.identified || !this.ws) return Promise.reject(new Error('OBS につながっていません'));
    const requestId = randomId(9);
    const ws = this.ws;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(`OBS から「${type}」の返事がありません`));
      }, timeoutMs);
      this.pending.set(requestId, { resolve, reject, timer });
      const d = { requestType: type, requestId };
      if (data !== undefined) d.requestData = data;
      this.send(ws, OP.Request, d);
    });
  }

  // まとめて送る。失敗しても続ける
  batch(requests, { timeoutMs = 30000 } = {}) {
    if (!this.identified || !this.ws) return Promise.reject(new Error('OBS につながっていません'));
    const requestId = randomId(9);
    const ws = this.ws;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error('OBS からまとめた操作の返事がありません'));
      }, timeoutMs);
      this.pending.set(requestId, { resolve, reject, timer });
      this.send(ws, OP.RequestBatch, {
        requestId,
        haltOnFailure: false,
        executionType: 0,
        requests: requests.map((r) => ({ requestType: r.type, requestData: r.data })),
      });
    });
  }
}
