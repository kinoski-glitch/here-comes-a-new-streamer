// サーバーの守り(合言葉・Host・CSP・ファイルの外への読み出し)と、パネルからの操作をまとめて確かめる
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FakeStreamlabs } from './helpers/fake-streamlabs.js';
import { FakeObs } from './helpers/fake-obs.js';
import { waitFor } from './helpers/wait.js';
import { startHub } from '../src/main.js';
import { createLogger } from '../src/util/log.js';

process.env.HUB_QUIET = '1';

const logger = createLogger('テスト');
let hub;
let fake;
let token;
const fakeObs = new FakeObs({ password: 'obs-himitsu' });
const asked = []; // にせの Gemini に送ったもの
let base;
const port = 19000 + Math.floor(Math.random() * 800);

const HOME = ['USERPROFILE', 'HOME', 'APPDATA'];
const realHome = HOME.map((k) => process.env[k]);

before(async () => {
  fake = await new FakeStreamlabs().start();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-srv-'));
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ broadcast: { software: 'streamlabs' } }));
  for (const k of HOME) process.env[k] = dataDir; // 使う人の本物の録画を見ない
  hub = await startHub({
    dataDir,
    port,
    streamlabs: fake.options(),
    obs: { WebSocketImpl: fakeObs.WebSocketImpl() },
    obsScene: { backup: async () => 'data/backups/x' }, // 本物の OBS のフォルダは見ない
    mrReader: false,
    load: false,
    driverErrors: async () => [123],
    speed: { measure: async () => ({ down: 100, up: 50, ping: 9, busyPing: 20 }) }, // 本物の回線は測らない
    voice: false,
    tts: { engineFactory: () => ({ version: async () => '0.0.0', speakers: async () => [], synthesize: async () => Buffer.alloc(0) }) },
    // 本物の Gemini には絶対につながない
    scenes: { findGame: async () => null, makeAi: () => ({ ask: async (request) => (asked.push(request), { text: '答え', complete: true, input: 1, output: 1, problem: null }) }) },
    control: { gameDetector: async () => ({ exe: 'StreetFighter6.exe', name: 'スト6', category: 'Street Fighter 6' }) },
  });
  base = `http://127.0.0.1:${port}`;
  token = hub.config.getSecret('panelToken');
  await waitFor(() => hub.bus.state.software.connected);
});

after(async () => {
  await hub.close();
  await fake.stop();
  HOME.forEach((k, i) => (realHome[i] === undefined ? delete process.env[k] : (process.env[k] = realHome[i])));
});

function raw(pathname, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function api(pathname, body, { auth = true } = {}) {
  const res = await fetch(base + pathname, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...(auth ? { 'X-Hub-Token': token } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: await res.json().catch(() => null) };
}

// SSE を少しのあいだ読む
async function readEvents(query, ms, during = async () => {}) {
  const ctrl = new AbortController();
  const res = await fetch(`${base}/events?${query}`, { signal: ctrl.signal });
  const reader = res.body.getReader();
  let text = '';
  const reading = (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        text += Buffer.from(value).toString('utf8');
      }
    } catch {
      // 止めた
    }
  })();
  await new Promise((r) => setTimeout(r, 50));
  await during();
  await new Promise((r) => setTimeout(r, ms));
  ctrl.abort();
  await reading;
  return text;
}

