// 配信サイトの受け口の代わり(RTMP)。届いたものをためておく
import net from 'node:net';
import { amf, readAmf } from '../../src/studio/rtmp.js';

export class FakeRtmp {
  constructor({ key = 'good-key', silent = false, mute = null } = {}) {
    this.mute = mute; // 返事をしなくなる所: 'hello'(つないだだけ)か 'key'(鍵を受け取ったあと)
    this.key = key;
    this.silent = silent; // 鍵がちがうとき、返事をせずに切る(YouTube)
    this.sessions = []; // つながりごとの { keys, media: [{ kind, ts, body }], meta, ended }
    this.sockets = new Set();
  }

  async start() {
    this.server = net.createServer((s) => this.accept(s));
    await new Promise((r) => this.server.listen(0, '127.0.0.1', r));
    this.url = `rtmp://127.0.0.1:${this.server.address().port}/app`;
    return this;
  }

  async stop() {
    this.cut();
    await new Promise((r) => this.server.close(r));
  }

  // 回線が切れた
  cut() {
    for (const s of this.sockets) s.destroy();
  }

  get last() {
    return this.sessions.at(-1);
  }

  accept(socket) {
    this.sockets.add(socket);
    socket.on('close', () => this.sockets.delete(socket));
    socket.on('error', () => {});
    const one = { keys: [], media: [], meta: null, ended: false };
    this.sessions.push(one);
    let buf = Buffer.alloc(0);
    let step = 0;
    let size = 128;
    const partial = new Map();
    const reply = (type, body, stream = 0) => {
      const head = Buffer.alloc(12);
      head[0] = 3;
      head.writeUIntBE(body.length, 4, 3);
      head[7] = type;
      head.writeUInt32LE(stream, 8);
      const parts = [head];
      for (let at = 0; at < body.length; at += 128) parts.push(...(at ? [Buffer.from([0xc3])] : []), body.subarray(at, at + 128));
      socket.write(Buffer.concat(parts));
    };
    const message = ({ type, ts, stream }, body) => {
      if (type === 1) size = body.readUInt32BE(0);
      else if (type === 8 || type === 9) one.media.push({ kind: type === 9 ? 'v' : 'a', ts, body });
      else if (type === 18) one.meta = readAmf(body)[2];
      else if (type === 20) {
        const [name, n, , key] = readAmf(body);
        if (name === 'connect') reply(20, amf('_result', n, null, { code: 'NetConnection.Connect.Success' }));
        else if (name === 'createStream') reply(20, amf('_result', n, null, 1));
        else if (name === 'deleteStream') one.ended = true;
        else if (name === 'publish') {
          one.keys.push(key);
          if (this.mute === 'key') return;
          const ok = key === this.key;
          if (!ok && this.silent) return void socket.end();
          reply(20, amf('onStatus', 0, null, { level: ok ? 'status' : 'error', code: ok ? 'NetStream.Publish.Start' : 'NetStream.Publish.BadName', description: `${key} さん` }), stream);
        }
      }
    };
    socket.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (step === 0) {
        if (buf.length < 1537) return;
        if (this.mute === 'hello') return;
        socket.write(Buffer.concat([Buffer.from([3]), Buffer.alloc(1536, 1), buf.subarray(1, 1537)]));
        buf = buf.subarray(1537);
        step = 1;
      }
      if (step === 1) {
        if (buf.length < 1536) return;
        buf = buf.subarray(1536);
        step = 2;
      }
      for (;;) {
        if (!buf.length) return;
        const id = buf[0] & 63;
        const first = buf[0] >> 6 === 0;
        const head = first ? 12 : 1;
        if (buf.length < head) return;
        let m = partial.get(id);
        if (first) m = { ts: buf.readUIntBE(1, 3), length: buf.readUIntBE(4, 3), type: buf[7], stream: buf.readUInt32LE(8), parts: [], have: 0 };
        const take = Math.min(size, m.length - m.have);
        if (buf.length < head + take) {
          return;
        }
        m.parts.push(buf.subarray(head, head + take));
        m.have += take;
        partial.set(id, m);
        buf = buf.subarray(head + take);
        if (m.have >= m.length) message(m, Buffer.concat(m.parts));
      }
    });
  }
}
