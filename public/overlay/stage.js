// ゲームごとのレイアウトで、部品を1枚にまとめて出す。
// ?scene=afk をつけると、離席中の並び(ゲームをはさまないので、下地と部品を1枚に出す)。
// ?layer=back(下地) / front(部品) / sample(見本。ゲームやアバターの場所に箱を描いて、全部重ねる) &display=vertical。見本用に &title= &genre= &type= でゲームを決められる。
// &edit=1 はパネルの編集画面用で、並びをパネルから受け取る(window.overlayStage.show)
import { params, el, loadConfig } from './common.js';
import { keepFresh } from '../shared/version.js';

const canvas = document.getElementById('canvas');
const layer = ['back', 'sample'].includes(params.get('layer')) ? params.get('layer') : 'front';
const display = params.get('display') === 'vertical' ? 'vertical' : 'horizontal';
const [W, H] = display === 'vertical' ? [1080, 1920] : [1920, 1080];
const afk = params.get('scene') === 'afk';
const edit = params.get('edit') === '1';
const fixed = params.get('title') || params.get('genre') || params.get('type');
const CHAT_KEEP = 50;
let spoiler = params.get('spoiler') === '1' ? { on: true, blurred: true } : { on: false }; // ネタバレ隠し(&spoiler=1 は見本)
const FRAME_GAP = 4; // ゲーム画面と、そのまわりの線のすきま

// 部品のページと、もとの大きさ。w がないものは、幅を枠に合わせて並び直す。大きさがないものは、枠のまま
const PAGES = {
  away: { page: 'afk.html', h: display === 'vertical' ? 820 : 1040 }, // 離席中の文
  title: { page: 'title.html', h: 70 },
  input: { page: 'input.html', h: 198 },
  clock: { page: 'clock.html', w: 408, h: 100 },
  mr: { page: 'mr.html', w: 408, h: 84 },
  viewers: { page: 'viewers.html?platforms=main', w: 244, h: 68 },
  chat: { page: 'chat.html?platforms=main&label=1', min: 300 }, // 細い列では、字を小さくする
  alerts: { page: `alerts.html${params.get('quiet') === '1' ? '?quiet=1' : ''}`, w: 1920, h: 1080 },
  status: { page: 'status.html' },
};

// ---- 知らせを1本で受け取って、部品に配る(common.js の listen が使う)----
const listeners = new Set();
let config = null;
let state = null;
let chat = null;

function give(l, name, data) {
  try {
    l.handlers[name]?.(data);
  } catch (err) {
    console.error(err);
  }
}

function tell(name, data) {
  for (const l of listeners) {
    if (l.win.closed || !l.win.frameElement) listeners.delete(l); // 部品がなくなった
    else give(l, name, data);
  }
}

window.overlayHub = {
  config: () => (config ??= loadConfig().catch((err) => {
    config = null;
    throw err;
  })),
  listen(win, topics, handlers) {
    const l = { win, handlers };
    listeners.add(l);
    // あとから加わった部品にも、サーバーにつないだときと同じものを渡す
    if (topics.includes('chat') && chat) give(l, 'chat-history', chat);
    if (topics.includes('state') && state) give(l, 'state', dress(state));
  },
};

// 見本では、遊んでいるゲームの代わりに、見本のゲームやジャンルの名前を出す
let sampleName = null;
let sampleGenre = null; // 見本の絵を選ぶため
const dress = (s) => (sampleName ? { ...s, game: { ...s.game, current: { category: sampleName } } } : s);

