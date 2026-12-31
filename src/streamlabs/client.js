// Streamlabs Desktop をこのツールから操作するための接続。
// Streamlabs がこの PC の中だけに開けている窓口(名前つきパイプ)につなぐ。トークンは要らない。
// 1行に1つの JSON(JSON-RPC 2.0)をやりとりする。
import net from 'node:net';
import { EventEmitter } from 'node:events';

export const PIPE = '\\\\.\\pipe\\slobs';

const TIMING = {
  callMs: 10000, // 返事を待つ長さ
  helloMs: 4000, // つないだ直後の、使えるかどうかの確かめ
  retryMinMs: 1000,
  retryMaxMs: 5000,
  limitMs: 1100, // 重い命令の回数の上限(1秒ごとに戻る)に当たったとき、やり直すまで
};

// 返事の理由には Streamlabs の中の場所(スタック)が続くので、最初の1行だけにする
function reasonOf(error) {
  return String(error?.message || '理由は不明').split('\n')[0].replace(/\s+at .*$/, '').slice(0, 200);
}

export class StreamlabsClient extends EventEmitter {
  constructor({ connect = () => net.connect(PIPE), timing = {} } = {}) {
    super();
    this.connectImpl = connect;
    this.timing = { ...TIMING, ...timing };
    this.socket = null;
    this.ready = false;
    this.wanted = false;
    this.nextId = 1;
    this.pending = new Map(); // id -> { resolve, reject, timer }
    this.promises = new Map(); // promiseId -> { resolve, reject, timer }
    this.handlers = new Map(); // 'Service.event' -> fn
    this.retryTimer = null;
    this.retryDelay = this.timing.retryMinMs;
  }

  get connected() {
    return this.ready;
  }

  // つなぎ続ける(切れたら、つなぎ直す)
  start() {
    if (this.wanted) return;
    this.wanted = true;
    this.open();
  }

  stop() {
    this.wanted = false;
    clearTimeout(this.retryTimer);
    const s = this.socket;
    if (s) this.onDown(s);
    s?.destroy();
  }

  open() {
    if (!this.wanted || this.socket) return;
    const socket = this.connectImpl();
    this.socket = socket;
    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('connect', () => this.hello(socket));
    socket.on('data', (chunk) => {
      if (socket !== this.socket) return;
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) if (line.trim()) this.onLine(line);
    });
    socket.on('error', () => {}); // 中身は close のほうで扱う
    socket.on('close', () => this.onDown(socket));
  }

  // つながっても、起動の途中は返事をしない。返事が来てから「つながった」とする
  async hello(socket) {
    try {
      await this.send('StreamingService', 'getModel', [], this.timing.helloMs);
    } catch {
      if (socket === this.socket) socket.destroy(); // 閉じて、少しあとにつなぎ直す
      return;
    }
    if (socket !== this.socket) return;
    this.ready = true;
    this.retryDelay = this.timing.retryMinMs;
    this.emit('connected');
  }

  onDown(socket) {
    if (socket !== this.socket) return;
    this.socket = null;
    const was = this.ready;
    this.ready = false;
    this.handlers.clear();
    for (const map of [this.pending, this.promises]) {
      for (const p of map.values()) {
        clearTimeout(p.timer);
        p.reject(new Error('Streamlabs との接続が切れました'));
      }
      map.clear();
    }
    if (was) this.emit('disconnected');
    if (!this.wanted) return;
    this.retryTimer = setTimeout(() => this.open(), this.retryDelay);
    this.retryTimer.unref?.();
    this.retryDelay = Math.min(this.retryDelay * 2, this.timing.retryMaxMs);
  }

  onLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    const r = msg.result;
    if (r?._type === 'EVENT') {
      if (r.emitter === 'PROMISE') {
        const p = this.promises.get(r.resourceId);
        if (!p) return;
        this.promises.delete(r.resourceId);
        clearTimeout(p.timer);
        if (r.isRejected) p.reject(new Error(`Streamlabs が断りました: ${reasonOf(typeof r.data === 'string' ? { message: r.data } : r.data)}`));
        else p.resolve(r.data);
        return;
      }
      this.handlers.get(r.resourceId)?.(r.data);
      return;
    }
    if (msg.id === null || msg.id === undefined) {
      // どの命令への返事かわからない失敗(シーンコレクションの切りかえ中など)。待っている命令をすべて失敗にする
      if (!msg.error) return;
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error('Streamlabs の準備ができていません。少し待ってからもう一度ためしてください'));
      }
      this.pending.clear();
      return;
    }
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.error) return p.reject(new Error(`Streamlabs が断りました: ${reasonOf(msg.error)}`));
    if (r?._type === 'SUBSCRIPTION' && r.emitter === 'PROMISE') return this.waitPromise(r.resourceId, p);
    p.resolve(r);
  }

  waitPromise(id, { resolve, reject }) {
    const timer = setTimeout(() => {
      this.promises.delete(id);
      reject(new Error('Streamlabs の返事がありません'));
    }, this.timing.callMs);
    this.promises.set(id, { resolve, reject, timer });
  }

  send(resource, method, args, timeoutMs) {
    const socket = this.socket;
    if (!socket) return Promise.reject(new Error('Streamlabs につながっていません'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Streamlabs の返事がありません'));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      socket.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params: { resource, args } })}\n`);
    });
  }

  async call(resource, method, ...args) {
    for (let left = 3; ; left--) {
      if (!this.ready) throw new Error('Streamlabs につながっていません。Streamlabs を起動してください');
      try {
        return await this.send(resource, method, args, this.timing.callMs);
      } catch (err) {
        // 上限に当たった命令は実行されていないので、やり直してよい
        if (!left || !/Reached the limit of calls/.test(err.message)) throw err;
        await new Promise((r) => setTimeout(r, this.timing.limitMs));
      }
    }
  }

  // 知らせを受け取る。つなぎ直すと消えるので、つながるたびに頼む
  async subscribe(service, event, fn) {
    this.handlers.set(`${service}.${event}`, fn);
    const r = await this.call(service, event);
    if (r?._type !== 'SUBSCRIPTION') throw new Error(`Streamlabs の知らせ「${event}」を受け取れません`);
  }
}
