// Google Gemini API とのやりとり(動画をそのまま読める AI)。
// API キーは Google AI Studio(aistudio.google.com)で作る。
// 無料枠では、送った内容が Google の改善に使われることがある(docs/setup.md に注意を書いた)。
import { request, HttpError } from '../util/http.js';

export class Gemini {
  constructor({ apiKey, fetchImpl = globalThis.fetch, baseUrl = 'https://generativelanguage.googleapis.com' }) {
    if (!apiKey) throw new Error('Gemini の API キーが入っていません');
    this.apiKey = apiKey;
    this.fetchImpl = fetchImpl;
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  headers(extra = {}) {
    return { 'x-goog-api-key': this.apiKey, ...extra };
  }

  async listModels() {
    const out = [];
    let pageToken = '';
    for (let i = 0; i < 5; i++) {
      const q = new URLSearchParams({ pageSize: '200' });
      if (pageToken) q.set('pageToken', pageToken);
      const res = await request(`${this.baseUrl}/v1beta/models?${q}`, { headers: this.headers(), fetchImpl: this.fetchImpl });
      for (const m of res.data.models || []) {
        if (!(m.supportedGenerationMethods || []).includes('generateContent')) continue;
        out.push({ id: String(m.name).replace(/^models\//, ''), displayName: m.displayName || m.name, inputTokenLimit: m.inputTokenLimit || null });
      }
      pageToken = res.data.nextPageToken;
      if (!pageToken) break;
    }
    return out;
  }

  // 聞く。video: { data, fps, resolution }
  async ask({ model, question, schema = null, video = null, maxOutput }) {
    return readOutput(await this.interact({
      model,
      store: false,
      generation_config: { max_output_tokens: maxOutput, thinking_level: 'medium' },
      ...(schema ? { response_format: { type: 'text', mime_type: 'application/json', schema } } : {}),
      input: [
        ...(video ? [{ type: 'video', mime_type: 'video/mp4', resolution: video.resolution, processing: { type: 'static', fps: video.fps, content_layers: ['frames'] }, data: video.data.toString('base64') }] : []),
        { type: 'text', text: question },
      ],
    }));
  }

  // 動画や文を渡して、答えをもらう(Interactions API)。1回だけ送り、自動ではやり直さない(二重に料金がかからないように)
  async interact(body) {
    try {
      const res = await request(`${this.baseUrl}/v1beta/interactions`, {
        method: 'POST',
        headers: this.headers({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(body),
        fetchImpl: this.fetchImpl,
        timeoutMs: 5 * 60 * 1000,
      });
      return res.data;
    } catch (err) {
      if (err instanceof HttpError && err.status === 429) err.message = 'Gemini の利用上限に達したか、残高が足りません。Google AI Studio で確かめてください(料金はかかっていません)';
      throw err;
    }
  }
}

// 返事から、答えの文と、使った量を取り出す(考えた分も、答えの値段がかかる)
export function readOutput(data) {
  const text = (data?.steps || []).filter((s) => s.type === 'model_output').flatMap((s) => s.content || []).filter((c) => c.type === 'text').map((c) => c.text || '').join('').trim();
  const u = data?.usage || {};
  return { text, complete: data?.status === 'completed', input: u.total_input_tokens || 0, output: (u.total_output_tokens || 0) + (u.total_thought_tokens || 0), problem: null };
}

// ```json ... ``` で囲まれていても、前後に文があっても JSON を取り出す
export function parseJsonLoose(text) {
  const t = String(text || '').trim();
  try {
    return JSON.parse(t);
  } catch {
    // 続けて探す
  }
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) {
    try {
      return JSON.parse(fence[1]);
    } catch {
      // 続けて探す
    }
  }
  const first = t.indexOf('{');
  const last = t.lastIndexOf('}');
  if (first >= 0 && last > first) {
    try {
      return JSON.parse(t.slice(first, last + 1));
    } catch {
      // あきらめる
    }
  }
  throw new Error('AI の答えを JSON として読めませんでした');
}
