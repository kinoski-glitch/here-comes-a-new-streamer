// 各サイトとのやりとり(ログイン・タイトル・チャット・投稿)を、偽物のサーバーで確かめる
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Config } from '../src/config.js';
import { Bus } from '../src/bus.js';
import { X } from '../src/platforms/x.js';
import { Twitch } from '../src/platforms/twitch.js';
import { Discord } from '../src/platforms/discord.js';
import { fakeFetch, FakeSocket } from './helpers/fake-http.js';
import { waitFor } from './helpers/wait.js';

let dir;
let config;
let bus;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-plat-'));
  config = new Config(dir).load();
  bus = new Bus();
});
afterEach(() => {
  bus.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

// ---------------- X ----------------

function xSite() {
  const f = fakeFetch();
  const st = { refreshes: 0, posts: [] };
  f.route('POST', 'https://api.x.com/2/oauth2/token', (req) => {
    if (req.params.grant_type === 'authorization_code') {
      st.verifier = req.params.code_verifier;
      st.redirect = req.params.redirect_uri;
      return { json: { access_token: 'AT1', refresh_token: 'RT1', expires_in: 7200 } };
    }
    st.refreshes++;
    if (req.params.refresh_token !== `RT${st.refreshes}`) return { status: 400, json: { error: 'invalid_request' } };
    return { json: { access_token: `AT${st.refreshes + 1}`, refresh_token: `RT${st.refreshes + 1}`, expires_in: 7200 } };
  });
  f.route('GET', 'https://api.x.com/2/users/me', () => ({ json: { data: { id: '42', username: 'kino_test' } } }));
  f.route('POST', 'https://api.x.com/2/media/upload', (req) => {
    st.media = { file: req.form.get('media'), category: req.form.get('media_category'), auth: req.headers.authorization };
    return { json: { data: { id: '9001' } } };
  });
  f.route('POST', 'https://api.x.com/2/tweets', (req) => {
    st.posts.push({ body: req.json, auth: req.headers.authorization });
    return { status: 201, json: { data: { id: `77${st.posts.length}`, text: req.json.text } } };
  });
  return { f, st };
}

async function loggedInX() {
  const { f, st } = xSite();
  config.update({ x: { clientId: 'cid' } });
  const x = new X({ config, bus, fetchImpl: f.fetchImpl, port: 8910 });
  const { authUrl } = x.beginLogin();
  const u = new URL(authUrl);
  assert.equal(u.searchParams.get('redirect_uri'), 'http://127.0.0.1:8910/auth/x/callback');
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  assert.match(u.searchParams.get('scope'), /tweet\.write/);
  assert.match(u.searchParams.get('scope'), /media/);
  await x.finishLogin({ state: u.searchParams.get('state'), code: 'CODE' });
  // PKCE: 送った verifier をハッシュすると、最初に見せた challenge になる
  assert.equal(createHash('sha256').update(st.verifier).digest('base64url'), u.searchParams.get('code_challenge'));
  return { x, f, st };
}

test('X: ログインで名前と期限が保存され、トークンは鍵の保存場所にだけ置かれる', async () => {
  const { x, f } = await loggedInX();
  assert.equal(config.settings.x.username, 'kino_test');
  assert.ok(config.settings.x.tokenExpiresAt > Date.now() + 60 * 60 * 1000, '期限が保存される(保存されないと毎回トークンを作り直してしまう)');
  assert.equal(config.getSecret('xAccessToken'), 'AT1');
  assert.ok(!fs.readFileSync(path.join(dir, 'settings.json'), 'utf8').includes('AT1'), 'settings.json にトークンを書かない');
  assert.equal(bus.state.platforms.x.status, 'ok');
  // 同じ手続きは二度使えない
  await assert.rejects(x.finishLogin({ state: 'nope', code: 'C' }), /古いか、正しくありません/);
  assert.equal(f.callsTo('POST', '/oauth2/token').length, 1);
});

test('X: 引用の形で画像つき投稿(アーカイブの URL を本文の最後に付ける)', async () => {
  const { x, st, f } = await loggedInX();
  const target = { id: '1234567890', url: 'https://x.com/kino_test/status/1234567890' };
  const r = await x.post({ text: '今日の結果: 7勝4敗', imagePng: PNG, mode: 'quote', target });
  assert.equal(st.posts.length, 1);
  const body = st.posts[0].body;
  assert.equal(body.text, `今日の結果: 7勝4敗\n${target.url}`);
  assert.deepEqual(body.media, { media_ids: ['9001'] });
  assert.equal(body.quote_tweet_id, undefined, 'quote_tweet_id は一部の契約でしか使えないので使わない');
  assert.equal(body.reply, undefined);
  assert.equal(st.media.category, 'tweet_image');
  assert.equal(st.media.file.type, 'image/png');
  assert.equal(st.media.auth, 'Bearer AT1');
  assert.equal(r.url, 'https://x.com/kino_test/status/771');
  assert.equal(r.hasUrl, true);
  // 期限内なので、トークンを作り直していない
  assert.equal(f.callsTo('POST', '/oauth2/token').length, 1);
});

test('X: 返信の形とふつうの投稿、長すぎるとき、引用先がないとき', async () => {
  const { x, st } = await loggedInX();
  const target = { id: '1234567890', url: 'https://x.com/kino_test/status/1234567890' };
  await x.post({ text: '返信です', mode: 'reply', target });
  assert.deepEqual(st.posts[0].body, { text: '返信です', reply: { in_reply_to_tweet_id: '1234567890' } });
  await x.post({ text: 'ふつう', mode: 'plain', target });
  assert.deepEqual(st.posts[1].body, { text: 'ふつう' });
  await assert.rejects(x.post({ text: 'あ'.repeat(141) }), /文字数が多すぎます\(282\/280/);
  await assert.rejects(x.post({ text: 'a', mode: 'quote', target: null }), /引用・返信するアーカイブ/);
  await assert.rejects(x.post({ text: '   ' }), /空です/);
  assert.equal(st.posts.length, 2, '失敗したものは送らない');
});

test('X: 期限が切れたらトークンを作り直し、新しい更新用トークンを保存する。だめならログインし直しを促す', async () => {
  const { x, st } = await loggedInX();
  config.update({ x: { tokenExpiresAt: Date.now() - 1000 } });
  await x.post({ text: 'a' });
  assert.equal(st.refreshes, 1);
  assert.equal(st.posts[0].auth, 'Bearer AT2');
  assert.equal(config.getSecret('xRefreshToken'), 'RT2', 'X の更新用トークンは使うたびに変わる');
  // 更新用トークンが無効になった
  config.setSecret('xRefreshToken', 'broken');
  config.update({ x: { tokenExpiresAt: 0 } });
  await assert.rejects(x.post({ text: 'b' }), /ログインの期限が切れました/);
  assert.equal(bus.state.platforms.x.status, 'error');
});

test('X: ライブのアーカイブを、自分の最近の投稿から探す(古い項目名への切りかえも)', async () => {
  const { x, f } = await loggedInX();
  const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  let asked = [];
  f.route('GET', /\/users\/42\/tweets/, (req) => {
    asked.push(req.url.search);
    if (req.url.searchParams.has('post.fields')) return { status: 400, json: { title: 'Invalid Request' } };
    return {
      json: {
        data: [
          { id: '300', text: 'ただの投稿', created_at: new Date().toISOString(), entities: {} },
          { id: '200', text: 'ライブ中', created_at: new Date(Date.now() - 30 * 60 * 1000).toISOString(), entities: { urls: [{ expanded_url: 'https://x.com/i/broadcasts/1ABCdef' }] } },
          { id: '100', text: '昔のライブ', created_at: new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString(), entities: { urls: [{ expanded_url: 'https://x.com/i/broadcasts/1old' }] } },
        ],
      },
    };
  });
  const found = await x.findLiveArchivePost({ since });
  assert.deepEqual({ id: found.id, url: found.url }, { id: '200', url: 'https://x.com/kino_test/status/200' });
  assert.equal(asked.length, 2);
  assert.match(asked[1], /tweet\.fields/);
  assert.equal(config.settings.x.userId, '42', 'ユーザー ID を覚えて、次は聞かない');
  // 配信より前のライブしかないときは見つからない
  asked = [];
  const none = await x.findLiveArchivePost({ since: new Date(Date.now() + 60 * 60 * 1000).toISOString() });
  assert.equal(none, null);
  assert.equal(f.callsTo('GET', '/users/me').length, 1);
});

// ---------------- Twitch ----------------

function twitchSite() {
  const f = fakeFetch();
  const st = { polls: 0, subs: [], patches: [], refreshes: 0, failUsersOnce: false };
  f.route('POST', 'https://id.twitch.tv/oauth2/device', () => ({ json: { device_code: 'DC', user_code: 'ABCD-1234', verification_uri: 'https://www.twitch.tv/activate', expires_in: 60, interval: 1 } }));
  f.route('POST', 'https://id.twitch.tv/oauth2/token', (req) => {
    if (req.params.grant_type === 'refresh_token') {
      st.refreshes++;
      return { json: { access_token: `TA${st.refreshes + 1}`, refresh_token: 'TR', expires_in: 14000 } };
    }
    st.polls++;
    if (st.polls === 1) return { status: 400, json: { status: 400, message: 'authorization_pending' } };
    return { json: { access_token: 'TA1', refresh_token: 'TR', expires_in: 14000 } };
  });
  f.route('GET', 'https://api.twitch.tv/helix/users', (req) => {
    if (st.failUsersOnce) {
      st.failUsersOnce = false;
      return { status: 401, json: { message: 'Invalid OAuth token' } };
    }
    st.lastAuth = req.headers.authorization;
    st.clientIdHeader = req.headers['client-id'];
    return { json: { data: [{ id: '555', login: 'kino', display_name: 'キノ' }] } };
  });
  f.route('POST', 'https://api.twitch.tv/helix/eventsub/subscriptions', (req) => {
    st.subs.push(req.json);
    if (req.json.type === 'channel.subscribe') return { status: 403, json: { message: 'subscriber-only' } };
    return { status: 202, json: { data: [{ id: 'x' }] } };
  });
  f.route('GET', 'https://api.twitch.tv/helix/games', () => ({ json: { data: [] } }));
  f.route('GET', 'https://api.twitch.tv/helix/search/categories', () => ({ json: { data: [{ id: '55453844', name: 'Street Fighter 6' }] } }));
  f.route('PATCH', 'https://api.twitch.tv/helix/channels', (req) => {
    st.patches.push({ query: req.url.search, body: req.json });
    return { status: 204, text: '' };
  });
  return { f, st };
}

function welcome(id = 'S1') {
  return { metadata: { message_type: 'session_welcome' }, payload: { session: { id, keepalive_timeout_seconds: 10 } } };
}
function note(id, type, event) {
  return { metadata: { message_type: 'notification', message_id: id }, payload: { subscription: { type }, event } };
}

test('Twitch: Client ID を入れなくても、このツールの番号でログインを始める。自分のものがあれば、そちらを使う', async () => {
  const { f } = twitchSite();
  const tw = new Twitch({ config, bus, fetchImpl: f.fetchImpl, WebSocketImpl: FakeSocket });
  for (const [own, want] of [['', /^[a-z0-9]{30}$/], ['tcid', /^tcid$/]]) {
    config.update({ twitch: { clientId: own } });
    await tw.startDeviceLogin();
    tw.login = null; // 続きは聞かない
    assert.match(f.callsTo('POST', '/oauth2/device').at(-1).params.client_id, want);
  }
});

test('Twitch: デバイスコードでログインし、チャットとアラートを受け取る(つなぎ直しも)', async (t) => {
  FakeSocket.all = [];
  const { f, st } = twitchSite();
  config.update({ twitch: { clientId: 'tcid' } });
  const tw = new Twitch({ config, bus, fetchImpl: f.fetchImpl, WebSocketImpl: FakeSocket });
  t.after(() => tw.disconnect());
  const info = await tw.startDeviceLogin();
  assert.equal(info.userCode, 'ABCD-1234');
  assert.equal(bus.state.platforms.twitch.status, 'waiting');
  await waitFor(() => tw.isLoggedIn() && FakeSocket.all.length === 1, { timeoutMs: 6000 });
  assert.equal(st.polls, 2, '「まだ」の返事のあと、もう一度聞く');
  assert.equal(config.settings.twitch.displayName, 'キノ');
  assert.equal(st.clientIdHeader, 'tcid');
  assert.equal(st.refreshes, 0, '期限が保存されているので、作り直さない');

  const ask = tw.helix.bind(tw);
  tw.helix = async (method, p) => (assert.match(p, /^\/streams\?user_id=\w+$/), { data: [{ viewer_count: 34 }] });
  assert.equal(await tw.viewerCount(), 34);
  tw.helix = async () => ({ data: [] });
  assert.equal(await tw.viewerCount(), null, 'Twitch がまだ配信中とみなしていないとき');
  tw.helix = ask;

  const ws = FakeSocket.all[0];
  assert.equal(ws.url, 'wss://eventsub.wss.twitch.tv/ws');
  ws.deliver(welcome('S1'));
  await waitFor(() => st.subs.length === 8 && bus.state.platforms.twitch.status === 'ok');
  assert.ok(st.subs.every((s) => s.transport.method === 'websocket' && s.transport.session_id === 'S1'));
  assert.deepEqual(st.subs.find((s) => s.type === 'channel.follow').condition, { broadcaster_user_id: '555', moderator_user_id: '555' });
  assert.deepEqual(st.subs.find((s) => s.type === 'channel.raid').condition, { to_broadcaster_user_id: '555' });

  const chats = [];
  const alerts = [];
  bus.on('chat', (c) => chats.push(c.text));
  tw.on('alert', (a) => alerts.push(a));
  const chatEv = (text) => ({ chatter_user_name: 'viewer', chatter_user_login: 'viewer', message_id: 'm', message: { text, fragments: [{ type: 'text', text }] }, badges: [] });
  ws.deliver(note('n1', 'channel.chat.message', chatEv('こんにちは')));
  ws.deliver(note('n1', 'channel.chat.message', chatEv('こんにちは'))); // 同じ知らせが二度
  ws.deliver(note('n2', 'channel.raid', { from_broadcaster_user_name: 'Friend', viewers: 12 }));
  ws.deliver(note('n3', 'channel.subscribe', { user_name: 'giftee', is_gift: true })); // ギフトで入った人は、ギフトのほうで知らせる
  await waitFor(() => alerts.length >= 1);
  assert.deepEqual(chats, ['こんにちは']);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].type, 'raid');
  assert.equal(alerts[0].count, 12);

  // つなぎ直しの指示 → 新しい接続が「ようこそ」を言うまでは、古いほうの知らせも受け取る
  ws.deliver({ metadata: { message_type: 'session_reconnect' }, payload: { session: { reconnect_url: 'wss://eventsub.wss.twitch.tv/ws?reconnect=1' } } });
  await waitFor(() => FakeSocket.all.length === 2);
  const ws2 = FakeSocket.all[1];
  ws.deliver(note('n4', 'channel.chat.message', chatEv('つなぎ直し中')));
  await waitFor(() => chats.length === 2);
  ws2.deliver(welcome('S2'));
  await waitFor(() => ws.closed);
  ws2.deliver(note('n4', 'channel.chat.message', chatEv('つなぎ直し中'))); // 重なって届いた分は捨てる
  ws2.deliver(note('n5', 'channel.chat.message', chatEv('新しい接続')));
  await waitFor(() => chats.length === 3);
  assert.deepEqual(chats, ['こんにちは', 'つなぎ直し中', '新しい接続']);
  assert.equal(st.subs.length, 8, 'つなぎ直しでは登録し直さない(登録は引きつがれる)');
  assert.equal(bus.state.platforms.twitch.status, 'ok');

  // 「受け取る」を外すと、つないだままでも出さない。戻すとまた出る
  const detail = () => bus.state.platforms.twitch.detail;
  assert.equal(detail(), 'キノ のチャットとアラートを受け取り中');
  config.update({ twitch: { chat: false } });
  tw.settingsChanged();
  assert.equal(detail(), 'キノ のアラートを受け取り中');
  ws2.deliver(note('n6', 'channel.chat.message', chatEv('出さない')));
  ws2.deliver(note('n7', 'channel.raid', { from_broadcaster_user_name: 'Friend', viewers: 3 }));
  await waitFor(() => alerts.length === 2);
  config.update({ twitch: { chat: true, alerts: false } });
  tw.settingsChanged();
  ws2.deliver(note('n8', 'channel.raid', { from_broadcaster_user_name: 'Friend', viewers: 4 }));
  ws2.deliver(note('n9', 'channel.chat.message', chatEv('また出る')));
  await waitFor(() => chats.length === 4);
  assert.deepEqual([chats.at(-1), alerts.length], ['また出る', 2]);
  config.update({ twitch: { alerts: true } });
});

test('Twitch: チャットを打つ。許可がなければログインのし直しを促し、断られたら理由を出す', async (t) => {
  const { f, st } = twitchSite();
  let scopes = ['user:read:chat'];
  let answer = { is_sent: true, drop_reason: null };
  let expired = true;
  f.route('GET', 'https://id.twitch.tv/oauth2/validate', (req) => {
    if (expired) return (expired = false, { status: 401, json: { status: 401, message: 'invalid access token' } });
    st.validated = req.headers.authorization;
    return { json: { client_id: 'tcid', login: 'kino', scopes, user_id: '555', expires_in: 14000 } };
  });
  const sent = [];
  f.route('POST', 'https://api.twitch.tv/helix/chat/messages', (req) => {
    sent.push(req.json);
    return answer.status ? answer : { json: { data: [{ message_id: 'm1', ...answer }] } };
  });
  const tw = new Twitch({ config, bus, fetchImpl: f.fetchImpl, WebSocketImpl: FakeSocket });
  t.after(() => tw.disconnect());
  await assert.rejects(tw.sendChat('やあ'), /ログインしていません/);
  config.update({ twitch: { clientId: 'tcid', userId: '555', login: 'kino', displayName: 'キノ', tokenExpiresAt: Date.now() + 3600 * 1000 } });
  config.setSecret('twitchAccessToken', 'TA1');
  config.setSecret('twitchRefreshToken', 'TR');

  // 前からのログインには、打つ許可がない
  await tw.watchToken();
  assert.equal(st.refreshes, 1, '使えなくなっていたら作り直す');
  assert.equal(st.validated, 'OAuth TA2');
  assert.equal(bus.state.chatSend, 'scope');
  await assert.rejects(tw.sendChat('やあ'), /もう一度 Twitch にログイン/);
  assert.equal(sent.length, 0);

  scopes = ['user:read:chat', 'user:write:chat'];
  await tw.validate();
  assert.equal(bus.state.chatSend, 'ok');
  const chats = [];
  bus.on('chat', (c) => chats.push(c));
  await tw.sendChat('  こんばんは\nよろしく  ');
  assert.deepEqual(sent, [{ broadcaster_id: '555', sender_id: '555', message: 'こんばんは よろしく' }]);
  assert.equal(chats.length, 0, '一覧には、Twitch から戻ってきたものを出す(二重に出さない)');

  for (const [text, why] of [['   ', /空です/], ['あ'.repeat(501), /500文字まで/], ['/ban viewer', /命令/]]) await assert.rejects(tw.sendChat(text), why);
  assert.equal(sent.length, 1, '送れないものは、Twitch に送らない');
  await tw.sendChat('😀'.repeat(500));

  answer = { is_sent: false, drop_reason: { code: 'msg_duplicate', message: 'dup' } };
  await assert.rejects(tw.sendChat('やあ'), /同じ文を続けて/);
  answer = { is_sent: false, drop_reason: { code: 'new_reason', message: 'なにか' } };
  await assert.rejects(tw.sendChat('やあ'), /なにか/);
  answer = { status: 429, json: { message: 'slow down' } };
  await assert.rejects(tw.sendChat('やあ'), /送りすぎ/);

  let revoked = null;
  f.route('POST', 'https://id.twitch.tv/oauth2/revoke', (req) => {
    revoked = req.params;
    return { json: {} };
  });
  const token = config.getSecret('twitchAccessToken');
  const left = tw.logout();
  assert.equal(bus.state.chatSend, 'off');
  assert.equal(config.getSecret('twitchAccessToken') + config.getSecret('twitchRefreshToken'), '', '返事を待たずに、PC の中の鍵を消す');
  assert.deepEqual(await left, { revoked: true });
  assert.equal(revoked.token, token);
  assert.ok(revoked.client_id);
  // 届かなくても、ログアウトはできる。届かなかったことは伝える
  config.setSecret('twitchAccessToken', 'OLD');
  f.route('POST', 'https://id.twitch.tv/oauth2/revoke', () => ({ status: 400, json: { message: 'Invalid token' } }));
  assert.deepEqual(await tw.logout(), { revoked: false });
  assert.equal(config.getSecret('twitchAccessToken'), '');
});

test('Twitch: タイトルとカテゴリーを書きかえ、401 ならトークンを作り直して一度だけやり直す', async () => {
  const { f, st } = twitchSite();
  config.update({ twitch: { clientId: 'tcid', userId: '555', login: 'kino', displayName: 'キノ', tokenExpiresAt: Date.now() + 3600 * 1000 } });
  config.setSecret('twitchAccessToken', 'TA1');
  config.setSecret('twitchRefreshToken', 'TR');
  const tw = new Twitch({ config, bus, fetchImpl: f.fetchImpl, WebSocketImpl: FakeSocket });
  const r = await tw.updateChannel({ title: 'あ'.repeat(200), category: 'スト6' });
  assert.equal(r.category, 'Street Fighter 6', '名前がぴったり合わなければ検索で探す');
  assert.equal(st.patches[0].query, '?broadcaster_id=555');
  assert.equal(st.patches[0].body.title.length, 140, 'Twitch の上限 140 字にそろえる');
  assert.equal(st.patches[0].body.game_id, '55453844');
  f.route('GET', 'https://api.twitch.tv/helix/search/categories', () => ({ json: { data: [] } }));
  const r2 = await tw.updateChannel({ title: 't', category: '存在しないゲーム' });
  assert.equal(r2.categoryMissing, true);
  assert.equal(st.patches[1].body.game_id, undefined);

  st.failUsersOnce = true;
  await tw.loadUser();
  assert.equal(st.refreshes, 1);
  assert.equal(st.lastAuth, 'Bearer TA2');
  assert.equal(config.getSecret('twitchAccessToken'), 'TA2');
});

// ---------------- Discord ----------------

test('Discord: 画像つきで送り、メンションで人を呼ばない。Webhook 以外の URL には送らない', async () => {
  const f = fakeFetch();
  let got;
  f.route('POST', /^https:\/\/discord\.com\/api\/webhooks\/1\/abc\?wait=true$/, (req) => {
    got = req;
    return { json: { id: '1' } };
  });
  const d = new Discord({ config, fetchImpl: f.fetchImpl });
  await assert.rejects(d.post({ content: 'x' }), /Webhook URL が入っていません/);
  config.setSecret('discordWebhookUrl', 'https://evil.example.com/api/webhooks/1/abc');
  await assert.rejects(d.post({ content: 'x' }), /Webhook URL の形ではありません/);
  assert.equal(f.calls.length, 0);
  config.setSecret('discordWebhookUrl', 'https://discord.com/api/webhooks/1/abc');
  await d.post({ content: '@everyone 結果です', imagePng: PNG });
  const payload = JSON.parse(got.form.get('payload_json'));
  assert.deepEqual(payload.allowed_mentions, { parse: [] });
  assert.equal(payload.attachments[0].filename, 'result.png');
  assert.equal(got.form.get('files[0]').type, 'image/png');
  await d.post({ content: 'z'.repeat(2500) });
  assert.equal(got.json.content.length, 2000);
});