const on = {
  state(s) {
    state = s;
    const sp = s.spoiler;
    if (sp && !params.get('spoiler') && (sp.on !== spoiler.on || sp.blurred !== spoiler.blurred)) {
      spoiler = { on: sp.on, blurred: sp.blurred };
      if (shownNow) show(shownNow);
    }
    const next = s.game?.current?.category || '';
    if (!fixed && !edit && next !== category) {
      category = next;
      load();
    }
  },
  'chat-history': (items) => {
    chat = items;
  },
  chat(m) {
    chat = [...(chat || []), m].slice(-CHAT_KEEP);
  },
  'overlay-config': (c) => {
    config = Promise.resolve(c);
  },
  layout: () => reload(), // パネルで並びを保存した
};
let category = null;
const events = new EventSource(`/events?topics=${layer === 'back' && !afk ? 'state,layout' : 'state,layout,chat,alert,overlay-config,pad'}`);
let opened = false;
function refresh() {
  config = null;
  window.overlayHub.config().then((c) => tell('overlay-config', c)).catch(() => setTimeout(refresh, 2000));
}
events.addEventListener('open', () => {
  if (opened) { // 切れているあいだに変わったかもしれない
    reload();
    if (layer !== 'back' || afk) refresh();
  }
  opened = true;
});
for (const name of ['state', 'chat-history', 'chat', 'alert', 'overlay-config', 'layout', 'pad']) {
  events.addEventListener(name, (ev) => {
    const data = JSON.parse(ev.data);
    if (name === 'state' && keepFresh(data.version)) return;
    on[name]?.(data);
    tell(name, name === 'state' ? dress(data) : data);
  });
}

