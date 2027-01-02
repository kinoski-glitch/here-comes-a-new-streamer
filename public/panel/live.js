// 「配信中の操作」の画面と、上の帯(つながりの状態・配信中の時間)
import { store, on, api, act, el, $, formatDuration, platformBadge, debounce, copyText, wording, toast } from './core.js';
import { initChatSend, renderChatSend, renderViewers } from './chatsend.js';
import { isHidden } from './nav.js';
import { initOnair, renderOnair, tellTitles } from './onair.js';
import { KIND_NAME, scoreRows } from '../shared/kinds.js';

const STATUS_WORD = { ok: 'OK', error: 'エラー', waiting: '待ち', off: 'オフ' };
const STATUS_MARK = { ok: '●', error: '▲', waiting: '◇', off: '○' };

const ALERT_NAMES = {
  follow: 'フォロー',
  sub: 'サブスク',
  gift: 'サブギフト',
  cheer: 'ビッツ',
  raid: 'レイド',
  redeem: 'チャンネルポイント',
  superchat: 'スーパーチャット',
  member: 'YouTube のメンバー',
  membergift: 'メンバーギフト',
};
export const ALERT_CHOICES = Object.entries(ALERT_NAMES);

function chipsFrom(state) {
  const p = state.platforms || {};
  const sl = state.software || {};
  const tts = state.tts?.engine === 'ok' ? 'ok' : state.tts?.engine === 'error' ? 'error' : 'off';
  return [
    [wording(sl.name || '配信ソフト'), sl.connected ? 'ok' : sl.error ? 'error' : 'off', sl.connected ? 'つながっています' : sl.error || 'つながっていません', 'software/main'],
    ['Twitch', p.twitch?.status || 'off', p.twitch?.detail, 'links/twitch'],
    ['YouTube', p.youtube?.status || 'off', p.youtube?.detail, 'links/youtube'],
    ...(store.settings?.x.api ? [['X', p.x?.status || 'off', p.x?.detail, 'links/x']] : []),
    [state.tts?.voice || '読み上げの声', tts, state.tts?.enabled ? '読み上げオン' : '読み上げオフ', 'tts/voice'],
    ['分析の AI', p.ai?.status || 'off', p.ai?.detail, 'links/ai'],
  ].filter(([, , , to]) => !isHidden(to)); // 使わない画面のものは出さない
}

function renderChips(state) {
  const ul = $('#chips');
  ul.textContent = '';
  for (const [name, status, detail] of chipsFrom(state)) {
    ul.append(
      el('li', { class: `chip ${status}`, title: detail || '' },
        el('span', { class: 'mark', 'aria-hidden': 'true', text: STATUS_MARK[status] || '○' }),
        `${name} `,
        el('span', { class: 'sr', text: STATUS_WORD[status] || status }),
      ),
    );
  }
}

export function setToggle(btn, { pressed, value, alert = false, icon }) {
  btn.setAttribute('aria-pressed', String(Boolean(pressed)));
  btn.classList.toggle('alert-on', alert);
  $('.val', btn).textContent = value;
  if (icon) $('.ico', btn).classList.toggle('off', icon === 'off');
}

// マイクのボタンに出すもの(パネルとスマホの手元の画面で同じにする)
export function micView(state) {
  const linked = Boolean(state.software?.connected);
  const usable = linked && Boolean(state.software.mic);
  const muted = Boolean(state.micMuted);
  return { usable, pressed: usable && !muted, value: usable ? (muted ? 'OFF' : 'ON') : linked ? '見つかりません' : '未接続', alert: usable && muted, icon: muted ? 'off' : 'on' };
}

export function afkText(state) {
  if (!state.afk) return '在席中';
  if (!state.afkUntil) return '離席中';
  return `あと ${formatDuration(Date.parse(state.afkUntil) - Date.now())}`;
}

// ネタバレ隠しのボタンに出すもの。使えるのは「配信者現る 試し」のシーンだけ。隠しているあいだは、どのシーンでも外せる
export function spoilerView(state) {
  const { on, blurred, ready } = state.spoiler || {};
  const linked = Boolean(state.software?.connected);
  return { usable: linked && Boolean(on || ready), pressed: Boolean(on), value: on ? (blurred ? '隠しています' : '板で隠しています') : ready ? 'OFF' : linked ? '試し用のシーンで使えます' : '未接続' };
}

let liveTimer = null;
function renderLive(state) {
  const live = Boolean(state.streaming);
  $('#liveBadge').hidden = !live;
  const now = $('#streamState');
  now.className = `state-text ${live ? 'ok' : 'off'}`;
  now.textContent = live ? '配信中' : state.software?.connected ? '配信していません' : state.software?.id === 'studio' ? '配信の画面が開いていません' : `${state.software?.name || '配信ソフト'} につながっていません`;
  const rec = $('#recState');
  rec.className = `state-text ${state.recording ? 'ok' : state.noRecording ? 'error' : 'off'}`;
  rec.textContent = state.recording ? '録画中' : '録画していません';
  $('#noRecording').hidden = !state.noRecording;
  renderViewers($('#viewersNow'), state);
  renderMrReader(state.mrReader);
  clearInterval(liveTimer);
  if (live && state.liveSince) {
    const tick = () => {
      $('#liveTime').textContent = formatDuration(Date.now() - Date.parse(state.liveSince));
    };
    tick();
    liveTimer = setInterval(tick, 1000);
  }
}

