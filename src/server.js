// 操作パネルとオーバーレイを配る小さな Web サーバー。
// ・ふだんは自分の PC(127.0.0.1)からだけ受け付ける
// ・操作(POST)には、パネルにだけ埋めこんだ合言葉(トークン)を必須にする
//   → 他のサイトを開いていても、勝手に配信を止められたりしない
// ・Host の名前も確かめる(DNS リバインディングという攻撃を防ぐ)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import dgram from 'node:dgram';
import { timingSafeEqual } from 'node:crypto';
import { APP_ROOT } from './config.js';
import { createLogger } from './util/log.js';
import { HttpError } from './util/http.js';

const log = createLogger('サーバー');
const PUBLIC_DIR = path.join(APP_ROOT, 'public');
const MAX_BODY = 12 * 1024 * 1024; // 画像付きの投稿を受け取れる大きさ

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

// 外から読み込んでよい画像の置き場(Twitch のエモート)
const IMG_SRC = "'self' data: blob: https://static-cdn.jtvnw.net";
const CSP_PANEL = `default-src 'self'; script-src 'self'; style-src 'self'; img-src ${IMG_SRC}; media-src 'self' blob: data:; connect-src 'self'; font-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'`;
// 配信ソフトのブラウザソースの「カスタム CSS」が効くよう、オーバーレイだけは style の直書きを許す(スクリプトは許さない)
const CSP_OVERLAY = `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src ${IMG_SRC}; media-src 'self' blob: data:; connect-src 'self'; font-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'; object-src 'none'`;

// オーバーレイごとに変える名前と、その名前で見せるもの
const OVERLAY_HOST = /^ov-[a-z0-9]{1,8}\.localhost:\d+$/i;
const OVERLAY_PATHS = ['/overlay/', '/shared/', '/tts/audio/', '/events', '/api/overlay-config', '/api/overlay-layout'];

// パネルだけが受け取れる知らせ
const PANEL_TOPICS = new Set(['log', 'launch', 'analysis', 'matches', 'scenes', 'videos', 'settings', 'studio', 'studio-state']);

function isLoopback(addr) {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (!a.internal && a.family === 'IPv4') out.push(a.address);
  }
  return out;
}

// 家の中のアドレスか。それ以外(100.64〜100.127 は Tailscale など)は、外からつなぐためのもの
const isHome = (a) => /^(192\.168|10|172\.(1[6-9]|2\d|3[01]))\./.test(a);

