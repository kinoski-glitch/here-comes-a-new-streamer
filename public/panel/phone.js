// スマホの手元の画面。マイク・離席・チャット・視聴者数を1画面に出す
import { store, on, emit, api, act, $, $$, connectEvents, formatDuration, recordOnly, wording, confirmBox } from './core.js';
import { chatItem, alertItem, setToggle, micView, afkText, spoilerView } from './live.js';
import { lagSaved } from './lag.js';
import { initChatSend, renderChatSend, renderViewers, usesYoutube } from './chatsend.js';

const MAX_CHAT = 100;
let up = false; // このツールとつながっているか。切れているあいだは、古い表示を信じて押さないようにする

function render() {
  const s = store.state;
  if (!s) return;
  const linked = Boolean(s.software?.connected);
  const live = $('#live');
  const only = recordOnly() && !s.streaming; // 録画だけの人には、チャットや視聴者数を出さない
  for (const n of $$('[data-live]')) n.hidden = only;
  live.className = `state-text ${s.streaming || (only && s.recording) ? 'ok' : 'off'}`;
  live.textContent = s.streaming ? `配信中 ${s.liveSince ? formatDuration(Date.now() - Date.parse(s.liveSince)) : ''}` : !linked && s.software?.id !== 'studio' ? wording(`${s.software?.name || '配信ソフト'} 未接続`) : only ? (s.recording ? '録画中' : '録画していません') : '配信していません';
  renderViewers($('#viewers'), s);
  const yt = usesYoutube(s);
  $('#chatTitle').textContent = yt ? 'チャット' : 'Twitch のチャット';
  list.classList.toggle('mixed', yt); // どのサイトのものかを、1行ごとに出す
  $('#noRecording').hidden = !s.noRecording;
  // かんたん配信は、配信の画面がまだでも、始めるときに自分で開く
  const can = linked || s.software?.id === 'studio';
  $('#onair').hidden = store.settings?.guide?.use === 'watch' && !s.streaming && !s.recording;
  $('#btnStream').hidden = only;
  outButton('#btnStream', s.streaming, '▶ 配信を始める', '■ 配信を止める', can);
  outButton('#btnRecord', s.recording, '● 録画を始める', '■ 録画を止める', can);

  const mic = micView(s);
  setToggle($('#btnMic'), mic);
  setToggle($('#btnAfk'), { pressed: s.afk, value: afkText(s) });
  lock($('#btnMic'), !up || !mic.usable);
  lock($('#btnAfk'), !up || !linked);
  const spoiler = spoilerView(s);
  setToggle($('#btnSpoiler'), spoiler);
  $('#btnSpoiler').hidden = !spoiler.usable; // 使えるシーンのときだけ出す
  lock($('#btnSpoiler'), !up);

  const tts = Boolean(s.tts?.enabled);
  $('#btnTts').textContent = `読み上げ ${tts ? 'ON' : 'OFF'}`;
  $('#btnTts').setAttribute('aria-pressed', String(tts));
  lock($('#btnTts'), !up);
  lock($('#btnLag'), !up);
  lock($('#btnTtsSkip'), !up || !tts);
  renderChatSend(s);
  lock($('#btnChatSend'), !up);
}

function outButton(id, on, start, stop, can) {
  const b = $(id);
  if (!b.classList.contains('busy')) {
    b.textContent = on ? stop : start;
    b.classList.toggle('stop', Boolean(on));
  }
  lock(b, !up || !can);
}

// 配信・録画を始める・止める。録画を始めるときのほかは、押しまちがいのないように確かめる
const ASK = {
  streamOn: () => [`配信を始めますか?\n${store.state.software.id === 'studio' ? 'すぐに、見ている人に映ります。' : `${store.state.software.name} に残っている、前の題名と送り先で始まります。`}`, '配信を始める'],
  streamOff: () => ['配信を止めますか?', '配信を止める', '配信を続ける'],
  recordOff: () => ['録画を止めますか?', '録画を止める', '録画を続ける'],
};
function initOutput(id, kind, key) {
  $(id).addEventListener('click', async (e) => {
    const button = e.currentTarget;
    const on = !store.state[key];
    const ask = ASK[`${kind}${on ? 'On' : 'Off'}`]?.();
    if (ask && !(await confirmBox(...ask))) return;
    if (Boolean(store.state[key]) === on) return; // 聞いているあいだに、PC のほうで変わった
    button.textContent = on ? '… 始めています' : '… 止めています';
    await act(button, () => api(`/api/broadcast/${kind}`, { on }), { ok: `${kind === 'stream' ? '配信' : '録画'}を${on ? '始め' : '止め'}ました` });
    render();
  });
}