test('パネルのページには合言葉が埋めこまれ、厳しい CSP が付く', async () => {
  const r = await raw('/panel/');
  assert.equal(r.status, 200);
  assert.ok(r.text.includes(`content="${token}"`));
  assert.ok(!r.text.includes('{{HUB_TOKEN}}'));
  const csp = r.headers['content-security-policy'];
  assert.match(csp, /script-src 'self';/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.equal(r.headers['x-frame-options'], 'DENY');
  const o = await raw('/overlay/chat.html');
  assert.equal(o.status, 200);
  assert.match(o.headers['content-security-policy'], /frame-ancestors 'self'/);
  assert.ok(!o.text.includes(token), 'オーバーレイには合言葉を入れない');
});

test('オーバーレイ用の名前: 表示に要るものだけを出し、パネル(合言葉)と操作は出さない', async () => {
  const at = (p, opt = {}) => raw(p, { ...opt, headers: { Host: `ov-12.localhost:${port}`, ...opt.headers } });
  assert.equal((await at('/overlay/chat.html')).status, 200);
  assert.equal((await at('/api/overlay-config')).status, 200);
  for (const p of ['/panel/', '/panel/phone.html', '/api/state', '/', '/overlay/..%2fpanel/index.html']) {
    const r = await at(p, { headers: { 'X-Hub-Token': token } });
    assert.ok(!r.text.includes(token), p);
    if (!p.startsWith('/overlay/')) assert.equal(r.status, 421, p);
  }
  const post = await at('/api/mic/toggle', { method: 'POST', headers: { 'X-Hub-Token': token, 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(post.status, 421);
  for (const host of [`ov-1.localhost:${port + 1}`, `ov-1.localhost.evil.example:${port}`, `x.localhost:${port}`]) {
    assert.equal((await raw('/overlay/chat.html', { headers: { Host: host } })).status, 421, host);
  }
});

test('かんたん配信の窓口: 合言葉と、映像の形を確かめる。選んでいないときは動かない', async () => {
  const page = await raw('/studio/');
  assert.equal(page.status, 200);
  assert.ok(page.text.includes(token));
  assert.match(page.headers['content-security-policy'], /script-src 'self'/);
  const send = (headers) => raw('/api/studio/push', { method: 'POST', headers, body: 'xx' });
  assert.equal((await send({ 'Content-Type': 'application/octet-stream' })).status, 403);
  assert.equal((await send({ 'X-Hub-Token': token, 'Content-Type': 'application/json' })).status, 415);
  for (const p of ['open', 'hello', 'head', 'stream', 'record']) {
    assert.equal((await api(`/api/studio/${p}`, {}, { auth: false })).status, 403, p);
    assert.match((await api(`/api/studio/${p}`, {})).data.error, /かんたん配信を選んで/, p);
  }
  assert.equal((await api('/api/settings', { patch: { studio: { quality: '8k' } } })).status, 400);
  assert.equal((await api('/api/settings', { patch: { studio: { secondUrl: 'http://x' } } })).status, 400);
  const bad = await api('/api/secret', { key: 'secondStreamKey', value: 'a <b' });
  assert.equal(bad.status, 400);
});

test('スマホの手元の画面: 合言葉が入り、配信の画面づくりは合言葉がないと動かない', async () => {
  const page = await raw('/panel/phone.html');
  assert.equal(page.status, 200);
  assert.ok(page.text.includes(token));
  assert.match(page.headers['content-security-policy'], /script-src 'self'/);
  assert.equal((await api('/api/scene/build', {}, { auth: false })).status, 403);
  assert.equal((await api('/api/lag', {}, { auth: false })).status, 403);
  assert.equal((await api('/api/speed', {}, { auth: false })).status, 403);
  assert.equal((await api('/api/speed', {})).data.down, 100);
  assert.equal((await api('/api/load')).data.speeds.length, 1);
  assert.equal((await api('/api/twitch/chat', { text: 'a' }, { auth: false })).status, 403);
  const marked = await api('/api/lag', {});
  const { lags, driverErrors } = (await api('/api/load')).data;
  assert.deepEqual(driverErrors, [123]);
  assert.deepEqual(lags.map((l) => l.time), [marked.data.time]);
  assert.equal((await api('/api/lag/delete', { day: (await api('/api/load')).data.day, time: marked.data.time })).status, 200);
  assert.deepEqual((await api('/api/load')).data.lags, []);
  assert.equal(fake.scenes.length, 3);
});

test('ちがう Host 名は断る(DNS リバインディング対策)', async () => {
  const r = await raw('/api/overlay-config', { headers: { Host: `evil.example:${port}` } });
  assert.equal(r.status, 421);
});

test('合言葉なし・JSON でない操作は断る', async () => {
  assert.equal((await api('/api/state', undefined, { auth: false })).status, 403);
  assert.equal((await api('/api/mic/toggle', {}, { auth: false })).status, 403);
  const r = await raw('/api/settings', { method: 'POST', headers: { 'X-Hub-Token': token, 'Content-Type': 'text/plain' }, body: '{}' });
  assert.equal(r.status, 415);
  const wrong = await raw('/api/state', { headers: { 'X-Hub-Token': `${token}x` } });
  assert.equal(wrong.status, 403);
  // オーバーレイ用の設定は合言葉なしで読める(秘密は入っていない)
  const oc = await api('/api/overlay-config', undefined, { auth: false });
  assert.equal(oc.status, 200);
  assert.ok(!JSON.stringify(oc.data).includes(token));
});

test('public の外のファイルは読めない・壊れた URL は 400', async () => {
  for (const p of ['/overlay/..%2f..%2fsrc%2fconfig.js', '/overlay/%2e%2e/%2e%2e/package.json', '/shared/..%5c..%5cpackage.json']) {
    const r = await raw(p);
    assert.ok([403, 404].includes(r.status), `${p} → ${r.status}`);
    assert.ok(!r.text.includes('DEFAULTS'));
  }
  assert.equal((await raw('/overlay/%E0%A4%A')).status, 400);
  assert.equal((await raw('/data/secrets.json')).status, 404);
});

test('状態を読むと、鍵の中身は出さず「入っているか」だけ返す', async () => {
  await api('/api/secret', { key: 'geminiApiKey', value: 'AIza-test-key' });
  const r = await api('/api/state');
  assert.equal(r.status, 200);
  assert.equal(r.data.secrets.geminiApiKey, true);
  assert.equal(r.data.secrets.panelToken, undefined);
  assert.ok(!JSON.stringify(r.data).includes('AIza-test-key'));
  assert.equal((await api('/api/secret', { key: 'panelToken', value: 'x' })).status, 400, '合言葉はパネルから変えられない');
  assert.equal((await api('/api/secret', { key: 'discordWebhookUrl', value: 'https://evil.example/hook' })).status, 400);
});

test('設定の保存: 形のちがう値は理由つきで断る', async () => {
  const ok = await api('/api/settings', { patch: { chat: { fontSize: 30 } } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.settings.chat.fontSize, 30);
  const bad = await api('/api/settings', { patch: { chat: { fontSize: 'big' } } });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /chat\.fontSize/);
  assert.equal(hub.config.settings.chat.fontSize, 30);
  assert.equal((await api('/api/settings', { patch: [] })).status >= 400, true);
});

test('知らせ(SSE): ログはパネルの合言葉があるときだけ流れる', async () => {
  const say = async () => logger.warn('テストの記録');
  const noKey = await readEvents('topics=state,log', 100, say);
  assert.ok(noKey.includes('event: state'));
  assert.ok(!noKey.includes('event: log'));
  const withKey = await readEvents(`topics=state,log&k=${encodeURIComponent(token)}`, 150, say);
  assert.ok(withKey.includes('event: log'));
});

test('パネルから: タイトル・マイク・シーン・離席。配信の始まりと終わりは Streamlabs から届く', async () => {
  await api('/api/settings', { patch: { stream: { title: 'テスト配信' } } });
  const titles = await api('/api/stream/titles');
  assert.equal(titles.data.twitch, '【スト6】テスト配信');

  fake.setStreaming('live');
  await waitFor(() => hub.bus.state.streaming);

  const mic = await api('/api/mic/toggle', {});
  assert.equal(mic.data.micMuted, true);
  assert.equal(fake.mic.muted, true);

  assert.equal((await api('/api/scene/set', { name: 'VTuber' })).status, 200);
  assert.equal(fake.active, 's3');
  assert.equal((await api('/api/scene/set', { name: 'ない' })).status, 400);

  const afk = await api('/api/afk/toggle', { minutes: 3 });
  assert.equal(afk.data.afk, true);
  assert.equal(fake.active, 's2');
  await api('/api/afk/toggle', {});
  assert.equal(fake.active, 's3');

  fake.setStreaming('offline');
  await waitFor(() => !hub.bus.state.streaming);
  const sessions = await api('/api/sessions');
  assert.equal(sessions.data.sessions.length, 1);
  assert.ok(sessions.data.sessions[0].endedAt);
});

test('パネルから: 配信ソフトを OBS に変え、パスワードを入れて、画面を作る。配信中は変えられない', async () => {
  const choose = (software) => api('/api/settings', { patch: { broadcast: { software } } });
  assert.equal((await choose('xsplit')).status, 400);
  assert.equal((await api('/api/settings', { patch: { obs: { port: 99999 } } })).status, 400);
  fake.setStreaming('live');
  await waitFor(() => hub.bus.state.streaming);
  const refused = await choose('obs');
  assert.equal(refused.status, 400);
  assert.match(refused.data.error, /配信中・録画中は/);
  fake.setStreaming('offline');
  await waitFor(() => !hub.bus.state.streaming);

  assert.equal((await choose('obs')).status, 200);
  await waitFor(() => /パスワードを、パネルの/.test(hub.bus.state.software.error || ''));
  assert.equal((await api('/api/secret', { key: 'obsPassword', value: 'obs-himitsu' })).data.secrets.obsPassword, true);
  await waitFor(() => hub.bus.state.software.connected);
  assert.equal((await api('/api/scene/build', {})).status, 200);
  assert.equal(fakeObs.programScene, '配信ハブ');
  await waitFor(() => hub.bus.state.software.scenes.includes('配信ハブ 離席中') && hub.bus.state.scene === '配信ハブ');
  assert.equal(hub.config.settings.obs.sceneAfk, '配信ハブ 離席中');
  assert.equal((await api('/api/mic/toggle', {})).data.micMuted, true);
  assert.equal(fakeObs.inputs.get('マイク/AUX').muted, true);
  const view = await api('/api/state');
  assert.ok(!JSON.stringify(view.data).includes('obs-himitsu'));

  assert.equal((await choose('streamlabs')).status, 200);
  await waitFor(() => hub.bus.state.software.connected && hub.bus.state.software.id === 'streamlabs');
  assert.equal(fakeObs.sockets.size, 0);
});

test('通話アプリの登録: exe の名前の形を確かめる', async () => {
  const bad = await api('/api/calls/save', { calls: [{ name: 'X', exe: '../../evil' }] });
  assert.equal(bad.status, 400);
  const ok = await api('/api/calls/save', { calls: [{ id: 'discord', name: 'Discord', exe: 'Discord.exe' }, { name: 'LINE', exe: 'LINE.exe' }, { name: 'Zoom', exe: 'Zoom.exe' }] });
  assert.equal(ok.status, 200);
  assert.equal(hub.config.settings.calls.length, 3);
  assert.ok(hub.config.settings.calls[2].id);
});

test('アラートのお試しは、オーバーレイへの知らせになる', async () => {
  const text = await readEvents('topics=alert', 80, () => api('/api/alerts/test', { type: 'follow' }));
  assert.match(text, /event: alert/);
  assert.match(text, /フォローありがとう/);
  assert.equal((await api('/api/alerts/test', { type: 'nope' })).status >= 400, true);
});

test('ふりかえり: 勝ち +1 で記録が増え、直す・消すができる。合言葉がなければ断る', async () => {
  assert.equal((await api('/api/matches', undefined, { auth: false })).status, 403);
  const events = await readEvents('topics=matches', 300, () => api('/api/mr', { action: 'win' }));
  assert.ok(!events.includes('event: matches'), '合言葉のない画面には流さない');
  let r = (await api('/api/matches')).data;
  assert.equal(r.matches.length, 1);
  assert.ok(r.characters.includes('リリー'));
  const { day, matches: [m] } = r;
  assert.equal((await api('/api/matches/edit', { day, id: m.id, patch: { opp: 'ケン', mr: 1500, mrBefore: 1491 } })).status, 200);
  assert.equal((await api('/api/matches/edit', { day: '../settings', id: m.id, patch: {} })).status, 400);
  r = (await api(`/api/matches?day=${day}`)).data;
  assert.match(r.post, /1勝0敗[^]*MR 1491 → 1500\(\+9\)/);
  await api('/api/mr', { action: 'undo-lose' }); // 負けは 0 なので、何も消さない
  assert.equal((await api('/api/matches')).data.matches.length, 1);
  await api('/api/mr', { action: 'undo-win' });
  assert.equal((await api('/api/matches')).data.matches.length, 0);
});

test('負けた場面: 動画も操作も合言葉が要り、フォルダの外は読めない。答えの知らせもパネルだけ', async () => {
  const dir = path.join(hub.config.dataDir, 'scenes', 'r1');
  fs.mkdirSync(dir, { recursive: true });
  const day = '2026-01-02';
  fs.writeFileSync(path.join(dir, 's1.mp4'), 'movie');
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify({ id: 'r1', name: 'a.mkv', startedAt: '2026-01-02T01:00:00Z', day, place: 'hub', matches: { total: 1, lost: 1 }, scenes: [{ id: 's1', from: 0, to: 10 }] }));
  const url = '/api/scenes/media?run=r1&scene=s1&type=video';
  assert.equal((await raw(url)).status, 403);
  const ok = await raw(url, { headers: { 'X-Hub-Token': token } });
  assert.deepEqual([ok.status, ok.headers['content-type'], ok.text], [200, 'video/mp4', 'movie']);
  assert.equal((await raw(url.replace('video', 'image'), { headers: { 'X-Hub-Token': token } })).status, 404);
  assert.equal((await api('/api/scenes/media?run=..&scene=s1')).status, 400);
  assert.equal((await api('/api/scenes/media?run=r1&scene=..%2F..%2Fsecrets')).status, 400);
  assert.equal((await api('/api/scenes/ask', { run: 'r1', scene: 's1' }, { auth: false })).status, 403);
  hub.config.setSecret('geminiApiKey', '');
  assert.equal((await api('/api/scenes/ask', { run: 'r1', scene: 's1' })).status, 400, '鍵がなければ送らない');
  assert.equal(asked.length, 0);
  hub.config.setSecret('geminiApiKey', 'dummy');
  assert.equal((await api('/api/scenes/ask', { run: 'r1', scene: 's1' })).status, 400, '音を外せなければ送らない');
  assert.equal(asked.length, 0);
  hub.scenes.tools.silentVideo = async () => Buffer.from('movie'); // ここの動画は中身がにせ物なので、音は外せない
  assert.equal((await api('/api/scenes/ask', { run: 'r1', scene: 's1' })).status, 200);
  assert.equal(asked.length, 1);
  assert.equal((await api('/api/scenes/find', { file: 'C:\\Windows\\win.ini' })).status, 400, '一覧にない録画は読まない');
  assert.ok((await api('/api/matches')).data.days.includes(day), '場面だけがある日も選べる');
  assert.equal((await api(`/api/scenes?day=${day}`)).data.runs[0].scenes[0].yen > 0, true);
  const events = await readEvents('topics=scenes', 300, () => api('/api/scenes/delete', { run: 'r1' }));
  assert.ok(!events.includes('event: scenes'));
  assert.ok(!fs.existsSync(dir));
});

test('はじめの案内: この PC からだけ見られる。知らない使い方と、ないフォルダは断る', async () => {
  assert.equal((await api('/api/guide', undefined, { auth: false })).status, 403);
  const r = await api('/api/guide');
  assert.deepEqual([r.status, Object.keys(r.data).sort()], [200, ['ffmpeg', 'folders', 'software']]);
  const set = (patch) => api('/api/settings', { patch });
  assert.equal((await set({ guide: { use: 'x' } })).status, 400);
  assert.equal((await set({ studio: { recordView: 'x' } })).status, 400);
  hub.bus.setState({ streaming: true });
  assert.equal((await set({ guide: { use: 'record' } })).status, 400, '配信中に変えると、止めるボタンが見えなくなる');
  assert.equal((await set({ guide: { use: 'stream', sf6: true } })).status, 200, '同じ使い方のままなら、ほかは変えられる');
  hub.bus.setState({ streaming: false });
  assert.equal((await set({ analysis: { recordDir: 'videos' } })).status, 400);
  assert.equal((await set({ analysis: { recordDir: path.join(hub.config.dataDir, 'ない') } })).status, 400);
  assert.equal((await set({ analysis: { recordDir: hub.config.dataDir } })).status, 200);
  assert.equal((await set({ analysis: { recordDir: '' } })).status, 200);
});

test('録画だけの人: かんたん配信の並びは、ゲームだけになる。使い方を変えたら、出ているページに知らせる', async () => {
  const set = (patch) => api('/api/settings', { patch });
  const layout = async () => (await api('/api/overlay-layout')).data.horizontal;
  const was = structuredClone(hub.config.settings);
  await set({ broadcast: { software: 'studio' }, guide: { use: 'stream' } });
  assert.ok((await layout()).parts.chat);
  const events = await readEvents('topics=layout', 300, () => set({ guide: { use: 'record' } }));
  assert.ok(events.includes('event: layout'));
  assert.deepEqual([(await layout()).game, (await layout()).parts], [[0, 0, 1920, 1080], {}]);
  await set({ studio: { recordView: 'parts' } });
  assert.ok((await layout()).parts.chat);
  await set({ broadcast: { software: was.broadcast.software }, guide: { use: was.guide.use }, studio: { recordView: 'game' } });
});

test('分析の AI の選び: 会社の一覧、知らない会社は断る、鍵は画面に出さない', async () => {
  const first = (await api('/api/state')).data;
  assert.deepEqual(Object.keys(first.ais), ['gemini', 'claude', 'openai']);
  assert.ok(first.ais.claude.models.includes('claude-opus-5-6') && first.ais.openai.models.every((m) => m.startsWith('gpt-')));
  assert.equal(first.settings.analysis.ai, 'gemini', '初めと、前からの設定は Gemini');
  assert.equal((await api('/api/settings', { patch: { analysis: { ai: 'constructor' } } })).status, 400);
  assert.equal((await api('/api/secret', { key: 'claudeApiKey', value: 'キー' })).status, 400);
  const r = await api('/api/secret', { key: 'openaiApiKey', value: 'sk-test-only' });
  assert.equal(r.data.secrets.openaiApiKey, true);
  assert.ok(!JSON.stringify((await api('/api/state')).data).includes('sk-test-only'));
  await api('/api/secret', { key: 'openaiApiKey', value: '' });
});

test('配信後の自動の分析: 有料枠のキーのときは、設定した上限をつけて始める', (t) => {
  const start = t.mock.method(hub.analyzer, 'start', () => ({}));
  const session = { id: 's', recordings: ['a.mkv'] };
  const set = (analysis) => hub.config.update({ analysis });
  hub.config.setSecret('geminiApiKey', 'dummy');
  hub.control.onStreamEnded(session);
  assert.equal(start.mock.callCount(), 0, '初めはオフ');
  set({ autoAfterStream: true });
  hub.control.onStreamEnded(session);
  set({ autoMaxYen: 50 });
  hub.control.onStreamEnded(session);
  set({ keyPlan: 'free' });
  hub.control.onStreamEnded(session);
  assert.deepEqual(start.mock.calls.map((c) => c.arguments[0].limitYen), [300, 50, null]);
  set({ autoAfterStream: false, keyPlan: 'paid' });
});

test('まとめて起動: 読み上げの声を変えると、起動するものの一覧も変わる', () => {
  const labels = () => hub.launcher.status.steps.map((s) => s.id).includes('voicevox');
  const was = hub.config.settings.tts.engine;
  hub.config.update({ tts: { engine: 'voicevox' }, launch: { voicevox: true } });
  assert.equal(labels(), true);
  hub.config.update({ tts: { engine: 'windows' } });
  assert.equal(labels(), false);
  hub.config.update({ tts: { engine: 'voicevox' } });
  assert.equal(labels(), true);
  hub.config.update({ tts: { engine: was } });
});

test('録画をさがす場所: 前から使っている人は、前の名前のフォルダも見る', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-home-'));
  const old = path.join(home, 'Videos', '配信ハブ');
  fs.mkdirSync(old, { recursive: true });
  fs.writeFileSync(path.join(old, '前の録画.mp4'), 'x');
  const was = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
  const names = async () => (await hub.analyzer.listRecordings()).map((r) => r.name);
  try {
    Object.assign(process.env, { USERPROFILE: home, HOME: home });
    assert.equal(hub.config.settings.broadcast.sceneBase, '配信ハブ');
    assert.ok((await names()).includes('前の録画.mp4'));
    hub.config.settings.broadcast.sceneBase = '配信者現る';
    assert.ok(!(await names()).includes('前の録画.mp4'), '新しく使う人は、見ない');
  } finally {
    hub.config.settings.broadcast.sceneBase = '配信ハブ';
    for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('動画: 操作には合言葉が要り、一覧にないファイルは投稿も片づけもできない', async () => {
  for (const p of ['upload', 'stop', 'resume', 'cancel', 'keep', 'inspect', 'remove', 'edit', 'edit/cancel', 'open', 'watch']) assert.equal((await api(`/api/videos/${p}`, {}, { auth: false })).status, 403);
  assert.equal((await api('/api/videos', undefined, { auth: false })).status, 403);
  assert.equal((await api('/api/videos/cut?file=a', undefined, { auth: false })).status, 403);
  const v = await api('/api/videos');
  assert.equal(v.status, 200);
  assert.deepEqual([v.data.edits, v.data.edit], [[], { job: null, last: null }]);
  assert.deepEqual([v.data.recordings, v.data.scenes, v.data.job], [[], [], null], 'このテストの配信ハブと関係のない動画は出さない');
  const file = path.join(hub.config.dataDir, 'settings.json');
  for (const [p, body] of [['remove', { items: [{ kind: 'recording', id: file }], forever: [file] }], ['inspect', { items: [{ kind: 'x', id: file }] }], ['upload', { file, title: 'a', description: '', privacy: 'public' }], ['remove', { items: [] }], ['remove', { items: [{ kind: 'edit', id: file }], forever: [file] }], ['edit', { file, noVoice: true }], ['edit/cancel', {}], ['open', { file }], ['watch', { kind: 'recording', id: file }], ['stop', {}]]) {
    const r = await api(`/api/videos/${p}`, body);
    assert.equal(r.status, 400, p);
  }
  assert.ok(fs.existsSync(file));
  assert.equal((await readEvents('topics=videos', 50, async () => hub.bus.publish('videos', { job: null }))).includes('event: videos'), false, '合言葉がなければ知らせも流さない');
});

test('動画の中身を見る: 札がなければ見られない。頼まれた所だけを送る', async () => {
  const file = path.join(hub.config.dataDir, 'movie.mp4');
  fs.writeFileSync(file, '0123456789');
  const { tickets } = hub.videos;
  tickets.set('good', { file, until: Date.now() + 60000 });
  const get = (t, range) => raw(`/api/videos/play?t=${t}`, range ? { headers: { Range: range } } : {});
  assert.equal((await get('bad')).status, 403);
  assert.equal((await raw('/api/videos/play')).status, 403);
  const whole = await get('good');
  assert.deepEqual([whole.status, whole.headers['content-type'], whole.headers['accept-ranges'], whole.text], [200, 'video/mp4', 'bytes', '0123456789']);
  for (const [range, text, where] of [['bytes=2-4', '234', '2-4'], ['bytes=7-', '789', '7-9'], ['bytes=-3', '789', '7-9'], ['bytes=8-99', '89', '8-9']]) {
    const r = await get('good', range);
    assert.deepEqual([r.status, r.text, r.headers['content-range']], [206, text, `bytes ${where}/10`], range);
  }
  const out = await get('good', 'bytes=10-');
  assert.deepEqual([out.status, out.headers['content-range']], [416, 'bytes */10']);
  fs.rmSync(file);
  assert.equal((await get('good')).status, 400, '消したあと');
  tickets.clear();
});

test('レイアウトを直す: 合言葉が要り、保存するとオーバーレイへ知らせる。おかしな並びは断る', async () => {
  assert.equal((await api('/api/layouts', undefined, { auth: false })).status, 403);
  const list = await api('/api/layouts');
  assert.ok(list.data.genres.length >= 22 && list.data.types.length === 3 && list.data.games.length > 20);
  const one = (await api('/api/layouts/one?kind=genre&id=rpg')).data;
  const { horizontal, vertical } = one.now;
  assert.equal((await api('/api/layouts/save', { kind: 'genre', id: 'rpg', horizontal, vertical }, { auth: false })).status, 403);
  horizontal.avatar = [10, 20, 300, 300];
  let saved;
  const events = await readEvents('topics=layout', 300, async () => (saved = await api('/api/layouts/save', { kind: 'genre', id: 'rpg', horizontal, vertical })));
  assert.deepEqual([saved.status, saved.data.edited, events.includes('event: layout')], [200, true, true]);
  const shown = async () => (await api('/api/overlay-layout?genre=rpg', undefined, { auth: false })).data.horizontal.avatar;
  assert.deepEqual(await shown(), [10, 20, 300, 300]);
  horizontal.avatar = [10, 20, 99999, 300];
  const bad = await api('/api/layouts/save', { kind: 'genre', id: 'rpg', horizontal, vertical });
  assert.deepEqual([bad.status, /はみ出して/.test(bad.data.error)], [400, true]);
  await api('/api/layouts/reset', { kind: 'genre', id: 'rpg' });
  assert.deepEqual(await shown(), [1600, 760, 320, 320]);
});

test('スマホから録画を始める・止める: 合言葉が要る。始めるか止めるかは、はっきり送る', async () => {
  assert.equal((await api('/api/broadcast/record', { on: true }, { auth: false })).status, 403);
  assert.equal((await api('/api/broadcast/record', {})).status, 400);
  assert.deepEqual((await api('/api/broadcast/record', { on: true })).data, { recording: true });
  assert.deepEqual((await api('/api/broadcast/record', { on: false })).data, { recording: false });
});

test('X への自動の投稿は、初めは使えない(公開する版)。文字の数え方だけは、どちらでも使える', async () => {
  const set = (on) => api('/api/settings', { patch: { x: { api: on } } });
  for (const p of ['login', 'find-archive', 'post']) {
    const r = await api(`/api/x/${p}`, { text: 'テスト', mode: 'plain' });
    assert.equal(r.status, 400, p);
    assert.match(JSON.stringify(r.data ?? r.body ?? r), /X を開く/);
  }
  assert.equal((await api('/api/x/check', { text: 'テスト' })).status, 200);
  assert.equal((await set(true)).status, 200);
  assert.doesNotMatch(JSON.stringify(await api('/api/x/login', {})), /X を開く/, 'オンにすれば、受けつける(ここでは Client ID がないので断られる)');
  await set(false);
});