// スマホに見せるアドレス。仮想の機械のものなどが混ざるので、ふだんの通信に使っているものを選ぶ(何も送らない)
async function phoneAddress(list = lanAddresses()) {
  const usual = await new Promise((resolve) => {
    const s = dgram.createSocket('udp4');
    const done = (a) => {
      s.close();
      resolve(a);
    };
    s.once('error', () => done(null));
    s.connect(9, '192.0.2.1', () => done(s.address().address));
  });
  return list.find((a) => a === usual && isHome(a)) || list.find(isHome) || list[0] || null;
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// 失敗の種類ごとの返し方:
// ・こちらで決めた断り(HttpApiError)はその番号
// ・外のサービス(Twitch など)からの失敗は 502(相手側の問題)
// ・プログラムのまちがい(TypeError など)は 500 としてログに残す
// ・それ以外(「Streamlabs につながっていません」など、理由を書いた失敗)は 400
function errorStatus(err) {
  if (err instanceof HttpApiError) return err.status;
  if (err instanceof HttpError) return 502;
  if (err instanceof TypeError || err instanceof ReferenceError || err instanceof SyntaxError || err instanceof RangeError) return 500;
  return 400;
}

export class HttpApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// onPhone: スマホが、合言葉つきのリンクで開いた
export function createServer({ config, bus, port, onPhone = () => {} }) {
  const routes = new Map(); // "GET /api/x" -> { handler, auth }
  const prefixRoutes = []; // { method, prefix, handler }

  // raw: 中身を JSON にせず、そのまま渡す(映像) / local: この PC からだけ
  function route(method, pathname, handler, { auth = true, raw = false, local = false } = {}) {
    routes.set(`${method} ${pathname}`, { handler, auth, raw, local });
  }
  function prefixRoute(method, prefix, handler) {
    prefixRoutes.push({ method, prefix, handler });
  }

  function allowedHosts() {
    const p = port;
    const names = [`127.0.0.1:${p}`, `localhost:${p}`, `[::1]:${p}`];
    if (config.settings.server.lan) for (const a of lanAddresses()) names.push(`${a}:${p}`);
    return names;
  }

  function securityHeaders(res, csp) {
    res.setHeader('Content-Security-Policy', csp);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    // オーバーレイはパネルの「見本」に埋めこめるよう、同じサイトの中からだけ許す
    res.setHeader('X-Frame-Options', csp === CSP_OVERLAY ? 'SAMEORIGIN' : 'DENY');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Cache-Control', 'no-store');
  }

  function sendJson(res, status, value) {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(value));
  }

  function sendText(res, status, text) {
    res.statusCode = status;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end(text);
  }

  // 文字だけの返事だと、スマホのブラウザがファイルとして保存しようとすることがあるので、ページで返す
  function sendRefusal(res) {
    securityHeaders(res, "default-src 'none'; frame-ancestors 'none'");
    res.statusCode = 403;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>配信者現る！</title><h1>まだ開けません</h1><p>PC のパネルの「スマホで操作」で QR コードを出して、もう一度カメラで読み取ってください。</p></html>');
  }

  function serveStatic(res, rel) {
    const file = path.normalize(path.join(PUBLIC_DIR, rel));
    if (!file.startsWith(PUBLIC_DIR + path.sep)) return sendText(res, 403, '見られません');
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      return sendText(res, 404, '見つかりません');
    }
    if (stat.isDirectory()) return serveStatic(res, path.join(rel, 'index.html'));
    const ext = path.extname(file).toLowerCase();
    res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
    if (ext === '.html' && /^(panel|studio)\//.test(rel.replace(/\\/g, '/'))) {
      // パネルにだけ合言葉を埋めこむ。他のサイトからはこのページを読めない(同一オリジンポリシー)
      const html = fs.readFileSync(file, 'utf8').replace('{{HUB_TOKEN}}', config.getSecret('panelToken'));
      return res.end(html);
    }
    fs.createReadStream(file).pipe(res);
  }

  async function readBody(req, raw) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) throw new HttpApiError(413, '送られたデータが大きすぎます');
      chunks.push(chunk);
    }
    if (raw) return Buffer.concat(chunks);
    if (!size) return {};
    let value;
    try {
      value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw new HttpApiError(400, 'JSON として読めません');
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpApiError(400, '中身は { } の形で送ってください');
    return value;
  }

  const handle = async (req, res) => {
    let url;
    let pathname;
    try {
      url = new URL(req.url, 'http://placeholder');
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return sendText(res, 400, '読めない URL です');
    }
    const remote = req.socket.remoteAddress;

    // 1. Host の確認。オーバーレイ用の名前では、オーバーレイに要るものだけを見せる
    const isOverlayHost = isLoopback(remote) && OVERLAY_HOST.test(String(req.headers.host || '')) && String(req.headers.host).endsWith(`:${port}`);
    if (isOverlayHost) {
      if (req.method !== 'GET' || !OVERLAY_PATHS.some((p) => pathname === p || (p.endsWith('/') && pathname.startsWith(p)))) return sendText(res, 421, 'この名前ではオーバーレイだけを出しています');
    } else if (!allowedHosts().includes(String(req.headers.host || '').toLowerCase())) {
      return sendText(res, 421, 'この名前では受け付けていません');
    }

    // 2. 自分の PC 以外からの接続は、LAN 公開が有効で、合言葉を持っているときだけ
    if (!isLoopback(remote)) {
      if (!config.settings.server.lan) return sendText(res, 403, 'この PC からだけ使えます');
      const token = config.getSecret('panelToken');
      const cookies = parseCookies(req.headers.cookie);
      const q = url.searchParams.get('k');
      const known = Boolean(q) && safeEqual(q, token);
      // 知らせの通り道(/events)は送り直さない。送り直すと topics が落ちて、チャットなどが届かなくなる
      if (known && pathname !== '/events') {
        // Strict だと、カメラや LINE から開いたときに、次のページへ Cookie が送られない
        res.setHeader('Set-Cookie', `hub_token=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000`);
        onPhone();
        res.statusCode = 302;
        // "//別のサイト" のような行き先にされないよう、自分の中のページだけに戻す
        res.setHeader('Location', `/${pathname.replace(/^[\\/]+/, '')}`);
        return res.end();
      }
      if (!known && (!cookies.hub_token || !safeEqual(cookies.hub_token, token))) {
        return sendRefusal(res);
      }
    }

    try {
      // 3. API
      const key = `${req.method} ${pathname}`;
      const r = routes.get(key);
      if (r) {
        securityHeaders(res, CSP_PANEL);
        if (r.local && !isLoopback(remote)) return sendJson(res, 403, { error: 'この PC からだけ使えます' });
        if (r.auth) {
          const given = req.headers['x-hub-token'];
          if (!given || !safeEqual(given, config.getSecret('panelToken'))) {
            return sendJson(res, 403, { error: '合言葉がちがいます。パネルを開き直してください' });
          }
          if (req.method === 'POST' && !String(req.headers['content-type'] || '').startsWith(r.raw ? 'application/octet-stream' : 'application/json')) {
            return sendJson(res, 415, { error: 'JSON で送ってください' });
          }
        }
        const body = req.method === 'POST' ? await readBody(req, r.raw) : {};
        const result = await r.handler({ req, res, url, body, query: Object.fromEntries(url.searchParams) });
        if (!res.writableEnded && !res.headersSent) sendJson(res, 200, result === undefined ? { ok: true } : result);
        return;
      }
      for (const p of prefixRoutes) {
        if (p.method === req.method && pathname.startsWith(p.prefix)) {
          securityHeaders(res, CSP_OVERLAY);
          return await p.handler({ req, res, url, pathname, query: Object.fromEntries(url.searchParams) });
        }
      }

      // 4. 知らせの通り道(SSE)
      if (req.method === 'GET' && pathname === '/events') {
        let topics = (url.searchParams.get('topics') || 'state').split(',').map((s) => s.trim()).filter(Boolean);
        // ログや設定などパネル向けの知らせは、合言葉を持っているときだけ流す
        const k = url.searchParams.get('k');
        const isPanel = Boolean(k) && safeEqual(k, config.getSecret('panelToken'));
        if (!isPanel) topics = topics.filter((t) => !PANEL_TOPICS.has(t));
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store',
          Connection: 'keep-alive',
          'X-Content-Type-Options': 'nosniff',
        });
        bus.addClient(res, topics);
        return;
      }

      // 5. 画面のファイル
      if (req.method === 'GET') {
        if (pathname === '/' || pathname === '/panel') {
          res.statusCode = 302;
          res.setHeader('Location', '/panel/');
          return res.end();
        }
        const isStudio = pathname.startsWith('/studio/'); // 配信の画面。この PC からだけ
        if (isStudio && !isLoopback(remote)) return sendText(res, 403, 'この PC からだけ使えます');
        const isPanel = pathname.startsWith('/panel/') || isStudio;
        securityHeaders(res, isPanel ? CSP_PANEL : CSP_OVERLAY);
        if (isPanel || pathname.startsWith('/overlay/') || pathname.startsWith('/shared/')) {
          return serveStatic(res, pathname.slice(1));
        }
      }
      sendText(res, 404, '見つかりません');
    } catch (err) {
      const status = errorStatus(err);
      if (status >= 500) log.error(`${req.method} ${pathname} で問題が起きました`, err);
      if (!res.headersSent) sendJson(res, status, { error: err.message || '問題が起きました' });
      else res.end();
    }
  };
  const server = http.createServer(handle);

  // スマホ用の受け口。この PC 用とは別にして、開き直さなくても開け閉めできるようにする
  let lan = null;
  async function setLan(on) {
    if (on === Boolean(lan)) return;
    if (!on) {
      const old = lan;
      lan = null;
      old.closeAllConnections(); // つながっているスマホも、すぐに切る
      return void old.close();
    }
    const next = http.createServer(handle);
    lan = next;
    await listenOn(next, '0.0.0.0').catch((err) => {
      if (lan === next) lan = null;
      throw new Error(`スマホ用の入り口を開けませんでした(${err.code || err.message})`);
    });
    next.on('error', (err) => log.warn('スマホ用の入り口', err.message));
  }

  function listenOn(target, host) {
    return new Promise((resolve, reject) => {
      target.once('error', reject);
      target.listen(port, host, () => {
        target.off('error', reject);
        resolve();
      });
    });
  }

  return {
    server,
    route,
    prefixRoute,
    lanAddresses,
    phoneAddress,
    setLan,
    async listen() {
      await listenOn(server, '127.0.0.1');
      if (config.settings.server.lan) await setLan(true).catch((err) => log.warn(err.message));
    },
    async close() {
      await setLan(false);
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