let afkTimer = null;
function renderQuick(state) {
  const linked = Boolean(state.software?.connected);
  renderOnair(linked);
  if (!$('#btnTitleSend').classList.contains('busy')) $('#btnTitleSend').disabled = !linked;
  setToggle($('#btnMic'), micView(state));
  clearInterval(afkTimer);
  const showAfk = () => setToggle($('#btnAfk'), { pressed: state.afk, value: afkText(state) });
  showAfk();
  if (state.afk && state.afkUntil) afkTimer = setInterval(showAfk, 1000);
  const sp = spoilerView(state);
  setToggle($('#btnSpoiler'), sp);
  if (!$('#btnSpoiler').classList.contains('busy')) $('#btnSpoiler').disabled = !sp.usable;
  const t = state.tts || {};
  setToggle($('#btnTts'), { pressed: t.enabled, value: t.enabled ? `ON${t.queue ? `(待ち ${t.queue})` : ''}` : 'OFF' });

  // 通話
  const ul = $('#callToggles');
  ul.textContent = '';
  for (const c of store.settings?.calls || []) {
    const isOn = state.calls?.[c.id];
    const b = el('button', {
      type: 'button',
      'aria-pressed': String(isOn === true),
      disabled: isOn === null || isOn === undefined || !linked,
      text: isOn === true ? '● 配信に載せています' : isOn === false ? '○ 載せていません' : linked ? `${state.software.name} にまだありません` : '未接続',
      on: { click: () => act(b, () => api('/api/calls/set', { id: c.id, onStream: !isOn }), { ok: !isOn ? `${c.name} の声を配信に載せました` : `${c.name} の声を配信から外しました` }) },
    });
    ul.append(el('li', {}, el('span', { class: 'name', text: c.name }), b));
  }
  if (!ul.children.length) ul.append(el('li', { class: 'muted', text: '「マイク・音」→「通話アプリ」で通話アプリを登録できます' }));

  // シーン
  const seg = $('#sceneButtons');
  seg.textContent = '';
  for (const name of state.software?.scenes || []) {
    const b = el('button', {
      type: 'button',
      'aria-pressed': String(state.scene === name),
      disabled: !linked,
      text: name,
      on: { click: () => act(b, () => api('/api/scene/set', { name })) },
    });
    seg.append(b);
  }
  if (!seg.children.length) seg.append(el('span', { class: 'muted', text: state.software?.id === 'studio' ? wording('配信の画面を開くと出ます') : `${state.software?.name || '配信ソフト'} につながると出ます` }));
}

function renderMr(s) {
  const mr = s.mr || {};
  $('#mrNow').textContent = mr.current ?? '—';
  const d = $('#mrDelta');
  if (mr.current !== null && mr.current !== undefined && mr.start !== null && mr.start !== undefined) {
    const v = mr.current - mr.start;
    d.textContent = v > 0 ? `▲ +${v}` : v < 0 ? `▼ ${v}` : '± 0';
    d.className = `delta ${v > 0 ? 'up' : v < 0 ? 'down' : ''}`;
  } else {
    d.textContent = '';
  }
  $('#mrScores').replaceChildren(...scoreRows(mr).map((r) => el('div', {}, el('small', { class: r.id, text: r.name }), el('b', { text: `${r.wins}勝` }), el('b', { text: `${r.losses}敗` }))));
}

const MR_MARK = { ok: '●', starting: '○', wait: '○', off: '○', error: '▲' };

function renderMrReader(r = {}) {
  let text = `${MR_MARK[r.status] || '○'} ${r.detail || '止まっています'}`;
  if (r.last) {
    const what = r.last.outcome === 'win' ? '○ 勝ち' : r.last.outcome === 'lose' ? '× 負け' : '基準の値';
    text += ` / 最後に読んだもの: ${new Date(r.last.time).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })} ${r.last.from === 'rounds' ? KIND_NAME[r.last.kind] || KIND_NAME.other : `MR ${r.last.mr}`}(${what})`;
  }
  const p = $('#mrReader');
  p.textContent = text;
  p.classList.toggle('warn-text', r.status === 'error');
}

async function refreshTitles() {
  try {
    const t = await api('/api/stream/titles');
    $('#gameName').textContent = t.game?.category || t.game?.name || '見つかりません';
    const dl = $('#titlePreview');
    dl.textContent = '';
    for (const p of ['twitch', 'x']) {
      if (store.settings?.[p]?.enabled === false) continue;
      const dd = el('dd', { text: t[p] || '(空)' });
      if (t[p]) dd.append(' ', el('button', { type: 'button', class: 'small', text: 'コピー', on: { click: () => copyText(t[p]) } }));
      dl.append(el('dt', {}, platformBadge(p)), dd);
    }
  } catch {
    $('#gameName').textContent = '—';
  }
}
const refreshTitlesSoon = debounce(refreshTitles, 400);