// 押している途中(busy)のボタンは、返事が来るまでそのまま
function lock(button, off) {
  if (!button.classList.contains('busy')) button.disabled = off;
}

function press(id, path, body = {}) {
  $(id).addEventListener('click', async (e) => {
    await act(e.currentTarget, () => api(path, typeof body === 'function' ? body() : body));
    render();
  });
}

// ---- チャット ----
const list = $('#chatList');
let follow = true; // いちばん下を見ているあいだは、新しいチャットについていく

function add(item) {
  list.append(item);
  while (list.children.length > MAX_CHAT) list.firstElementChild.remove();
  $('#chatEmpty').hidden = true;
  if (follow) toBottom();
  else $('#btnNewer').hidden = false;
}

function toBottom() {
  list.scrollTop = list.scrollHeight;
  follow = true;
  $('#btnNewer').hidden = true;
}

function addChat(msg) {
  if (msg.id && list.querySelector(`[data-id="${CSS.escape(msg.id)}"]`)) return;
  add(chatItem(msg));
}

function showLink() {
  const name = store.settings?.x?.username;
  $('#xLink').href = /^\w{1,15}$/.test(name || '') ? `https://x.com/${name}` : 'https://x.com/';
}

async function load() {
  const r = await api('/api/state');
  store.settings = r.settings;
  store.state = r.state;
  up = true;
  $('#down').hidden = true;
  showLink();
  render();
  return r;
}

// 文字を打つキーボードが出ているあいだは、残った高さにおさめ、チャットと入力欄だけを見せる
function fitKeyboard() {
  const view = window.visualViewport;
  if (!view) return;
  const page = $('.phone');
  const fit = () => {
    const typing = document.activeElement === $('#chatText') && view.scale < 1.05 && view.height < 520;
    page.classList.toggle('typing', typing);
    page.style.height = typing ? `${view.height}px` : '';
    if (typing) window.scrollTo(0, 0);
    if (follow) toBottom();
  };
  view.addEventListener('resize', fit);
  window.addEventListener('resize', fit);
}

async function start() {
  initOutput('#btnStream', 'stream', 'streaming');
  initOutput('#btnRecord', 'record', 'recording');
  press('#btnMic', '/api/mic/toggle');
  press('#btnAfk', '/api/afk/toggle', () => ({ minutes: store.settings?.afk?.minutes || 0 }));
  press('#btnSpoiler', '/api/spoiler/toggle');
  press('#btnTts', '/api/tts/toggle');
  press('#btnTtsSkip', '/api/tts/skip');
  $('#btnLag').addEventListener('click', async (e) => {
    await act(e.currentTarget, () => api('/api/lag', {}), { ok: lagSaved });
    render();
  });
  $('#btnNewer').addEventListener('click', toBottom);
  initChatSend();
  fitKeyboard();
  list.addEventListener('scroll', () => {
    follow = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
    if (follow) $('#btnNewer').hidden = true;
  });
  new ResizeObserver(() => follow && toBottom()).observe(list); // 画面の向きや、下に並ぶものが変わったとき
  $('.sleep').addEventListener('toggle', () => follow && toBottom());

  on('ev:state', (s) => {
    store.state = s;
    render();
  });
  on('ev:settings', (v) => {
    store.settings = v.settings;
    showLink();
  });
  on('ev:chat-history', (items) => {
    list.textContent = '';
    $('#chatEmpty').hidden = false;
    for (const m of items) addChat(m);
    toBottom();
  });
  on('ev:chat', addChat);
  on('ev:alert', (a) => add(alertItem(a)));
  on('connection', (ok) => {
    if (ok) return load().catch(() => emit('connection', false));
    up = false;
    $('#down').hidden = false;
    render();
  });
  connectEvents(['state', 'chat', 'alert', 'settings']);
  // スマホの画面を消して戻ったとき、待たずに今の状態にする
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) load().catch(() => emit('connection', false));
  });
  setInterval(render, 1000);
}

start();
