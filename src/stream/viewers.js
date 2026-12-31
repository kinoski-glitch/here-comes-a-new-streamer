// 配信中だけ、1分ごとに Twitch の視聴者数を聞いて、状態に入れる。
// X の視聴者数は、公式に取る方法が見つからないので扱わない。
import { createLogger } from '../util/log.js';

const log = createLogger('視聴者数');

export class Viewers {
  constructor({ bus, twitch, intervalMs = 60000 }) {
    this.bus = bus;
    this.twitch = twitch;
    this.intervalMs = intervalMs;
    this.timer = null;
    this.failed = false;
    bus.on('state', (s) => {
      if (s.streaming && !this.timer) this.start();
      else if (!s.streaming && this.timer) this.stop();
    });
  }

  start() {
    this.timer = setInterval(() => this.read(), this.intervalMs);
    this.timer.unref?.();
    this.read();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    this.bus.setState({ viewers: { twitch: null } });
  }

  async read() {
    const mine = this.timer;
    let twitch = null;
    try {
      twitch = await this.twitch.viewerCount();
      this.failed = false;
    } catch (err) {
      // 古い数を出しつづけない。同じ失敗を1分ごとに記録しない
      if (!this.failed) log.warn('Twitch の視聴者数を読めませんでした', err.message);
      this.failed = true;
    }
    // 聞いているあいだに配信が終わっていたら、捨てる
    if (mine && mine === this.timer) this.bus.setState({ viewers: { twitch } });
  }
}
