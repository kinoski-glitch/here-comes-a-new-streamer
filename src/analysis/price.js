// AI の値段と、料金の計算。
// 値段は各社の公式の料金表(場所は ai.js の priceUrl)で確かめたものだけを書く。直したら CHECKED も直す。
// 単位は、100万トークンあたりのドル(有料枠)。
const CHECKED = { gemini: '2026-12-27', claude: '2026-12-30', gpt: '2026-12-30' };
export const YEN_PER_DOLLAR = 160; // 仮の値

// audio: 音声だけ値段がちがうとき。over: 1回に渡す量が limit を超えたときの値段。
// later: その日から値段が変わるもの
const RISE = { from: '2027-01-01T00:00:00+09:00', in: 1.5, out: 7.5 };
export const PRICES = {
  'gemini-4-carbon': { in: 4, out: 20 },
  'gemini-4-neon': { in: 3, out: 15 },
  'gemini-4-hydrogen': { in: 1.5, out: 7.5 },
  'gemini-helium': { in: 1.5, out: 7.5 },
  'gemini-3.8-flash': { in: 0.75, out: 3.75, later: RISE },
  'gemini-3.6-flash': { in: 0.75, out: 3.75, later: RISE },
  'gemini-3.5-flash-lite': { in: 0.3, out: 2.5 },
  'gemini-3.1-flash-lite': { in: 0.25, audio: 0.5, out: 1.5 },
  'gemini-3.1-pro-preview': { in: 2, out: 12, over: { limit: 200000, in: 4, out: 18 } },
  'claude-opus-5-6': { in: 4, out: 20 },
  'claude-sonnet-5-6': { in: 2, out: 10 },
  'claude-haiku-5-5': { in: 0.1, out: 0.5, over: { limit: 100000, in: 0.5, out: 2.5 } },
  'gpt-6.3-astra': { in: 8, out: 40, over: { limit: 272000, in: 16, out: 60 } },
  'gpt-6.2-sol': { in: 2, out: 10, over: { limit: 272000, in: 4, out: 15 } },
  'gpt-6.1-terra': { in: 1, out: 5, over: { limit: 272000, in: 2, out: 7.5 } },
  'gpt-6-luna': { in: 0.1, out: 0.5, over: { limit: 272000, in: 0.2, out: 0.75 } },
};

export const checkedOf = (model) => CHECKED[String(model).replace(/^models\//, '').split('-')[0]] || null;

// 値段がわからないモデルは null
export function priceOf(model, now = Date.now()) {
  const id = String(model || '').replace(/^models\//, '');
  const p = Object.hasOwn(PRICES, id) ? PRICES[id] : null;
  return p?.later && now >= Date.parse(p.later.from) ? p.later : p;
}

// 1回送るときの料金(円)。input は音声も入れた量
export function costYen(price, { input = 0, audio = 0, output = 0 }) {
  const p = price.over && input > price.over.limit ? price.over : price;
  return (((input - audio) * p.in + audio * (p.audio ?? p.in) + output * p.out) / 1e6) * YEN_PER_DOLLAR;
}
