// Claude(Anthropic)とのやりとり。動画はそのまま渡せないので、画像を渡す。
// 形は公式の説明(platform.claude.com/docs)で確かめた(2026-12-30)。本物にはまだ送っていない。
// 画像の量: 28×28 の点で1つ。長い辺が 2576 をこえると縮められる
import { askOnce, strict } from './ai-common.js';
import { request } from '../util/http.js';

const STOPS = {
  refusal: 'Claude が、答えるのを断りました',
  schema_enforcement_failed: 'Claude の答えが、決まった形になりませんでした。もう一度送ると、うまくいくことがあります',
};

export class Claude {
  constructor({ apiKey, fetchImpl = globalThis.fetch, baseUrl = 'https://api.anthropic.com' }) {
    Object.assign(this, { apiKey, fetchImpl, baseUrl });
  }

  headers() {
    return { 'x-api-key': this.apiKey, 'anthropic-version': '2026-10-21', 'Content-Type': 'application/json' };
  }

  async listModels() {
    const res = await askOnce('Claude', () => request(`${this.baseUrl}/v1/models?limit=100`, { headers: this.headers(), fetchImpl: this.fetchImpl }));
    return (res.data.data || []).map((m) => ({ id: m.id, displayName: m.display_name || m.id }));
  }

  async ask({ model, question, schema = null, images = [], maxOutput }) {
    const body = {
      model,
      max_tokens: maxOutput, // 考える分も入る
      output_config: { effort: 'medium', ...(schema ? { format: { type: 'json_schema', schema: strict(schema, ['maxItems']) } } : {}) },
      messages: [{
        role: 'user',
        content: [
          ...images.flatMap((i) => [{ type: 'text', text: `${i.label}:` }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: i.jpeg.toString('base64') } }]),
          { type: 'text', text: question },
        ],
      }],
    };
    const { data } = await askOnce('Claude', () => request(`${this.baseUrl}/v1/messages`, { method: 'POST', headers: this.headers(), body: JSON.stringify(body), fetchImpl: this.fetchImpl, timeoutMs: 5 * 60 * 1000 }));
    const problem = STOPS[data?.stop_reason] || null;
    const texts = (data?.content || []).filter((c) => c.type === 'text').map((c) => c.text || '');
    const u = data?.usage || {};
    return {
      text: problem ? '' : (schema ? texts.at(-1) || '' : texts.join('')).trim(),
      complete: data?.stop_reason === 'end_turn',
      input: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0),
      output: u.output_tokens || 0,
      problem,
    };
  }
}
