// 外部のサイトの代わりに返事をする、偽物の fetch。
// route('POST', 'https://api.x.com/2/tweets', (req) => ({ status: 201, json: {...} })) のように登録する。
// 登録していない呼び出しは失敗させ、何が呼ばれたかを calls に残す。
export function fakeFetch() {
  const routes = [];
  const calls = [];

  async function readBody(init) {
    const b = init?.body;
    if (b === undefined || b === null) return { text: '', form: null };
    if (typeof b === 'string') return { text: b, form: null };
    if (b instanceof FormData) return { text: '', form: b };
    if (b instanceof URLSearchParams) return { text: b.toString(), form: null };
    return { text: String(b), form: null };
  }

  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = (init.method || 'GET').toUpperCase();
    const { text, form } = await readBody(init);
    const headers = Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    let json = null;
    if (text && /json/.test(headers['content-type'] || '')) json = JSON.parse(text);
    const params = /x-www-form-urlencoded/.test(headers['content-type'] || '') ? Object.fromEntries(new URLSearchParams(text)) : null;
    const req = { url, method, headers, text, json, params, form, signal: init.signal };
    calls.push(req);
    const r = routes.find((x) => x.method === method && (typeof x.match === 'string' ? `${url.origin}${url.pathname}` === x.match : x.match.test(url.href)));
    if (!r) return new Response(JSON.stringify({ message: `偽物に登録がない: ${method} ${url.href}` }), { status: 599, headers: { 'content-type': 'application/json' } });
    const out = await r.handler(req);
    if (out instanceof Response) return out;
    const status = out.status || 200;
    if (out.json !== undefined) return new Response(JSON.stringify(out.json), { status, headers: { 'content-type': 'application/json' } });
    const noBody = [204, 205, 304].includes(status); // 中身のない返事
    return new Response(noBody ? null : (out.text ?? ''), { status, headers: out.headers || {} });
  };

  return {
    fetchImpl,
    calls,
    route(method, match, handler) {
      routes.unshift({ method, match, handler }); // 後から登録したものを優先
      return this;
    },
    callsTo(method, pathPart) {
      return calls.filter((c) => c.method === method && c.url.href.includes(pathPart));
    },
  };
}

// Twitch の EventSub のまねをする WebSocket
export class FakeSocket extends EventTarget {
  static all = [];
  constructor(url) {
    super();
    this.url = url;
    this.closed = false;
    FakeSocket.all.push(this);
  }

  deliver(obj) {
    this.dispatchEvent(Object.assign(new Event('message'), { data: JSON.stringify(obj) }));
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.dispatchEvent(new Event('close'));
  }
}
