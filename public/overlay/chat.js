// チャット表示。?platforms=twitch のように付けると、その媒体だけを出す(Twitch の規約に合わせて分けて表示するため)。
// platforms=main は、パネルの「画面と読み上げに出すサイト」に従う
import { el, listen, watchConfig, params, PLATFORM, readableColor } from './common.js';

const list = document.getElementById('list');
const label = document.getElementById('label');
const follow = params.get('platforms') === 'main';
let only = follow ? null : (params.get('platforms') || '').split(',').map((s) => s.trim()).filter(Boolean); // null: まだわからない
let recent = []; // サイトを変えたときに、出し直すため
let cfg = { maxMessages: 12, fadeSec: 0, showPlatform: true, fontSize: 26 };

// sec は消えるまでの秒数、size は字の大きさ(レイアウトで決めたもの。パネルの設定より優先)
const fadeSec = () => (params.get('sec') !== null ? Number(params.get('sec')) : Number(cfg.fadeSec)) || 0;

function showLabel() {
  label.hidden = !params.get('label') || !only?.length;
  if (!label.hidden) label.textContent = `${only.map((p) => PLATFORM[p]?.label || p).join(' / ')} のチャット`;
}
showLabel();

function roleBadges(user) {
  const out = [];
  if (user.isOwner) out.push('配信者');
  if (user.isMod) out.push('モデ');
  if (user.isMember) out.push('メンバー');
  return out.map((t) => el('span', { class: 'role', text: t }));
}

function render(msg) {
  if (!only || (only.length && !only.includes(msg.platform))) return null;
  const nameStyle = msg.user?.color ? { color: readableColor(msg.user.color) } : null;
  const body = el('div', { class: 'body' });
  for (const p of msg.parts || [{ type: 'text', text: msg.text }]) {
    if (p.type === 'emote' && /^https:\/\/static-cdn\.jtvnw\.net\//.test(p.url || '')) {
      body.append(el('img', { class: 'emote', src: p.url, alt: p.name || '', referrerpolicy: 'no-referrer' }));
    } else {
      body.append(document.createTextNode(p.text || ''));
    }
  }
  const head = el('div', { class: 'head' },
    cfg.showPlatform && only.length !== 1 ? el('span', { class: `pf ${msg.platform}`, text: PLATFORM[msg.platform]?.label || msg.platform }) : null,
    el('span', { class: 'name', style: nameStyle, text: msg.user?.name || '' }),
    ...roleBadges(msg.user || {}),
  );
  return el('li', { class: `msg ${msg.platform}`, 'data-id': msg.id }, head, body);
}

function trim() {
  const max = Math.max(1, Number(cfg.maxMessages) || 12);
  while (list.children.length > max) list.firstElementChild.remove();
}

function add(msg) {
  if (list.querySelector(`[data-id="${CSS.escape(msg.id)}"]`)) return;
  // つなぎ直したときに、もう消えたはずの古いチャットを出さない
  const fade = fadeSec();
  const left = fade * 1000 - Math.max(0, Date.now() - (Number(msg.time) || Date.now()));
  if (fade > 0 && left <= 0) return;
  const node = render(msg);
  if (!node) return;
  list.append(node);
  trim();
  if (fade > 0) {
    setTimeout(() => {
      node.classList.add('leaving');
      setTimeout(() => node.remove(), 650);
    }, left);
  }
}

watchConfig((c) => {
  cfg = { ...cfg, ...(c.chat || {}) };
  document.documentElement.style.setProperty('--chat-size', `${Number(params.get('size')) || cfg.fontSize || 26}px`);
  if (follow && String(only) !== String(cfg.sites)) {
    only = cfg.sites || ['twitch'];
    showLabel();
    rebuild();
  }
  trim();
});

function rebuild() {
  list.textContent = '';
  for (const m of recent) add(m);
}

listen(['chat'], {
  'chat-history': (items) => {
    recent = items.slice(-60);
    rebuild();
  },
  chat(m) {
    recent = [...recent, m].slice(-60);
    add(m);
  },
});
