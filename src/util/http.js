// 外部の API を呼ぶための小さな道具。時間切れとエラーの中身をそろえる。

export class HttpError extends Error {
  constructor(message, { status, body, url } = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.body = body;
    this.url = url;
  }
}

// URL からトークンなどが漏れないよう、記録に残すのは場所だけにする
function safeUrl(url) {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return '(不明な URL)';
  }
}

export async function request(url, { method = 'GET', headers = {}, body, timeoutMs = 20000, fetchImpl = globalThis.fetch, raw = false, redirect, signal } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    const init = { method, headers, body, signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal };
    if (redirect) init.redirect = redirect;
    if (body && typeof body.pipe === 'function') init.duplex = 'half';
    res = await fetchImpl(url, init);
  } catch (err) {
    clearTimeout(timer);
    if (signal?.aborted) throw new Error('中止しました');
    if (err.name === 'AbortError') throw new HttpError(`時間切れ: ${safeUrl(url)}`, { url: safeUrl(url) });
    throw new HttpError(`つながりません: ${safeUrl(url)} (${err.cause?.code || err.message})`, { url: safeUrl(url) });
  }
  if (raw) {
    clearTimeout(timer);
    return res;
  }
  let text;
  try {
    text = await res.text();
  } finally {
    clearTimeout(timer);
  }
  let data = text;
  const type = res.headers.get('content-type') || '';
  if (type.includes('json') && text) {
    try {
      data = JSON.parse(text);
    } catch {
      // JSON でないときは文字のまま返す
    }
  }
  if (!res.ok) {
    const detail = typeof data === 'object' && data
      ? (data.error?.message || data.message || data.error_description || data.detail || data.title || JSON.stringify(data).slice(0, 300))
      : String(text).slice(0, 300);
    throw new HttpError(`${res.status} ${safeUrl(url)}: ${detail}`, { status: res.status, body: data, url: safeUrl(url) });
  }
  return { status: res.status, headers: res.headers, data };
}

export async function getJson(url, opts = {}) {
  return (await request(url, { ...opts, method: 'GET' })).data;
}

export async function sendJson(url, method, payload, opts = {}) {
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  return (await request(url, { ...opts, method, headers, body: payload === undefined ? undefined : JSON.stringify(payload) })).data;
}

export async function postForm(url, fields, opts = {}) {
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded', ...(opts.headers || {}) };
  const body = new URLSearchParams(fields).toString();
  return (await request(url, { ...opts, method: 'POST', headers, body })).data;
}

// ログインの許可を取り消す。できたかだけを返す
export async function revoke(url, fields, fetchImpl) {
  try {
    await postForm(url, fields, { fetchImpl, timeoutMs: 8000 });
    return true;
  } catch {
    return false;
  }
}

export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    if (signal) {
      signal.addEventListener('abort', () => {
        clearTimeout(t);
        reject(new Error('中止しました'));
      }, { once: true });
    }
  });
}
