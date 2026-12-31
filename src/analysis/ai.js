// 分析の AI の差しこみ口。会社を足すときは、ここに1つ足し、値段を price.js に足す。
// make(鍵) → { ask({ model, question, schema, maxOutput, video か images }) → { text, complete, input, output, problem }, listModels() }
// sees: 'video'(動画をそのまま読める)か 'images'(続けて撮った写真を1枚に並べて渡す。sheets.js)
import { Gemini } from './gemini.js';
import { Claude } from './claude.js';
import { OpenAi } from './openai.js';

export const AIS = {
  gemini: {
    name: 'Gemini', maker: 'Google', secret: 'geminiApiKey', sees: 'video', maxOutput: 8000,
    setting: 'model', // 選んだモデルを入れる設定(analysis.*)
    sceneModel: 'gemini-4-neon', // 負けた場面を聞くときは、いつもこれ
    priceUrl: 'https://ai.google.dev/gemini-api/docs/pricing',
    make: (apiKey) => new Gemini({ apiKey }),
  },
  claude: {
    name: 'Claude', maker: 'Anthropic', secret: 'claudeApiKey', sees: 'images', maxOutput: 12000,
    setting: 'claudeModel',
    tokensOf: (w, h) => Math.ceil(w / 28) * Math.ceil(h / 28),
    priceUrl: 'https://platform.claude.com/docs/en/about-claude/pricing',
    make: (apiKey) => new Claude({ apiKey }),
  },
  openai: {
    name: 'GPT', maker: 'OpenAI', secret: 'openaiApiKey', sees: 'images', maxOutput: 16000,
    setting: 'openaiModel',
    // 新しいモデルの倍率は公式の表になかったので、ほかのモデルと同じ 1.2 とみる
    tokensOf: (w, h) => Math.ceil(Math.ceil(w / 32) * Math.ceil(h / 32) * 1.2),
    priceUrl: 'https://developers.openai.com/api/docs/pricing',
    make: (apiKey) => new OpenAi({ apiKey }),
  },
};

export const aiId = (s) => (Object.hasOwn(AIS, s.ai) ? s.ai : 'gemini');
export const aiOf = (s) => AIS[aiId(s)];
export const modelOf = (s) => s[aiOf(s).setting];
// 無料枠のキーか(Gemini だけ。ほかの会社にはない)
export const isFree = (s) => aiId(s) === 'gemini' && s.keyPlan === 'free';
export const noKey = (ai) => `${ai.name} の API キーが入っていません。「録画の分析」→「分析の AI」で入れてください`;
