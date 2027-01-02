// RTMP で映像と音を送る。Twitch などの配信サイトが受けとる形。
// 鍵(streamKey)は、ログにもエラーの文にも出さない。
import net from 'node:net';
import tls from 'node:tls';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';

const OUT_CHUNK = 4096;
const WAIT_MS = 10000;
const MAX_MESSAGE = 1024 * 1024; // 相手から届くものは短い文だけ

// ---- AMF0(命令の書き方)----
export function amf(...values) {
  return Buffer.concat(values.map((v) => {
    if (v === null) return Buffer.from([5]);
    if (typeof v === 'number') {
      const b = Buffer.alloc(9);
      b.writeDoubleBE(v, 1);
      return b;
    }
    if (typeof v === 'boolean') return Buffer.from([1, v ? 1 : 0]);
    if (typeof v === 'string') return Buffer.concat([Buffer.from([2]), text(v)]);
    return Buffer.concat([Buffer.from([3]), ...Object.entries(v).flatMap(([k, x]) => [text(k), amf(x)]), Buffer.from([0, 0, 9])]);
  }));
}

function text(s) {
  const b = Buffer.from(s, 'utf8');
  const n = Buffer.alloc(2);
  n.writeUInt16BE(b.length);
  return Buffer.concat([n, b]);
}

export function readAmf(buf) {
  let at = 0;
  const str = () => {
    const n = buf.readUInt16BE(at);
    at += 2 + n;
    return buf.toString('utf8', at - n, at);
  };
  const one = () => {
    const type = buf[at++];
    if (type === 0) return buf.readDoubleBE((at += 8) - 8);
    if (type === 1) return buf[at++] === 1;
    if (type === 2) return str();
    if (type === 3 || type === 8) {
      if (type === 8) at += 4;
      const out = {};
      while (!(buf[at] === 0 && buf[at + 1] === 0 && buf[at + 2] === 9)) out[str()] = one();
      at += 3;
      return out;
    }
    if (type === 5 || type === 6) return null;
    throw new Error('読めない返事です');
  };
  const out = [];
  while (at < buf.length) out.push(one());
  return out;
}

