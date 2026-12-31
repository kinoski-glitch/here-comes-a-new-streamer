// お金がかかる操作の印。
// 札(¥ 有料)・枠・円のめやすの3つで知らせる。印のないものは無料。
import { on, el, $, $$ } from './core.js';
import { isFreeKey } from './ai.js';

export { isFreeKey };

export const yenText = (n) => `約${Number(n).toLocaleString('ja-JP')}円`;

export const paidTag = (free = false) => el('span', { class: free ? 'paid-tag free' : 'paid-tag', text: free ? '○ 無料枠' : '¥ 有料' });

// 印つきのボタン
export const paidButton = (props, text) => el('button', { type: 'button', ...props, class: `paid ${props.class || ''}`.trim() }, paidTag(), el('span', { class: 'label', text }));

// 画面に初めからあるもの。data-paid="ai" はキーの種類で変わり、"x" はいつも有料
function paint() {
  const free = isFreeKey();
  for (const n of $$('[data-paid]')) {
    const now = free && n.dataset.paid === 'ai';
    n.classList.toggle('free', now);
    $('.paid-tag', n)?.replaceWith(paidTag(now));
  }
}

export function setPaidLabel(button, text) {
  $('.label', button).textContent = text;
}

export function initPaid() {
  on('settings', paint);
  paint();
}
