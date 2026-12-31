// 分析の AI(Gemini・Claude・GPT)の選び。会社ごとの中身は、サーバーの src/analysis/ai.js から来る
import { store, on, api, act, el, $, $$ } from './core.js';

// このツールを開き直す前(本体が古いとき)は、これまでどおり Gemini
const OLD = { gemini: { name: 'Gemini', maker: 'Google', secret: 'geminiApiKey', sees: 'video', setting: 'model', priceUrl: 'https://ai.google.dev/gemini-api/docs/pricing', models: [] } };

const all = () => store.info?.ais || OLD;
export const aiIdNow = () => (all()[store.settings?.analysis?.ai] ? store.settings.analysis.ai : 'gemini');
export const aiNow = () => all()[aiIdNow()];
export const modelNow = () => store.settings?.analysis?.[aiNow().setting] || '';
export const hasAiKey = () => Boolean(store.secrets[aiNow().secret]);
export const isFreeKey = () => aiIdNow() === 'gemini' && store.settings?.analysis?.keyPlan === 'free';

const fill = (sel, models, value) => {
  const ids = models.map((m) => m.id);
  sel.replaceChildren(...[...models, ...(value && !ids.includes(value) ? [{ id: value }] : [])].map((m) => el('option', { value: m.id, text: m.displayName && m.displayName !== m.id ? `${m.id}(${m.displayName})` : m.id })));
  sel.value = value;
};

const loaded = {}; // 読み込んだモデルの一覧

function paint() {
  if (!store.settings) return;
  const id = aiIdNow();
  const ai = aiNow();
  for (const n of $$('[data-ai]')) n.hidden = n.dataset.ai !== id;
  for (const n of $$('[data-sees]')) n.hidden = n.dataset.sees !== ai.sees;
  for (const n of $$('[data-ai-name]')) n.textContent = `${ai.maker} の ${ai.name}`;
  const sel = $(`#tab-analysis [data-ai="${id}"] select`);
  if (sel && document.activeElement !== sel) fill(sel, loaded[id] || ai.models.map((m) => ({ id: m })), modelNow());
  const p = store.state?.platforms?.ai;
  const s = $('#aiState');
  const own = p?.detail?.startsWith(`${ai.name}`) && p.status !== 'off' && hasAiKey();
  s.className = `state-text ${own ? p.status : hasAiKey() ? 'ok' : 'off'}`;
  s.textContent = own ? p.detail : hasAiKey() ? `${ai.name} の API キーが入っています` : `${ai.name} の API キーは、まだ入っていません`;
}

export function initAi() {
  for (const ev of ['settings', 'state', 'secrets']) on(ev, paint);
  $('#btnLoadModels').addEventListener('click', (e) =>
    act(e.currentTarget, async () => {
      const id = aiIdNow();
      const r = await api('/api/ai/models');
      loaded[id] = r.models;
      paint();
      return r;
    }, { ok: (r) => `${r.models.length} 個のモデルを読み込みました(「録画の分析」で選べます)` }),
  );
  paint();
}
