// YouTube のライブのチャット・視聴者数・アラート。YouTube は偽物のサーバー
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Config } from '../src/config.js';
import { Bus } from '../src/bus.js';
import { YouTube, normalizeYouTubeMessage } from '../src/platforms/youtube.js';
import { YouTubeLive, chatPace } from '../src/stream/youtube-live.js';
import { onAirSites } from '../src/stream/sites.js';
import { Alerts } from '../src/stream/alerts.js';
import { TtsReader } from '../src/tts/reader.js';
import { FakeYouTube } from './helpers/fake-youtube.js';
import { waitFor } from './helpers/wait.js';

const FAST = { find: 10, findSlow: 10, viewers: 15, chatMin: 5, chatMax: 5, retry: 10, retryMax: 20, off: 10, hidden: 30 };
let n = 0;
const said = (text, { at = Date.now(), type = 'textMessageEvent', name = '@ken', ...more } = {}) => ({
  id: `m${++n}`,
  snippet: { type, publishedAt: new Date(at).toISOString(), ...(type === 'textMessageEvent' ? { textMessageDetails: { messageText: text } } : {}), ...more },
  authorDetails: { displayName: name, channelId: `UC${name}`, isChatModerator: name === '@mod' },
});

async function setup(t, { settings = {}, timing = {}, ...more } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yt-live-'));
  const config = new Config(dir);
  const bus = new Bus();
  const server = await new FakeYouTube().start();
  config.setSecret('youtubeRefreshToken', 'R');
  config.update({ broadcast: { software: 'studio' }, studio: { toTwitch: false, toYoutube: true }, youtube: { clientId: 'c', channelId: 'UC1' }, ...settings });
  const youtube = new YouTube({ config, bus, port: 1, urls: server.urls });
  const spoken = [];
  const alerts = new Alerts({ config, bus, tts: { onAlert: (x) => spoken.push(x) } });
  const file = path.join(dir, 'youtube-use.json');
  const make = () => new YouTubeLive({ config, bus, youtube, file, onAlert: (a) => alerts.handle(a), timing: { ...FAST, ...timing }, ...more });
  const live = make();
  const chats = [];
  const shown = [];
  bus.on('chat', (m) => chats.push(m));
  bus.on('alert', (a) => shown.push(a));
  t.after(async () => {
    live.close();
    bus.close();
    await server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const asked = (p) => server.log.filter((x) => x.path === `/v3/${p}` && x.query.broadcastStatus !== 'upcoming').length;
  return { config, bus, server, live, chats, shown, spoken, asked, file, make };
}
const texts = (list) => list.map((m) => m.text);
const rest = (ms = 60) => new Promise((r) => setTimeout(r, ms));

test('配信中だけ聞き、見つかったらチャットと視聴者数を届け、終わったら消す', async (t) => {
  const { bus, server, live, chats, asked } = await setup(t);
  await rest(30);
  assert.equal(server.log.length, 0, '配信していないあいだは、聞かない');
  bus.setState({ streaming: true });
  await waitFor(() => asked('liveBroadcasts') >= 2);
  assert.match(bus.state.youtubeLive.note, /ライブ配信を開始/);
  await waitFor(() => bus.state.youtubeLive.hidden); // まだ公開されていないことを、目立つ所に出す
  assert.equal(live.links().chat, 'https://www.youtube.com/livestreaming');

  server.chat = [said('前からあった', { at: Date.now() - 10 * 60000 }), said('こんにちは', { name: '@mod' })];
  server.live = { id: 'vid-1', chatId: 'chat-1', viewers: 7 };
  await waitFor(() => bus.state.viewers.youtube === 7 && chats.length === 2);
  assert.deepEqual(bus.state.youtubeLive, { on: true, note: '', hidden: false });
  assert.deepEqual(chats.map((m) => [m.platform, m.text, Boolean(m.past), m.user.isMod]), [['youtube', '前からあった', true, false], ['youtube', 'こんにちは', false, true]]);
  assert.equal(live.links().chat, 'https://www.youtube.com/live_chat?is_popout=1&v=vid-1');
  assert.ok(!JSON.stringify(bus.state).includes('vid-1'), '限定公開かもしれない番号は、だれでも読める状態に入れない');

  server.chat.push(said('つぎ'));
  await waitFor(() => chats.length === 3);
  delete server.live.viewers;
  await waitFor(() => bus.state.viewers.youtube === 0); // だれも見ていないと、YouTube は数を返さない
  bus.setState({ streaming: false });
  assert.deepEqual(bus.state.youtubeLive, { on: false, note: '', hidden: false });
  await rest(30);
  const count = server.log.length;
  await rest();
  assert.equal(server.log.length, count, '終わったら、もう聞かない');
  assert.deepEqual(texts(chats), ['前からあった', 'こんにちは', 'つぎ'], '同じものを二度出さない');
});

test('読み直し・チャットの終わり・チャットがオフでも、止まらず、二重に出さない', async (t) => {
  const { bus, server, chats, asked } = await setup(t);
  server.live = { id: 'v', chatId: 'c', viewers: 1 };
  server.chat = [said('いち')];
  bus.setState({ streaming: true });
  await waitFor(() => chats.length === 1);
  server.chatError = 'pageTokenInvalid';
  await waitFor(() => !server.chatError);
  server.chat.push(said('に'));
  await waitFor(() => chats.length === 2);
  server.chatError = 'liveChatEnded';
  const before = asked('liveBroadcasts');
  await waitFor(() => asked('liveBroadcasts') > before && bus.state.youtubeLive.on);
  server.chat.push(said('さん'));
  await waitFor(() => chats.length === 3);
  server.chatError = 'liveChatDisabled';
  await waitFor(() => /チャットがオフ/.test(bus.state.youtubeLive.note));
  server.live.viewers = 9;
  await waitFor(() => bus.state.viewers.youtube === 9);
  assert.deepEqual(texts(chats), ['いち', 'に', 'さん']);
});

test('断られたら理由を出して待ち、直ったら消える。上限に達したら、その日はもう聞かない', async (t) => {
  const { bus, server, chats, asked, live, file, make } = await setup(t);
  server.live = { id: 'v', chatId: 'c', viewers: 1 };
  bus.setState({ streaming: true });
  await waitFor(() => asked('liveChat/messages') > 1);
  server.chatError = 'backendError';
  await waitFor(() => /自動でもう一度/.test(bus.state.youtubeLive.note));
  server.chat.push(said('直った'));
  await waitFor(() => chats.length === 1 && bus.state.youtubeLive.note === '');
  server.chatError = 'quotaExceeded';
  await waitFor(() => /使い切りました/.test(bus.state.youtubeLive.note));
  assert.equal(bus.state.youtubeLive.on, false);
  await rest(30);
  const count = server.log.length;
  await rest();
  assert.equal(server.log.length, count);
  assert.equal(live.used, 9500);
  const again = make();
  again.close();
  assert.equal(again.used, 9500, '開き直しても、使った分を忘れない');
  fs.writeFileSync(file, JSON.stringify({ day: '2020-01-01', used: 9500 }));
  assert.equal(make().used, 0, '日が変わったら、0 から');
});

test('ログインしていない・YouTube に送っていないときは、聞かない。設定でチャットだけ外せる', async (t) => {
  const { bus, server, config, chats, asked } = await setup(t, { settings: { studio: { toTwitch: true, toYoutube: false } } });
  server.live = { id: 'v', chatId: 'c', viewers: 3 };
  server.chat = [said('やあ')];
  bus.setState({ streaming: true });
  await rest();
  assert.equal(server.log.length, 0);
  config.update({ studio: { toYoutube: true }, youtube: { chat: false, alerts: false } });
  await waitFor(() => bus.state.viewers.youtube === 3);
  await rest();
  assert.equal(asked('liveChat/messages'), 0);
  assert.equal(chats.length, 0);
  config.setSecret('youtubeRefreshToken', '');
  await waitFor(() => bus.state.viewers.youtube === null && !bus.state.youtubeLive.on);
});

test('期限の前に鍵が使えなくなっていたら、作り直してもう一度聞く', async (t) => {
  const { bus, server } = await setup(t);
  server.live = { id: 'v', chatId: 'c', viewers: 4 };
  server.goodToken = 'A2'; // はじめの鍵(A1)は断られる
  bus.setState({ streaming: true });
  await waitFor(() => bus.state.viewers.youtube === 4);
  assert.equal(server.refreshed, 2);
});

test('間のあけ方: 長い配信でも上限をこえず、動いているときは早く、少なくなったら遅く', () => {
  const H = 3600000;
  assert.equal(Math.round(chatPace({ used: 0, elapsed: 0 }) / 1000), 13);
  assert.equal(Math.round(chatPace({ used: 0, elapsed: 0, busy: true }) / 1000), 8);
  assert.equal(chatPace({ used: 0, elapsed: 0, busy: true, ask: 9000 }), 9000, 'YouTube の言う時間より早く聞かない');
  assert.equal(chatPace({ used: 9499, elapsed: 0 }), 120000);
  for (const [hours, busy, sec] of [[4, true, 20], [6, true, 40], [6, false, 40], [10, true, 120]]) {
    let used = 0;
    let at = 0;
    let longest = 0;
    while (at < hours * H) {
      const ms = chatPace({ used, elapsed: at, busy });
      longest = Math.max(longest, ms);
      used += 5 + ms / 60000; // 視聴者数の分も
      at += ms;
    }
    assert.ok(used < 9500, `${hours}時間で ${Math.round(used)}`);
    assert.ok(longest <= sec * 1000, `いちばん長い間 ${Math.round(longest / 1000)}秒`);
  }
});

test('スーパーチャット・メンバーは、アラートになる', () => {
  const of = (type, more) => normalizeYouTubeMessage(said('', { type, ...more }));
  const sc = of('superChatEvent', { superChatDetails: { amountDisplayString: '￥500', userComment: 'ナイス' } });
  assert.deepEqual([sc.alert.type, sc.alert.amount, sc.alert.message, sc.alert.user, sc.chat.text], ['superchat', '￥500', 'ナイス', '@ken', 'ナイス']);
  const st = of('superStickerEvent', { superStickerDetails: { amountDisplayString: '￥200' } });
  assert.deepEqual([st.alert.type, st.alert.amount, st.chat], ['superchat', '￥200', null]);
  assert.equal(of('newSponsorEvent', { newSponsorDetails: { memberLevelName: '常連' } }).alert.tier, '常連');
  assert.equal(of('memberMilestoneChatEvent', { memberMilestoneChatDetails: { memberMonth: 6, userComment: '半年' } }).alert.months, 6);
  assert.equal(of('membershipGiftingEvent', { membershipGiftingDetails: { giftMembershipsCount: 5 } }).alert.count, 5);
  for (const type of ['pollEvent', 'tombstone', 'userBannedEvent', 'giftMembershipReceivedEvent']) assert.deepEqual(of(type), { chat: null, alert: null });
});

test('配信に出すサイトは1つ。両方は、自分で選んだときだけ', () => {
  const s = (from, software, studio = {}, login = 'me', channelId = 'UC') => onAirSites({ chat: { from }, broadcast: { software }, studio, twitch: { login }, youtube: { channelId } });
  assert.deepEqual(s('auto', 'studio', { toTwitch: true, toYoutube: true }), ['twitch']);
  assert.deepEqual(s('auto', 'studio', { toTwitch: false, toYoutube: true }), ['youtube']);
  assert.deepEqual(s('auto', 'streamlabs', { toTwitch: false, toYoutube: true }), ['twitch'], 'ほかの配信ソフトでは、かんたん配信の送り先を見ない');
  assert.deepEqual(s('auto', 'obs', {}, ''), ['youtube']);
  assert.deepEqual(s('auto', 'obs', {}, '', ''), ['twitch']);
  assert.deepEqual([s('youtube', 'obs'), s('twitch', 'obs', {}, ''), s('both', 'obs')], [['youtube'], ['twitch'], ['twitch', 'youtube']]);
});

test('配信に乗せないサイトのアラートと読み上げは、パネルとスマホの一覧にだけ出す', async (t) => {
  const { bus, server, config, shown, spoken } = await setup(t, { settings: { studio: { toTwitch: true, toYoutube: true } } });
  const queued = [];
  const reader = new TtsReader({ config, bus, engineFactory: () => ({ version: async () => 'x', synthesize: async () => Buffer.alloc(44) }) });
  reader.enqueue = (text) => queued.push(text);
  config.update({ tts: { enabled: true, readName: false } });
  bus.on('chat', (m) => reader.onChat(m));
  const gift = () => said('', { type: 'superChatEvent', superChatDetails: { amountDisplayString: '￥500', userComment: 'ナイス' } });
  server.live = { id: 'v', chatId: 'c' };
  server.chat = [gift()];
  bus.setState({ streaming: true });
  await waitFor(() => shown.length === 1);
  assert.deepEqual([shown[0].onAir, spoken.length, queued.length], [false, 0, 0]);
  assert.deepEqual(config.overlayView().chat.sites, ['twitch']);

  config.update({ studio: { toTwitch: false } });
  assert.deepEqual(config.overlayView().chat.sites, ['youtube']);
  server.chat.push(gift());
  await waitFor(() => shown.length === 2);
  assert.deepEqual([shown[1].onAir, spoken.length, queued], [true, 1, ['ナイス']]);
  bus.publish('chat', { platform: 'youtube', text: '古い', past: true });
  assert.equal(queued.length, 1);
  assert.equal(new Alerts({ config, bus }).test('follow').onAir, true, 'お試しは、いつでも画面に出す');
});

test('YouTube のログアウト: PC の中の鍵を消して、Google に許可の取り消しを送る', async (t) => {
  const { config, server, live } = await setup(t);
  assert.deepEqual(await live.youtube.logout(), { revoked: true });
  assert.equal(server.revoked, 'R');
  assert.equal(config.getSecret('youtubeRefreshToken'), '');
  server.revoked = null;
  assert.deepEqual(await live.youtube.logout(), { revoked: true });
  assert.equal(server.revoked, null, 'ログインしていないときは、何も送らない');
});

test('枠があるのに始まらないときは、枠ごとに1回だけ YouTube をつなぎ直す', async (t) => {
  let renewed = 0;
  const { bus, server, live } = await setup(t, { renew: () => (renewed += 1) });
  const slot = (id, { auto = true, at, state = 'ready' } = {}) => ({ id, snippet: { scheduledStartTime: at }, status: { lifeCycleStatus: state }, contentDetails: { enableAutoStart: auto } });
  const looked = () => server.log.filter((x) => x.query.broadcastStatus === 'upcoming').length;
  const more = async (k = 4) => { const n = looked(); await waitFor(() => looked() >= n + k); };

  assert.equal(await live.ready(), false);
  server.slots = [slot('later', { at: new Date(Date.now() + 86400000).toISOString() }), slot('made', { state: 'created' })];
  assert.equal(await live.ready(), false, '先の予定と、まだ用意ができていない枠は数えない');
  bus.setState({ streaming: true });
  await more();
  assert.equal(renewed, 0);

  server.slots = [slot('hand', { auto: false })];
  assert.equal(await live.ready(), true);
  await more();
  assert.equal(renewed, 0, '自分で始める枠は、つなぎ直しても始まらない');

  server.slots = [slot('now')];
  await waitFor(() => renewed === 1);
  await more();
  assert.equal(renewed, 1, '同じ枠では、くり返さない');
});

test('YouTube の枠: ログインしていなければ、わからない', async (t) => {
  const { config, live, server } = await setup(t);
  config.setSecret('youtubeRefreshToken', '');
  assert.equal(await live.ready(), null);
  assert.equal(server.log.length, 0);
});
