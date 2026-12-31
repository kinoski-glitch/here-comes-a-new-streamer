// オーバーレイ共通の道具。
// 利用者が書いた文字(名前・チャット)は必ず textContent で入れる(HTML として解釈させない)。

import { keepFresh } from '../shared/version.js';

export const params = new URLSearchParams(location.search);

// clear=1: 下地を消して、文字をふちどる(レイアウトの「下地を透明にする」)
if (params.get('clear') === '1') document.documentElement.classList.add('clear');

// かんたん配信の画面(public/studio)の中では、ずっと続く動きを止める。取りこむコマが抜けるのを防ぎ、ゲームへの負担もへらす
const inStudio = (() => {
  try {
    return window.top.location.pathname.startsWith('/studio/');
  } catch {
    return false;
  }
})();
if (inStudio) document.documentElement.classList.add('calm');

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

// まとめた画面(stage.html)の中にいるときは、知らせも設定も、まとめた画面が受け取ったものをもらう
const hub = (() => {
  try {
    return window.parent === window ? null : window.parent.overlayHub || null;
  } catch {
    return null;
  }
})();

// サーバーからの知らせを受け取る。切れても自動でつなぎ直す(EventSource のしくみ)
export function listen(topics, handlers) {
  if (hub) return hub.listen(window, topics, handlers);
  const es = new EventSource(`/events?topics=${encodeURIComponent([...new Set([...topics, 'state'])].join(','))}`);
  es.addEventListener('state', (ev) => keepFresh(JSON.parse(ev.data).version));
  for (const [name, fn] of Object.entries(handlers)) {
    es.addEventListener(name, (ev) => {
      try {
        fn(JSON.parse(ev.data));
      } catch (err) {
        console.error(err);
      }
    });
  }
  return es;
}

export async function loadConfig() {
  if (hub) return hub.config();
  const res = await fetch('/api/overlay-config', { cache: 'no-store' });
  return res.json();
}

// 設定が変わったら呼ばれる
export function watchConfig(apply) {
  loadConfig().then(apply).catch(() => setTimeout(() => watchConfig(apply), 2000));
  const es = listen(['overlay-config'], { 'overlay-config': apply });
  // つなぎ直したら、切れているあいだに変わったかもしれないので読み直す(まとめた画面の中では、まとめた画面がする)
  let opened = false;
  es?.addEventListener('open', () => {
    if (opened) loadConfig().then(apply).catch(() => {});
    opened = true;
  });
}

export const PLATFORM = {
  twitch: { label: 'Twitch', short: 'T' },
  youtube: { label: 'YouTube', short: 'Y' },
  x: { label: 'X', short: 'X' },
};

// 暗い背景でも読める色にする(Twitch の名前の色が暗すぎるとき)
export function readableColor(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return null;
  const n = parseInt(m[1], 16);
  let r = (n >> 16) / 255;
  let g = ((n >> 8) & 255) / 255;
  let b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  let l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h /= 6;
  }
  l = Math.max(l, 0.62);
  s = Math.min(s, 0.85);
  return `hsl(${Math.round(h * 360)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%)`;
}

export function pad2(n) {
  return String(n).padStart(2, '0');
}

export function formatDuration(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}:${pad2(m)}:${pad2(s % 60)}` : `${m}:${pad2(s % 60)}`;
}

export function formatDateJa(d) {
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日(${'日月火水木金土'[d.getDay()]})`;
}
