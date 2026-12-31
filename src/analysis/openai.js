// GPT(OpenAI)とのやりとり。動画はそのまま渡せないので、画像を渡す。
// 形は公式の説明(developers.openai.com/api/docs)で確かめた(2026-12-30)。本物にはまだ送っていない。
import { askOnce, strict } from './ai-common.js';
import { request } from '../util/http.js';

export class OpenAi {
  constructor({ apiKey, fetchImpl = globalThis.fetch, baseUrl = 'https://api.openai.com' }) {
    Object.assign(this, { apiKey, fetchImpl, baseUrl });
  }

  headers() {
    return { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' };
  }

  async listModels() {
    const res = await askOnce('OpenAI', () => request(`${this.baseUrl}/v1/models`, { headers: this.headers(), fetchImpl: this.fetchImpl }));
    // 絵や音だけのモデルもまじるので、GPT だけにする
    return (res.data.data || []).map((m) => String(m.id)).filter((id) => /^gpt-\d/.test(id) && !/audio|image|realtime|transcribe|tts|search/.test(id)).sort().reverse().map((id) => ({ id, displayName: id }));
  }

  async ask({ model, question, schema = null, images = [], maxOutput }) {
    const body = {
      model,
      store: false,
      max_output_tokens: maxOutput, // 考える分も入る
      reasoning: { effort: 'medium' },
      input: [{
        role: 'user',
        content: [
          ...images.flatMap((i) => [{ type: 'input_text', text: `${i.label}:` }, { type: 'input_image', image_url: `data:image/jpeg;base64,${i.jpeg.toString('base64')}`, detail: 'high' }]),
          { type: 'input_text', text: question },
        ],
      }],
      // 数の一覧(enum)を渡せるかは公式の説明で確かめられなかったので外す。番号のまちがいは check.js で落とす
      ...(schema ? { text: { format: { type: 'json_schema', name: 'answer', strict: true, schema: strict(schema, ['maxItems'], { numberEnum: false }) } } } : {}),
    };
    const { data } = await askOnce('OpenAI', () => request(`${this.baseUrl}/v1/responses`, { method: 'POST', headers: this.headers(), body: JSON.stringify(body), fetchImpl: this.fetchImpl, timeoutMs: 5 * 60 * 1000 }));
    const parts = (data?.output || []).filter((o) => o.type === 'message').flatMap((o) => o.content || []);
    const refused = parts.some((p) => p.type === 'refusal');
    return {
      text: refused ? '' : parts.filter((p) => p.type === 'output_text').map((p) => p.text || '').join('').trim(),
      complete: data?.status === 'completed',
      input: data?.usage?.input_tokens || 0,
      output: data?.usage?.output_tokens || 0,
      problem: refused ? 'GPT が、答えるのを断りました' : null,
    };
  }
}
