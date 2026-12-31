// AI とのやりとりで、どの会社でも同じところ
import { HttpError } from '../util/http.js';

// 1回だけ送る。自動ではやり直さない(二重に料金がかからないように)。鍵のまちがいの返事には鍵の一部が入ることがあるので、こちらの文に替える
export async function askOnce(name, fn) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof HttpError) {
      if (err.status === 401 || err.status === 403) err.message = `${name} の API キーが正しくないか、使えなくなっています`;
      if (err.status === 429) err.message = `${name} の利用上限に達したか、残高が足りません。${name} の管理画面で確かめてください`;
    }
    throw err;
  }
}

// 答えの形(JSON Schema)を、書いていない項目を許さない形にする。drop は、その会社が受けつけない書き方
export function strict(schema, drop = [], { numberEnum = true } = {}) {
  const walk = (s) => {
    const out = Object.fromEntries(Object.entries(s).filter(([k]) => !drop.includes(k) && (numberEnum || k !== 'enum' || s.type !== 'integer')));
    if (out.items) out.items = walk(out.items);
    if (out.properties) {
      out.properties = Object.fromEntries(Object.entries(out.properties).map(([k, v]) => [k, walk(v)]));
      out.additionalProperties = false;
    }
    return out;
  };
  return walk(schema);
}
