// 「ログイン・連携」の画面: Twitch・YouTube・X・Discord のログインや鍵、通話アプリ、ゲーム、スマホから操作
// それと「ログ」の画面
import { store, on, api, act, el, $, $$, toast, saveSettings, copyText, confirmBox } from './core.js';
import { reveal } from './pager.js';
import { qrSvg } from './qr.js';

const loggedOut = (site) => (r) => (r.revoked ? 'ログアウトして、許可も取り消しました' : `ログアウトしました。${site} への許可の取り消しは届かなかったので、下の「許可を取り消す画面」から外してください`);

function stateLine(id, p) {
  for (const e of $$(id)) paintState(e, p);
}

function paintState(e, p) {
  const st = p?.status || 'off';
  e.className = `state-text ${st}`;
  e.textContent = p?.detail || { ok: 'つながっています', off: '使っていません', error: 'エラー', waiting: '待っています' }[st];
}

function openExternal(url) {
  // ログインのページは、自分のブラウザの別タブで開く
  if (!/^https:\/\//.test(url)) throw new Error('ログインのページの URL がおかしいです');
  const a = el('a', { href: url, target: '_blank', rel: 'noopener noreferrer' });
  document.body.append(a);
  a.click();
  a.remove();
  toast('ブラウザの別のタブでログインしてください。終わったらこの画面に戻ります');
}

// ---- 表の形の編集(通話アプリ・ゲーム) ----
function editRow(cells, onDelete) {
  const tr = el('tr', {});
  for (const c of cells) tr.append(el('td', {}, c));
  tr.append(el('td', {}, el('button', { type: 'button', class: 'small', text: '消す', on: { click: () => (onDelete ? onDelete(tr) : tr.remove()) } })));
  return tr;
}

function renderCalls(s) {
  const t = $('#callsTable');
  if (t.contains(document.activeElement)) return;
  t.textContent = '';
  t.append(el('tr', {}, el('th', { text: '名前' }), el('th', { text: 'exe の名前' }), el('th', { text: '' })));
  for (const c of s.calls || []) t.append(callRow(c));
}
function callRow(c = { id: '', name: '', exe: '', onStream: false }) {
  const tr = editRow([el('input', { value: c.name, maxlength: '30', 'aria-label': '名前', placeholder: 'Discord' }), el('input', { value: c.exe, maxlength: '100', 'aria-label': 'exe の名前', placeholder: 'Discord.exe', spellcheck: 'false' })]);
  tr.dataset.id = c.id || '';
  tr.dataset.onStream = c.onStream ? '1' : '';
  return tr;
}

// 1つのゲームを1つの箱に(スマホでも入力しやすいように)
function renderGames(s) {
  const box = $('#gamesTable');
  if (box.contains(document.activeElement)) return;
  box.replaceChildren(...(s.game.mappings || []).map(gameRow));
}
const GAME_FIELDS = [['exe', 'exe の名前', 'Game.exe', '100'], ['name', '短い名前(タイトルに入ります)', 'スト6', '40'], ['category', 'Twitch のカテゴリ名', 'Street Fighter 6', '80']];
function gameRow(g = {}) {
  const field = (label, input) => el('label', { class: 'field' }, el('span', { text: label }), input);
  const genre = el('select', { name: 'genre' }, el('option', { value: '', text: '決めない' }), ...(store.info?.games?.genres || []).map((x) => el('option', { value: x.id, text: x.name })));
  genre.value = g.genre || '';
  const row = el('div', { class: 'game-row' },
    ...GAME_FIELDS.map(([name, label, placeholder, maxlength]) => field(label, el('input', { name, value: g[name] || '', maxlength, placeholder, autocomplete: 'off', spellcheck: 'false' }))),
    field('ジャンル', genre),
    el('p', {},
      el('button', { type: 'button', class: 'small', text: '消す', on: { click: () => row.remove() } }), ' ',
      el('button', { type: 'button', class: 'small', text: 'ファイルにする', title: 'ほかの人に渡せるファイルを作ります', on: { click: () => exportGame(row) } })));
  return row;
}
// 書いた中身。空なら null、まちがっていれば知らせて undefined
function gameOf(row) {
  const v = Object.fromEntries([...row.querySelectorAll('input, select')].map((i) => [i.name, i.value.trim()]));
  if (!v.exe && !v.name) return null;
  if (!/^[^\\/:*?"<>|]+\.exe$/i.test(v.exe)) return void toast(`exe の名前が正しくありません: ${v.exe || '(空)'}`, 'error');
  return { exe: v.exe, name: v.name || v.exe.replace(/\.exe$/i, ''), category: v.category || v.name || '', ...(v.genre ? { genre: v.genre } : {}) };
}
function exportGame(row) {
  const g = gameOf(row);
  if (g === undefined) return;
  if (!g?.category) return void toast('先に、ゲームの名前とカテゴリ名を書いてください', 'error');
  const day = new Date();
  const checked = [day.getFullYear(), day.getMonth() + 1, day.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
  const url = URL.createObjectURL(new Blob([`${JSON.stringify({ name: g.name, category: g.category, exe: [g.exe], ...(g.genre ? { genre: g.genre } : {}), checked }, null, 2)}\n`], { type: 'application/json' }));
  const a = el('a', { href: url, download: `${g.category.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'game'}.json` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function renderKnown(info) {
  const { mine = [], known = [], genres = [] } = info.games || {};
  const genre = (id) => genres.find((g) => g.id === id)?.name;
  const line = (g) => `${g.name}(${g.exe.join('、')})${g.checked ? '' : ' △未確認'}`;
  $('#knownGames').replaceChildren(...known.map((g) => el('li', { text: line(g) })));
  $('#myGames').replaceChildren(...mine.map((g) => el('li', {},
    el('span', { text: [line(g), g.category, genre(g.genre), g.by && `作った人: ${g.by}`].filter(Boolean).join(' / ') }),
    el('button', { type: 'button', class: 'small', text: '外す', 'aria-label': `${g.name} を外す`, on: { click: (e) => act(e.currentTarget, async () => setGames(await api('/api/games/remove', { id: g.id })), { ok: `${g.name} を外しました` }) } }))));
}
function setGames({ mine, known, genres }) {
  store.info.games = { mine, known, genres };
  renderKnown(store.info);
}

// 家の中のアドレスか。それ以外(100.64〜100.127 は Tailscale など)は、外からつなぐためのもの
const isHome = (a) => /^(192\.168|10|172\.(1[6-9]|2\d|3[01]))\./.test(a);

// スマホのカメラで読む QR コード。合言葉が入っているので、出しっぱなしにしない
let qrLink = '';
let qrTimer = 0;
async function showQr(name, link) {
  if (store.state?.streaming && !(await confirmBox('いま配信中です。この画面(ブラウザ)が、配信に映っていませんか?\nQR コードが映ると、見た人がこのツールを操作できるおそれがあります。', '映っていないので出す'))) return;
  qrLink = link;
  $('#qrTitle').textContent = `スマホで「${name}」を開く`;
  $('#qrBox').replaceChildren(qrSvg(link, `「${name}」を開く QR コード`));
  $('#qrDialog').showModal();
  clearTimeout(qrTimer);
  qrTimer = setTimeout(() => $('#qrDialog').close(), 120000);
}

function initQr() {
  $('#qrDialog').addEventListener('close', () => {
    clearTimeout(qrTimer);
    qrLink = '';
    $('#qrBox').replaceChildren();
  });
  $('#btnQrCopy').addEventListener('click', () => copyText(qrLink));
}

function renderLan(info = store.info) {
  const box = $('#lanUrls');
  box.replaceChildren();
  const want = Boolean(store.settings?.server.lan);
  const note = $('#lanState');
  note.className = `state-text ${want ? 'ok' : 'off'}`;
  note.textContent = want ? 'スマホから使えます' : 'スマホからは使えません';
  if (!info.lan) return;
  const { addresses, token } = info.lan;
  if (!addresses.length) return void box.append(el('p', { text: '▲ この PC のアドレスが見つかりません。Wi-Fi か LAN につながっているか確かめてください' }));
  const row = (a, name, what, path, main) => el('div', { class: 'phone-link' },
    el('div', {}, el('strong', { text: name }), el('span', { class: 'muted', text: what })),
    el('button', { type: 'button', class: main ? 'primary' : '', 'aria-label': `「${name}」の QR コードを出す(${a})`, text: 'QR コードを出す', on: { click: () => showQr(name, `http://${a}:${info.port}${path}?k=${encodeURIComponent(token)}`) } }));
  const links = (a) => [
    row(a, '手元の画面', '配信・録画の開始と停止、マイク、離席、チャット。ふだんはこちら', '/panel/phone.html', true),
    row(a, 'すべての操作', 'パソコンと同じ画面', '/panel/', false),
  ];
  const home = addresses.filter(isHome);
  const away = addresses.filter((a) => !isHome(a));
  for (const a of home) box.append(el('h3', { text: `家の Wi-Fi で使う${home.length > 1 ? `(${a})` : ''}` }), ...links(a));
  if (away.length) {
    box.append(el('details', { open: !home.length }, el('summary', { text: '外出先から使う(Tailscale などを入れている人だけ)' }),
      el('p', { class: 'hint', text: 'スマホにも同じ Tailscale を入れて、つないでいるときに使えます。' }),
      ...away.flatMap((a) => [away.length > 1 ? el('h3', { text: a }) : null, ...links(a)])));
  }
}

// ---- ログ ----
const LEVEL = { info: '情報', warn: '注意', error: 'エラー' };
function addLog(entry) {
  const ul = $('#logList');
  const t = new Date(entry.time || Date.now());
  const hh = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}:${String(t.getSeconds()).padStart(2, '0')}`;
  ul.prepend(el('li', { class: entry.level }, el('span', { text: hh }), el('span', { class: 'lv', text: LEVEL[entry.level] || entry.level }), el('span', { class: 'scope', text: entry.scope || '' }), el('span', { class: 'msg', text: entry.message || '' })));
  while (ul.children.length > 300) ul.lastElementChild.remove();
}

export function initLinks(initialLogs = []) {
  initQr();
  on('state', (state) => {
    const p = state.platforms || {};
    stateLine('[data-twitch="state"]', p.twitch);
    stateLine('#youtubeState', p.youtube);
    stateLine('#xState', p.x);
    if (p.twitch?.status === 'ok') for (const n of $$('[data-twitch="code"]')) n.hidden = true;
  });
  on('settings', (s) => {
    for (const n of $$('[data-xapi]')) n.hidden = !s.x.api; // X の API での投稿
    if (store.info && Boolean(store.info.lan) !== Boolean(s.server.lan)) {
      api('/api/state').then((r) => {
        store.info.lan = r.lan;
        renderLan();
      }).catch(() => {});
    } else if (store.info) renderLan();
    renderCalls(s);
    renderGames(s);
  });
  on('info', (info) => {
    renderKnown(info);
    renderLan(info);
  });
  on('ev:log', addLog);
  for (const l of initialLogs) addLog(l);

  // Twitch: 端末のコードでログイン(パスワードをこのツールに入れなくてよい)
  // 同じものが「はじめの案内」にもある
  for (const b of $$('[data-twitch="login"]')) b.addEventListener('click', (e) =>
    act(e.currentTarget, async () => {
      const r = await api('/api/twitch/login', {});
      for (const n of $$('[data-twitch="code"]')) n.hidden = false;
      for (const n of $$('[data-twitch="word"]')) n.textContent = r.userCode;
      for (const n of $$('[data-twitch="link"]')) n.href = /^https:\/\/(www\.)?twitch\.tv\//.test(r.verificationUri || '') ? r.verificationUri : 'https://www.twitch.tv/activate';
      return r;
    }),
  );
  $('#btnTwitchLogout').addEventListener('click', (e) => act(e.currentTarget, () => api('/api/twitch/logout', {}), { ok: loggedOut('Twitch') }));

  $('#btnYoutubeLogin').addEventListener('click', (e) => act(e.currentTarget, async () => openExternal((await api('/api/youtube/login', {})).authUrl)));
  $('#btnYoutubeLogout').addEventListener('click', (e) => act(e.currentTarget, () => api('/api/youtube/logout', {}), { ok: loggedOut('YouTube') }));
  $('#btnXLogin').addEventListener('click', (e) => act(e.currentTarget, async () => openExternal((await api('/api/x/login', {})).authUrl)));
  $('#btnXLogout').addEventListener('click', (e) => act(e.currentTarget, () => api('/api/x/logout', {}), { ok: 'ログアウトしました' }));

  $('#btnDiscordTest').addEventListener('click', (e) => act(e.currentTarget, () => api('/api/discord/test', {}), { ok: 'Discord に送りました' }));

  $('#btnCallAdd').addEventListener('click', () => $('#callsTable').append(callRow()));
  $('#btnCallsSave').addEventListener('click', (e) => {
    const rows = [...$('#callsTable').querySelectorAll('tr')].slice(1);
    const calls = rows
      .map((tr) => {
        const [name, exe] = [...tr.querySelectorAll('input')].map((i) => i.value.trim());
        return { id: tr.dataset.id || undefined, name, exe, onStream: Boolean(tr.dataset.onStream) };
      })
      .filter((c) => c.exe);
    act(e.currentTarget, async () => {
      const r = await api('/api/calls/save', { calls });
      return r;
    }, { ok: (r) => r.note });
  });

  $('#btnGameAdd').addEventListener('click', () => {
    const row = gameRow();
    $('#gamesTable').append(row);
    reveal(row);
  });
  $('#btnGamesSave').addEventListener('click', (e) => {
    const found = [...$('#gamesTable').children].map(gameOf);
    if (found.includes(undefined)) return;
    const mappings = found.filter(Boolean);
    act(e.currentTarget, () => saveSettings({ game: { mappings } }, { quiet: true }), { ok: `保存しました(${mappings.length} 本)` });
  });
  $('#btnGameFile').addEventListener('click', () => $('#gameFile').click());
  $('#gameFile').addEventListener('change', async (e) => {
    const input = e.currentTarget;
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    if (file.size > 4000) return toast('ゲームのファイルではないようです(大きすぎます)', 'error');
    const text = await file.text();
    act(null, async () => {
      const r = await api('/api/games/add', { text });
      setGames(r);
      return r;
    }, { ok: (r) => `${r.added.name} を足しました` });
  });
}