// ---- 並べる ----
function put(node, [x, y, w, h]) {
  Object.assign(node.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
  return node;
}

function drawBack(d) {
  const bg = el('div', { class: 'bg' }, el('div', { class: 'glow g1' }), el('div', { class: 'glow g2' }));
  for (const r of d.frames) bg.append(put(el('div', { class: 'frame side' }), r));
  if (d.game && (d.game[2] < W || d.game[3] < H)) {
    const wide = d.game[2] === W;
    const g = wide ? 0 : FRAME_GAP;
    const [x, y, w, h] = d.game;
    bg.append(put(el('div', { class: `frame game${wide ? ' wide' : ''}` }), [x - g, y - g, w + g * 2, h + g * 2]));
  }
  canvas.querySelector('.bg')?.remove();
  canvas.prepend(bg);
}

const SLOTS = { game: 'ゲーム画面', avatar: 'アバター', heart: '心拍' };
function drawSlots(d, scene) {
  for (const node of canvas.querySelectorAll('.slot')) node.remove();
  for (const [k, text] of Object.entries(SLOTS).reverse()) { // 下地のすぐ上に差しこむので、手前のものから
    if (d[k]) canvas.querySelector('.bg').after(put(el('div', { class: `slot ${k}`, text: k === 'game' && scene ? '' : text }), d[k]));
  }
  if (!d.game) return;
  const game = canvas.querySelector('.slot.game');
  if (scene) game.classList.add('scene');
  if (['rpg', 'story'].includes(sampleGenre)) game.classList.add('words'); // 会話の文が出るゲーム
  if (sampleGenre === 'shooter-tall') game.classList.add('tall');
  if (spoiler.on) game.classList.add('blur');
}

// ネタバレ隠しのあいだ、故障でないとわかるように文を出す。ぼかせていないときは、板で隠す
function drawGuard(d) {
  canvas.querySelector('.guard')?.remove();
  if (!spoiler.on || !d.game) return;
  canvas.prepend(put(el('div', { class: `guard${spoiler.blurred ? '' : ' board'}` }, el('b', { text: 'ネタバレ防止中' }), el('span', { text: '少しのあいだ、画面を隠しています' })), d.game));
  if (layer === 'sample') canvas.append(canvas.querySelector('.guard')); // 見本では、絵の上に
}

// 部品のページに渡す見せ方
function withLook(page, { clear, size, sec } = {}) {
  const q = [clear && 'clear=1', size !== undefined && `size=${size}`, sec !== undefined && `sec=${sec}`].filter(Boolean).join('&');
  return q ? `${page}${page.includes('?') ? '&' : '?'}${q}` : page;
}

// ひとことと、隠す箱。ページを持たず、ここに直接描く
function drawBoxes(d) {
  for (const node of canvas.querySelectorAll('.cover, .note')) node.remove();
  for (const name of ['cover', 'note']) {
    const r = d.parts[name];
    if (!r) continue;
    const { text = '', clear, opacity = 100 } = d.look?.[name] || {};
    const node = put(el('div', { class: `${name}${name === 'note' ? ` panel${clear ? ' bare' : ''}` : ''}`, text }), r);
    node.style.fontSize = `${Math.max(12, Math.min(r[3] * 0.42, (r[2] - 40) / Math.max(6, text.length)))}px`;
    node.style.opacity = String(opacity / 100);
    canvas.append(node);
  }
}

const made = new Map();
function drawFront(d) {
  // 状態表示(マイク OFF・VOICEVOX の表記)は、レイアウトからは消せない
  const [gx, gy] = d.game || [0, 0];
  const { note, cover, ...parts } = d.parts;
  const want = { ...parts, status: [0, 0, W, H] };
  drawBoxes(d);
  if (d.away) want.away = d.away;
  if (spoiler.on) delete want.chat; // 先の展開を書いたチャットも隠す
  for (const [name, node] of made) {
    if (want[name]) continue;
    node.remove();
    made.delete(name);
  }
  for (const [name, [x, y, w, h]] of Object.entries(want)) {
    const p = PAGES[name];
    if (!p) continue;
    const s = p.w ? Math.min(w / p.w, h / p.h) : p.h ? h / p.h : p.min ? Math.min(1, w / p.min) : 1;
    const src = name === 'status' ? `${p.page}?micX=${gx + 20}&micY=${gy + 16}` : name === 'away' ? `${p.page}?part=1&foot=${want.title ? 0 : 1}${display === 'vertical' ? '&layout=vertical' : ''}` : withLook(p.page, d.look?.[name]);
    let node = made.get(name);
    if (!node || node.getAttribute('src') !== src) {
      node?.remove();
      node = el('iframe', { class: 'part', src, title: name, scrolling: 'no' });
      made.set(name, node);
      canvas.append(node);
    }
    node.style.opacity = String((d.look?.[name]?.opacity ?? 100) / 100);
    node.style.zIndex = Object.keys(PAGES).indexOf(name) + 1;
    put(node, [x, y, p.w || Math.round(w / s), p.h || Math.round(h / s)]).style.transform = s === 1 ? '' : `scale(${s})`;
  }
}

let shownNow = null;
function show(d) {
  shownNow = d;
  if (afk) {
    drawBack({ ...d.afk, game: d.afk.away });
    drawFront(d.afk);
    return;
  }
  if (layer !== 'front') drawBack(d);
  if (layer === 'sample') drawSlots(d, d.game?.[2] === W && d.game[3] === H && display === 'horizontal'); // 没入型は、絵の上で見せる
  if (layer !== 'back') {
    drawGuard(d);
    drawFront(d);
  }
}

if (edit) {
  window.overlayStage = {
    show(d, { name, genre }) {
      sampleGenre = genre;
      if (sampleName !== name) {
        sampleName = name;
        if (state) tell('state', dress(state));
      }
      show(d);
    },
  };
}

const reload = () => !edit && (fixed || category !== null) && load();
let asked = 0;
async function load() {
  const mine = ++asked;
  const q = new URLSearchParams();
  for (const k of ['title', 'genre', 'type']) if (params.get(k)) q.set(k, params.get(k));
  try {
    const res = await fetch(`/api/overlay-layout?${q}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(String(res.status));
    const layout = await res.json();
    if (mine !== asked) return;
    const d = layout[display];
    if (layer === 'sample' && fixed) sampleName = layout.names.at(-1);
    sampleGenre = layout.genre;
    if (state) tell('state', dress(state));
    show(d);
  } catch {
    if (mine === asked) setTimeout(() => mine === asked && load(), 2000);
  }
}

function fit() {
  canvas.style.transform = `scale(${Math.min(innerWidth / W, innerHeight / H)})`;
}
put(canvas, [0, 0, W, H]);
addEventListener('resize', fit);
fit();
if (fixed && !edit) load();
