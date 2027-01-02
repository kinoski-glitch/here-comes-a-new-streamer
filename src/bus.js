// 出来事の通り道。チャット・アラート・読み上げ・状態の変化を、
// オーバーレイと操作パネルに「Server-Sent Events(サーバーからの一方通行の知らせ)」で届ける。
import { EventEmitter } from 'node:events';
import { VERSION } from './config.js';

const CHAT_HISTORY = 60;
const ALERT_HISTORY = 30;

export class Bus extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(100);
    this.clients = new Set();
    this.chatHistory = [];
    this.alertHistory = [];
    this.state = {
      version: VERSION, // 画面が、古い版のまま開いていないかを確かめる
      // 選んでいる配信ソフト(streamlabs か obs)とのつながり
      software: { id: 'streamlabs', name: 'Streamlabs', connected: false, error: null, scenes: [], audio: [], mic: null },
      streaming: false,
      recording: false,
      noRecording: false, // 配信しているのに録画していない
      liveSince: null,
      viewers: { twitch: null, youtube: null }, // わからないときは null
      youtubeLive: { on: false, note: '', hidden: false }, // YouTube の自分の配信が見つかっているか。note: うまくいかない理由
      chatSend: 'off', // Twitch のチャットを打てるか。ok / scope(ログインのし直しが要る) / off
      scene: null,
      spoiler: { on: false, blurred: false, ready: false }, // ネタバレ隠し。ready: いまのシーンで使えるか
      micMuted: false,
      afk: false,
      afkUntil: null,
      calls: {},
      tts: { enabled: false, queue: 0, engine: 'unknown' },
      platforms: {
        twitch: { status: 'off', detail: '' },
        youtube: { status: 'off', detail: '' },
        x: { status: 'off', detail: '' },
        ai: { status: 'off', detail: '' },
      },
      game: { detected: null, current: null },
      screenShare: false, // かんたん配信で、画面をまるごと映しているか
      layoutPick: null, // 手で選んだ画面の並び { kind, id, category }。category のゲームのあいだだけ使う
      mrReader: { status: 'off', detail: '', last: null }, // SF6 の画面から MR を読むしくみ
      lastRecording: null,
    };
    this.heartbeat = setInterval(() => {
      for (const c of this.clients) c.res.write(': ping\n\n');
    }, 20000);
    this.heartbeat.unref();
  }

  // 状態を部分的に書きかえて、知らせる
  setState(patch) {
    for (const [k, v] of Object.entries(patch)) {
      if (v && typeof v === 'object' && !Array.isArray(v) && this.state[k] && typeof this.state[k] === 'object') {
        this.state[k] = { ...this.state[k], ...v };
      } else {
        this.state[k] = v;
      }
    }
    this.publish('state', this.state);
  }

  setPlatform(name, status, detail = '') {
    this.setState({ platforms: { ...this.state.platforms, [name]: { status, detail } } });
  }

  publish(topic, data) {
    if (topic === 'chat') {
      this.chatHistory.push(data);
      if (this.chatHistory.length > CHAT_HISTORY) this.chatHistory.shift();
    } else if (topic === 'alert') {
      this.alertHistory.push(data);
      if (this.alertHistory.length > ALERT_HISTORY) this.alertHistory.shift();
    }
    const payload = `event: ${topic}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of this.clients) {
      if (c.topics.has(topic) || c.topics.has('*')) c.res.write(payload);
    }
    this.emit(topic, data);
  }

  // SSE のつなぎ口を登録する。つないだ直後に、最近のチャットと今の状態を送る
  addClient(res, topics) {
    const client = { res, topics: new Set(topics) };
    this.clients.add(client);
    res.write('retry: 2000\n\n');
    if (client.topics.has('chat')) {
      res.write(`event: chat-history\ndata: ${JSON.stringify(this.chatHistory)}\n\n`);
    }
    if (client.topics.has('state') || client.topics.has('*')) {
      res.write(`event: state\ndata: ${JSON.stringify(this.state)}\n\n`);
    }
    res.on('close', () => this.clients.delete(client));
    return client;
  }

  close() {
    clearInterval(this.heartbeat);
    for (const c of this.clients) c.res.end();
    this.clients.clear();
  }
}
