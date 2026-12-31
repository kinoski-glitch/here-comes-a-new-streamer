// チャットの読み上げ係。
// 読み上げる文を整えて(URL を省く、絵文字を消す、長すぎる文を切る…)、
// 選んだ声(voices.js)で声にし、配信ソフトの読み上げのブラウザソースに順番に流す。
import { wavDurationMs } from './voicevox.js';
import { voiceOf } from './voices.js';
import { createLogger } from '../util/log.js';
import { randomId } from '../util/text.js';
import { onAirSites } from '../stream/sites.js';

const log = createLogger('読み上げ');
const AUDIO_KEEP_MS = 5 * 60 * 1000;

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// 辞書の言いかえ。英数字だけの言葉は、単語の途中では置きかえない(egg の gg など)
function applyDictionary(text, dictionary) {
  let t = text;
  const entries = (dictionary || []).filter((e) => Array.isArray(e) && e[0]).sort((a, b) => String(b[0]).length - String(a[0]).length);
  for (const [from, to] of entries) {
    const f = String(from);
    if (/^[A-Za-z0-9]+$/.test(f)) {
      t = t.replace(new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(f)}(?![A-Za-z0-9])`, 'g'), String(to ?? ''));
    } else {
      t = t.split(f).join(String(to ?? ''));
    }
  }
  return t;
}

export function normalizeForSpeech(input, { maxLength = 60, dictionary = [], ngWords = [] } = {}) {
  let t = String(input || '').normalize('NFKC');
  const lower = t.toLowerCase();
  if ((ngWords || []).some((w) => w && lower.includes(String(w).toLowerCase()))) return null;
  t = t.replace(/https?:\/\/\S+/gi, ' URL省略 ');
  t = t.replace(/:[A-Za-z0-9_-]{2,}:/g, ' '); // YouTube の絵文字 :_xxx:
  t = t.replace(/[\p{Extended_Pictographic}\u200d\ufe0f\u20e3]/gu, '');
  t = applyDictionary(t, dictionary);
  // 「www」は笑い
  t = t.replace(/(?<![A-Za-z])[wW]{2,}(?![A-Za-z])/g, ' わらわら ');
  t = t.replace(/(?<=[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}ー])[wW](?![A-Za-z])/gu, ' わら');
  t = t.replace(/(.)\1{4,}/gu, '$1$1$1'); // 同じ文字の連打は3つまで
  t = t.replace(/\d{9,}/g, 'たくさんの数字');
  t = t.replace(/\s+/g, ' ').trim();
  if (!t || /^[\p{P}\p{S}\s]+$/u.test(t)) return null;
  const chars = [...t];
  if (chars.length > maxLength) t = `${chars.slice(0, maxLength).join('')}、以下略`;
  return t;
}

// 名前の読みやすい形(最後の数字や記号を落とす)
export function speakableName(name) {
  const n = String(name || '').normalize('NFKC').replace(/[\p{Extended_Pictographic}\u200d\ufe0f]/gu, '');
  const trimmed = n.replace(/^@/, '').replace(/[_\-.\d]+$/u, '').trim();
  return [...(trimmed || n)].slice(0, 16).join('');
}

export class TtsReader {
  constructor({ config, bus, engineFactory = (tts) => voiceOf(tts).make(tts) }) {
    this.config = config;
    this.bus = bus;
    this.engineFactory = engineFactory;
    this.queue = [];
    this.audio = new Map(); // id -> { buf, at }
    this.running = false;
    this.skipCurrent = null;
    this.engineOk = null;
  }

  get settings() {
    return this.config.settings.tts;
  }

  engine() {
    const { engine, engineUrl } = this.settings;
    const key = `${engine} ${engineUrl}`;
    if (this.engineCache?.key !== key) {
      this.engineCache?.engine.close?.();
      this.engineCache = { key, engine: this.engineFactory(this.settings) };
    }
    return this.engineCache.engine;
  }

  get voice() {
    return voiceOf(this.settings);
  }

  // 声の種類を変えた。前の声で作りかけたものは使わない
  changed() {
    for (const item of this.queue) item.wav = null;
    this.engineOk = null;
    this.checkEngine();
  }

  close() {
    this.queue = [];
    this.engineCache?.engine.close?.();
    this.engineCache = null;
  }

  publishState() {
    this.bus.setState({ tts: { enabled: this.settings.enabled, queue: this.queue.length, voice: this.voice.name, engine: this.engineOk === null ? 'unknown' : this.engineOk ? 'ok' : 'error' } });
  }

  async checkEngine() {
    try {
      const v = await this.engine().version();
      this.engineOk = true;
      this.publishState();
      return { ok: true, version: v };
    } catch (err) {
      this.engineOk = false;
      this.publishState();
      return { ok: false, error: this.problem(err) };
    }
  }

  problem(err) {
    return `${this.voice.name} が使えません${this.voice.help}: ${err.message}`;
  }

  // チャット1件を読み上げの列に入れるか決める
  onChat(msg) {
    const s = this.settings;
    if (!s.enabled) return;
    if (!s.platforms?.[msg.platform] || msg.past) return; // past: つなぐ前の、古いチャット
    if (!onAirSites(this.config.settings).includes(msg.platform)) return; // 読み上げの声も配信に乗る
    if (this.bus.state?.spoiler?.on) return; // 先の展開を書いたチャットを読まない
    const text = msg.text || '';
    if (s.skipPrefix && text.startsWith(s.skipPrefix)) return;
    const login = String(msg.user?.login || '').toLowerCase();
    const name = String(msg.user?.name || '').toLowerCase();
    if ((s.ignoreUsers || []).some((u) => u && (u.toLowerCase() === login || u.toLowerCase() === name))) return;
    const body = normalizeForSpeech(text, s);
    if (!body) return;
    const spoken = s.readName ? `${speakableName(msg.user?.name)}${s.nameSuffix ?? 'さん'}、${body}` : body;
    this.enqueue(spoken, 'chat');
  }

  onAlert(text) {
    const s = this.settings;
    if (!s.enabled || !s.readAlerts || !text) return;
    const body = normalizeForSpeech(text, { ...s, maxLength: Math.max(s.maxLength, 80) });
    if (body) this.enqueue(body, 'alert');
  }

  enqueue(text, kind = 'chat') {
    const s = this.settings;
    const item = { id: randomId(9), text, kind, wav: null };
    if (kind === 'alert') {
      // アラートはチャットより先に読む
      const firstChat = this.queue.findIndex((x) => x.kind === 'chat');
      if (firstChat === -1) this.queue.push(item);
      else this.queue.splice(firstChat, 0, item);
    } else {
      if (this.queue.filter((x) => x.kind === 'chat').length >= (s.maxQueue || 10)) {
        log.info('読み上げ待ちが多いので、このチャットは読みません');
        return null;
      }
      this.queue.push(item);
    }
    this.publishState();
    this.pump();
    return item.id;
  }

  skip() {
    this.bus.publish('tts-skip', {});
    this.skipCurrent?.();
  }

  clear() {
    this.queue = [];
    this.skip();
    this.publishState();
  }

  getAudio(id) {
    return this.audio.get(id)?.buf || null;
  }

  cleanupAudio() {
    const now = Date.now();
    for (const [id, a] of this.audio) if (now - a.at > AUDIO_KEEP_MS) this.audio.delete(id);
  }

  synth(item) {
    if (!item.wav) {
      const s = this.settings;
      item.wav = this.engine().synthesize(item.text, { speaker: s.speaker, speed: s.speed, pitch: s.pitch, intonation: s.intonation, volume: s.volume, windowsVoice: s.windowsVoice });
      item.wav.catch(() => {}); // 先読みの失敗は、順番が来たときに扱う
    }
    return item.wav;
  }

  async pump() {
    if (this.running) return;
    this.running = true;
    try {
      while (this.queue.length) {
        const item = this.queue.shift();
        this.publishState();
        let buf;
        try {
          buf = await this.synth(item);
          if (!this.engineOk) {
            this.engineOk = true;
            this.publishState();
          }
        } catch (err) {
          if (this.engineOk !== false) log.warn(this.problem(err));
          this.engineOk = false;
          this.publishState();
          continue;
        }
        if (this.queue[0]) this.synth(this.queue[0]); // 次の文を先に作っておく
        this.cleanupAudio();
        this.audio.set(item.id, { buf, at: Date.now() });
        const durationMs = wavDurationMs(buf) ?? 3000;
        this.bus.publish('tts', { id: item.id, url: `/tts/audio/${item.id}.wav`, text: item.text, durationMs });
        await new Promise((resolve) => {
          const t = setTimeout(resolve, durationMs + 350);
          this.skipCurrent = () => {
            clearTimeout(t);
            resolve();
          };
        });
        this.skipCurrent = null;
      }
    } finally {
      this.running = false;
    }
  }
}