// ---- チャット ----
const MAX_CHAT = 150;
export function chatItem(msg) {
  const roles = [];
  if (msg.user?.isOwner) roles.push('配信者');
  if (msg.user?.isMod) roles.push('モデ');
  if (msg.user?.isMember) roles.push('メンバー');
  const body = el('div', { class: 'body' });
  for (const p of msg.parts || [{ type: 'text', text: msg.text }]) {
    if (p.type === 'emote' && /^https:\/\/static-cdn\.jtvnw\.net\//.test(p.url || '')) body.append(el('img', { src: p.url, alt: p.name || '', referrerpolicy: 'no-referrer' }));
    else body.append(document.createTextNode(p.text || ''));
  }
  return el('li', { 'data-id': msg.id },
    el('div', { class: 'who' }, platformBadge(msg.platform), el('strong', { text: msg.user?.name || '' }), ...roles.map((r) => el('span', { class: 'role', text: r }))),
    body,
  );
}
function addChat(msg) {
  const list = $('#chatList');
  if (msg.id && list.querySelector(`[data-id="${CSS.escape(msg.id)}"]`)) return;
  const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
  list.append(chatItem(msg));
  while (list.children.length > MAX_CHAT) list.firstElementChild.remove();
  if (nearBottom) list.scrollTop = list.scrollHeight;
}
export function alertItem(a) {
  return el('li', { class: 'alert-line' }, el('div', { class: 'who' }, platformBadge(a.platform), el('strong', { text: a.title || 'アラート' })), el('div', { class: 'body', text: a.text || '' }));
}
function addAlertLine(a) {
  const list = $('#chatList');
  list.append(alertItem(a));
  list.scrollTop = list.scrollHeight;
}

export function initLive() {
  on('state', (state) => {
    renderChips(state);
    renderLive(state);
    renderQuick(state);
    renderChatSend(state);
  });
  on('settings', (s) => {
    renderMr(s);
    if (store.state) {
      renderChips(store.state);
      renderQuick(store.state);
      renderViewers($('#viewersNow'), store.state); // 送り先を変えた
      renderChatSend(store.state);
    }
    refreshTitlesSoon();
  });
  on('ev:chat-history', (items) => {
    $('#chatList').textContent = '';
    for (const m of items) addChat(m);
  });
  on('ev:chat', addChat);
  on('ev:alert', addAlertLine);
  initChatSend();

  $('#btnDetectGame').addEventListener('click', (e) => act(e.currentTarget, () => api('/api/game/detect', {}).then(refreshTitles)));

  initOnair(() => renderQuick(store.state));
  $('#btnTitleSend').addEventListener('click', async (e) => {
    const r = await act(e.currentTarget, () => api('/api/stream/title', { title: $('#streamTitle').value }));
    if (!r) return;
    const done = r.titles.filter((x) => x.ok).map((x) => x.name);
    if (done.length) toast(`${done.join('・')} のタイトルを変えました`);
    if (!r.titles.length) toast('タイトルを入れられる送り先が見つかりません。配信ソフトの送り先を確かめてください', 'error');
    tellTitles(r.titles);
  });

  $('#btnMic').addEventListener('click', (e) => act(e.currentTarget, () => api('/api/mic/toggle', {})));
  $('#btnSpoiler').addEventListener('click', async (e) => {
    await act(e.currentTarget, () => api('/api/spoiler/toggle', {}));
    renderQuick(store.state);
  });
  $('#btnAfk').addEventListener('click', (e) => act(e.currentTarget, () => api('/api/afk/toggle', { minutes: Number($('#afkMinutes').value) || 0 })));
  $('#btnTts').addEventListener('click', (e) => act(e.currentTarget, () => api('/api/tts/toggle', {})));
  $('#btnTtsSkip').addEventListener('click', (e) => act(e.currentTarget, () => api('/api/tts/skip', {})));

  for (const b of document.querySelectorAll('[data-mr]')) {
    b.addEventListener('click', () => act(b, () => api('/api/mr', { action: b.dataset.mr })));
  }
  for (const b of document.querySelectorAll('[data-mr-other]')) {
    b.addEventListener('click', () => act(b, () => api('/api/mr', { action: b.dataset.mrOther.replace('*', $('#mrKind').value) })));
  }
  $('#mrSetForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = $('#mrInput').value;
    if (v === '') return;
    act(e.submitter, () => api('/api/mr', { action: 'set', value: Number(v) }), { ok: 'MR を反映しました' }).then(() => {
      $('#mrInput').value = '';
    });
  });

  const tests = $('#alertTests');
  for (const [type, name] of ALERT_CHOICES) {
    const b = el('button', { type: 'button', class: 'small', text: name, on: { click: () => act(b, () => api('/api/alerts/test', { type })) } });
    tests.append(b);
  }

  // スペースキーなどで誤って押さないよう、パネルにはキーボードの近道を付けない(配信ソフトのホットキーを使う)
  refreshTitles();
}