// 'rtmps://host/app' を分ける
export function parseRtmp(url) {
  const m = /^(rtmps?):\/\/([a-z0-9.-]+)(?::(\d{1,5}))?\/([^\s?#]+?)\/?$/i.exec(String(url || '').trim());
  if (!m) throw new Error('送り先は rtmp:// か rtmps:// で始まる住所を入れてください');
  const secure = m[1].toLowerCase() === 'rtmps';
  return { secure, host: m[2], port: Number(m[3]) || (secure ? 443 : 1935), app: m[4], tcUrl: `${m[1].toLowerCase()}://${m[2]}${m[3] ? `:${m[3]}` : ''}/${m[4]}` };
}

const REFUSED = '送り先に断られました。鍵(ストリームキー)がちがうか、送り先でライブがまだ使えないか、ほかで配信中かもしれません。鍵をコピーし直してください';

// 返事が来ないまま待ちきれなかったとき。どこで止まったかで、直す所がちがう
const SILENT = {
  link: '送り先につながりません。住所か、回線を確かめてください',
  hello: '送り先にはつながりましたが、返事がありません。少し待ってから「もう一度つなぐ」を押してください',
  key: '鍵(ストリームキー)を渡しましたが、返事がありません。鍵が古くなっているか、送り先の画面(X なら Live Studio)で前の配信が残っているのかもしれません。鍵をコピーし直してください',
};

// 1回のつながり。'closed' を1度だけ出す
export class RtmpConnection extends EventEmitter {
  constructor({ url, key, connect, waitMs = WAIT_MS }) {
    super();
    this.to = parseRtmp(url);
    this.key = key;
    this.waitMs = waitMs;
    this.connectImpl = connect || (({ secure, host, port }) => (secure ? tls.connect({ host, port, servername: host }) : net.connect({ host, port })));
    this.inChunk = 128;
    this.outChunk = 128;
    this.partial = new Map(); // 受けとる途中のもの
    this.buf = Buffer.alloc(0);
    this.got = 0;
    this.acked = 0;
    this.window = 2500000;
    this.live = false;
    this.closed = false;
  }

  // つないで、「送ってよい」の返事が来るまで待つ
  open() {
    return new Promise((resolve, reject) => {
      const s = (this.socket = this.connectImpl(this.to));
      this.fail = (message) => {
        const err = message instanceof Error ? message : new Error(message);
        clearTimeout(this.timer);
        reject(err);
        this.finish(err);
      };
      this.ready = () => {
        clearTimeout(this.timer);
        this.live = true;
        resolve();
      };
      this.timer = setTimeout(() => this.fail(SILENT[this.gaveKey ? 'key' : this.step ? 'hello' : 'link']), this.waitMs);
      s.setNoDelay?.(true);
      s.on('error', (err) => this.fail(`送り先につながりません(${err.code || '回線の問題'})`));
      s.on('close', () => this.fail(this.asked && !this.live ? REFUSED : '送り先との接続が切れました')); // YouTube は、鍵がちがうと返事をせずに切る
      s.on('data', (d) => {
        try {
          this.onData(d);
        } catch (err) {
          this.fail(err);
        }
      });
      s.once(this.to.secure ? 'secureConnect' : 'connect', () => {
        this.step = 'hello';
        s.write(Buffer.concat([Buffer.from([3]), Buffer.alloc(8), randomBytes(1528)]));
      });
    });
  }

  finish(err) {
    if (this.closed) return;
    this.closed = true;
    this.live = false;
    this.socket?.destroy();
    this.emit('closed', err);
  }

  // 終わりを伝えてから切る
  close() {
    if (this.closed) return;
    if (this.live) {
      this.command(3, 0, 'FCUnpublish', 6, null, this.key);
      this.command(3, 0, 'deleteStream', 7, null, this.streamId);
    }
    this.closed = true;
    this.live = false;
    const s = this.socket;
    s?.end();
    setTimeout(() => s?.destroy(), 2000).unref();
  }

  // まだ送れずにたまっている量
  get waiting() {
    return this.socket?.writableLength || 0;
  }

  onData(d) {
    this.got += d.length;
    this.buf = Buffer.concat([this.buf, d]);
    if (this.step === 'hello') {
      if (this.buf.length < 3073) return;
      if (this.buf[0] !== 3) throw new Error('RTMP の相手ではないようです');
      this.socket.write(this.buf.subarray(1, 1537));
      this.buf = this.buf.subarray(3073);
      this.step = 'talk';
      const size = Buffer.alloc(4);
      size.writeUInt32BE(OUT_CHUNK);
      this.send(2, 1, 0, 0, size);
      this.outChunk = OUT_CHUNK;
      this.command(3, 0, 'connect', 1, { app: this.to.app, type: 'nonprivate', flashVer: 'FMLE/3.0 (compatible; here-comes-a-new-streamer)', tcUrl: this.to.tcUrl });
    }
    while (this.readChunk());
    if (this.got - this.acked > this.window / 2) {
      this.acked = this.got;
      const b = Buffer.alloc(4);
      b.writeUInt32BE(this.got % 2 ** 32);
      this.send(2, 3, 0, 0, b);
    }
  }

  readChunk() {
    const b = this.buf;
    if (b.length < 1) return false;
    let at = 1;
    let id = b[0] & 63;
    if (id < 2) {
      if (b.length < 2 + id) return false;
      id = id === 0 ? b[1] + 64 : b[1] + b[2] * 256 + 64;
      at += b[0] & 63 ? 2 : 1;
    }
    const fmt = b[0] >> 6;
    const head = [11, 7, 3, 0][fmt];
    if (b.length < at + head) return false;
    const was = this.partial.get(id) || { parts: [], have: 0 };
    const m = { ...was };
    if (fmt < 3) m.ts = b.readUIntBE(at, 3);
    if (fmt < 2) {
      m.length = b.readUIntBE(at + 3, 3);
      m.type = b[at + 6];
    }
    if (m.length === undefined) throw new Error('送り先の返事が読めません');
    if (m.length > MAX_MESSAGE) throw new Error('送り先の返事が大きすぎます');
    at += head;
    if (m.ts === 0xffffff) at += 4;
    const take = Math.min(this.inChunk, m.length - m.have);
    if (b.length < at + take) return false;
    m.parts = [...m.parts, b.subarray(at, at + take)];
    m.have += take;
    this.buf = b.subarray(at + take);
    if (m.have < m.length) this.partial.set(id, m);
    else {
      this.partial.set(id, { ...m, parts: [], have: 0 });
      this.onMessage(m.type, Buffer.concat(m.parts));
    }
    return true;
  }

  onMessage(type, body) {
    if (type === 1) this.inChunk = Math.max(1, Math.min(body.readUInt32BE(0) & 0x7fffffff, MAX_MESSAGE));
    else if (type === 5) this.window = body.readUInt32BE(0);
    else if (type === 4 && body.readUInt16BE(0) === 6) {
      const pong = Buffer.from(body); // 生きているかの確かめに答える
      pong.writeUInt16BE(7);
      this.send(2, 4, 0, 0, pong);
    } else if (type === 20) this.onCommand(readAmf(body));
  }

  onCommand([name, n, info, arg]) {
    if (name === '_error') return this.fail('送り先に断られました');
    if (name === '_result' && n === 1) {
      this.gaveKey = true;
      this.command(3, 0, 'releaseStream', 2, null, this.key);
      this.command(3, 0, 'FCPublish', 3, null, this.key);
      this.command(3, 0, 'createStream', 4, null);
    } else if (name === '_result' && n === 4) {
      this.streamId = arg;
      this.asked = true;
      this.command(4, this.streamId, 'publish', 5, null, this.key, 'live');
    } else if (name === 'onStatus') {
      const code = String((arg || info)?.code || '');
      if (code === 'NetStream.Publish.Start') this.ready();
      else if ((arg || info)?.level === 'error' || /BadName|Denied|Rejected|Failed/.test(code)) this.fail(REFUSED);
    }
    return undefined;
  }

  command(channel, stream, ...values) {
    this.send(channel, 20, stream, 0, amf(...values));
  }

  send(channel, type, stream, ts, body) {
    const t = Math.max(0, Math.round(ts)) % 2 ** 32;
    const big = t >= 0xffffff;
    const head = Buffer.alloc(12 + (big ? 4 : 0));
    head[0] = channel;
    head.writeUIntBE(big ? 0xffffff : t, 1, 3);
    head.writeUIntBE(body.length, 4, 3);
    head[7] = type;
    head.writeUInt32LE(stream || 0, 8);
    if (big) head.writeUInt32BE(t, 12);
    const out = [head];
    for (let at = 0; at < body.length || at === 0; at += this.outChunk) {
      if (at) {
        const next = Buffer.alloc(big ? 5 : 1);
        next[0] = 0xc0 | channel;
        if (big) next.writeUInt32BE(t, 1);
        out.push(next);
      }
      out.push(body.subarray(at, at + this.outChunk));
      if (!body.length) break;
    }
    if (!this.socket.destroyed) this.socket.write(Buffer.concat(out));
  }

  meta(info) {
    this.send(4, 18, this.streamId, 0, amf('@setDataFrame', 'onMetaData', info));
  }

  video(ts, body) {
    this.send(6, 9, this.streamId, ts, body);
  }

  audio(ts, body) {
    this.send(5, 8, this.streamId, ts, body);
  }
}
