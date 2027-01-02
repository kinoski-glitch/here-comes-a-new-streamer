// 1つの送り先へ送り続ける。切れたらつなぎ直し、詰まったらコマを捨てる。
import { EventEmitter } from 'node:events';
import { RtmpConnection } from './rtmp.js';
import { createLogger } from '../util/log.js';

const log = createLogger('送り先');
const TIMING = { retryMs: [1000, 2000, 5000, 10000], giveUp: 30, shaky: 3, steadyMs: 60000, slowSec: 1, dropSec: 3 };
const SHAKY = 'つないでも、すぐ切られています。送り先のサイトの画面で、配信が終わっていないか見てください';

export const videoHead = (avcC) => Buffer.concat([Buffer.from([0x17, 0, 0, 0, 0]), avcC]);
export const audioHead = (asc) => Buffer.concat([Buffer.from([0xaf, 0]), asc]);

export class Publisher extends EventEmitter {
  // target: { id, name, url } / getKey: 鍵を返す。つなぐたびに聞く
  constructor({ target, getKey, connect, timing = {} }) {
    super();
    this.target = target;
    this.getKey = getKey;
    this.connect = connect;
    this.timing = { ...TIMING, ...timing };
    this.state = 'connecting'; // connecting / live / retrying / failed / stopped
    this.error = null;
    this.tries = 0; // 続けて失敗した数。つながっても、すぐ切られたら失敗と数える
    this.dropped = 0;
    this.config = null;
  }

  setState(state, error = null) {
    this.state = state;
    this.error = error;
    this.emit('state');
  }

  start(config) {
    this.config = config;
    this.open();
  }

  async open() {
    if (this.state === 'stopped') return;
    try {
      const key = await this.getKey();
      if (this.state === 'stopped') return;
      const c = new RtmpConnection({ url: this.target.url, key, connect: this.connect });
      this.conn = c;
      await c.open();
      if (this.state === 'stopped') return c.close();
      this.base = null; // 次のキーフレームから、0 秒として送る
      this.offset = 0;
      this.last = 0;
      this.dropping = false;
      c.on('closed', (err) => this.conn === c && this.retry(err));
      const shaky = this.tries >= this.timing.shaky;
      this.steadyTimer = setTimeout(() => this.steady(), this.timing.steadyMs);
      this.steadyTimer.unref?.();
      this.setState('live', shaky ? SHAKY : null);
      if (!shaky) log.info(`${this.target.name} に送り始めました`); // くり返すときは、記録をうめない
      this.emit('need-key');
    } catch (err) {
      this.retry(err);
    }
  }

  // しばらく送れた
  steady() {
    if (this.state !== 'live') return;
    this.tries = 0;
    if (!this.error) return;
    log.info(`${this.target.name} に、落ち着いて送れるようになりました`);
    this.setState('live');
  }

  retry(err) {
    if (this.state === 'stopped') return;
    clearTimeout(this.steadyTimer);
    this.conn = null;
    if (this.state === 'live' && this.tries <= this.timing.shaky) log.warn(`${this.target.name} が切れました。つなぎ直します`, this.tries === this.timing.shaky ? SHAKY : err.message);
    const first = this.state === 'connecting';
    // はじめから断られたときは、鍵か住所のまちがいなので、くり返さない
    if ((first && this.tries >= 2) || this.tries >= this.timing.giveUp) {
      this.setState('failed', err.message);
      log.warn(`${this.target.name} に送れません`, err.message);
      return;
    }
    const { retryMs } = this.timing;
    const wait = retryMs[Math.min(this.tries, retryMs.length - 1)];
    this.tries += 1;
    if (!first) this.setState('retrying', this.tries > this.timing.shaky ? SHAKY : err.message);
    this.timer = setTimeout(() => this.open(), wait);
  }

  // 新しい圧縮の設定(画質が変わった・配信の画面を開き直した)。時刻は、送ったところの続きから
  reconfigure(config) {
    this.config = config;
    this.base = null;
    this.offset = (this.last || 0) + 40;
  }

  get waitingSec() {
    return this.conn ? this.conn.waiting / Math.max(1, this.config.bytesPerSec) : 0;
  }

  write({ kind, key, ts, data }) {
    const c = this.conn;
    if (this.state !== 'live' || !c?.live) return;
    const video = kind === 'v';
    if (this.base === null) {
      if (!video || !key) return;
      this.base = ts;
      const { width, height, fps, videoKbps, avcC, asc } = this.config;
      c.meta({ width, height, framerate: fps, videodatarate: videoKbps, videocodecid: 7, audiodatarate: 160, audiosamplerate: 48000, audiosamplesize: 16, stereo: true, audiocodecid: 10, encoder: 'here-comes-a-new-streamer' });
      c.video(this.offset, videoHead(avcC));
      if (asc) c.audio(this.offset, audioHead(asc));
    }
    if (ts < this.base) return;
    const ms = this.offset + (ts - this.base) / 1000;
    this.last = Math.max(this.last, ms);
    if (!video) return void c.audio(ms, Buffer.concat([Buffer.from([0xaf, 1]), data]));
    // 詰まったら、次のキーフレームまで映像を捨てる(音は続ける)
    if (this.waitingSec > this.timing.dropSec) this.dropping = true;
    if (this.dropping && !(key && this.waitingSec < this.timing.slowSec)) {
      this.dropped += 1;
      return undefined;
    }
    this.dropping = false;
    return void c.video(ms, Buffer.concat([Buffer.from([key ? 0x17 : 0x27, 1, 0, 0, 0]), data]));
  }

  stop() {
    clearTimeout(this.timer);
    clearTimeout(this.steadyTimer);
    this.state = 'stopped';
    this.conn?.close();
    this.conn = null;
  }

  view() {
    return { id: this.target.id, name: this.target.name, state: this.state, error: this.error, shaky: this.error === SHAKY, dropped: this.dropped };
  }
}
