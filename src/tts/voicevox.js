// VOICEVOX(無料の読み上げソフト)のエンジンとのやりとり。
// VOICEVOX を起動しておくと、この PC の 50021 番で待ち受けている。
import { request, getJson } from '../util/http.js';

export class Voicevox {
  constructor({ baseUrl = 'http://127.0.0.1:50021', fetchImpl = globalThis.fetch } = {}) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.fetchImpl = fetchImpl;
  }

  async version() {
    return getJson(`${this.baseUrl}/version`, { fetchImpl: this.fetchImpl, timeoutMs: 3000 });
  }

  // 声の一覧: [{ name: 'ずんだもん', styles: [{ name: 'ノーマル', id: 3 }] }]
  async speakers() {
    const list = await getJson(`${this.baseUrl}/speakers`, { fetchImpl: this.fetchImpl, timeoutMs: 8000 });
    return (Array.isArray(list) ? list : []).map((s) => ({
      name: s.name,
      styles: (s.styles || []).map((st) => ({ name: st.name, id: st.id })),
    }));
  }

  // 文を WAV(音のデータ)にする
  async synthesize(text, { speaker = 3, speed = 1, pitch = 0, intonation = 1, volume = 1 } = {}) {
    const q = new URLSearchParams({ text, speaker: String(speaker) });
    const query = (await request(`${this.baseUrl}/audio_query?${q}`, { method: 'POST', fetchImpl: this.fetchImpl, timeoutMs: 15000 })).data;
    if (!query || typeof query !== 'object') throw new Error('VOICEVOX の返事が読めません');
    query.speedScale = clamp(speed, 0.5, 2);
    query.pitchScale = clamp(pitch, -0.15, 0.15);
    query.intonationScale = clamp(intonation, 0, 2);
    query.volumeScale = clamp(volume, 0, 2);
    query.prePhonemeLength = 0.05;
    query.postPhonemeLength = 0.1;
    const res = await request(`${this.baseUrl}/synthesis?speaker=${encodeURIComponent(speaker)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'audio/wav' },
      body: JSON.stringify(query),
      fetchImpl: this.fetchImpl,
      timeoutMs: 30000,
      raw: true,
    });
    if (!res.ok) throw new Error(`VOICEVOX で声にできませんでした(${res.status})`);
    return Buffer.from(await res.arrayBuffer());
  }
}

function clamp(v, lo, hi) {
  const n = Number(v);
  if (!Number.isFinite(n)) return lo;
  return Math.min(hi, Math.max(lo, n));
}

// WAV の長さ(ミリ秒)。次の読み上げをいつ始めるかに使う
export function wavDurationMs(buf) {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;
  let pos = 12;
  let byteRate = null;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    if (id === 'fmt ') byteRate = buf.readUInt32LE(pos + 16);
    if (id === 'data') {
      if (!byteRate) return null;
      const dataSize = Math.min(size, buf.length - pos - 8);
      return Math.round((dataSize / byteRate) * 1000);
    }
    pos += 8 + size + (size % 2);
  }
  return null;
}
