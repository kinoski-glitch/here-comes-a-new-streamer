// MR(マスターレート)と今日の勝敗。パネルの「勝ち」「負け」「MR 入力」で更新する
import { el, watchConfig } from './common.js';
import { overlayRows } from '../shared/kinds.js';

const box = document.getElementById('mr');
const val = document.getElementById('val');
const delta = document.getElementById('delta');
const chara = document.getElementById('chara');
const wl = document.getElementById('wl');

const row = ({ id, name, wins, losses }) => el('div', {}, ...(name ? [el('small', { class: `of ${id || ''}`, text: name })] : []), el('span', { class: 'w', text: wins || 0 }), el('small', { text: '勝' }), ' ', el('span', { class: 'l', text: losses || 0 }), el('small', { text: '敗' }));

watchConfig((c) => {
  const mr = c.mr || {};
  box.hidden = mr.visible === false;
  val.textContent = mr.current ?? '----';
  delta.className = 'delta';
  delta.textContent = '';
  if (mr.current !== null && mr.current !== undefined && mr.start !== null && mr.start !== undefined) {
    const d = Number(mr.current) - Number(mr.start);
    // 上下は矢印と符号でも示す(色だけに頼らない)
    delta.textContent = d > 0 ? `▲ +${d}` : d < 0 ? `▼ ${d}` : '± 0';
    if (d > 0) delta.classList.add('up');
    if (d < 0) delta.classList.add('down');
  }
  const rows = overlayRows(mr); // 最後に決着した種類と、すべて
  wl.classList.toggle('two', rows.length > 1);
  wl.classList.toggle('long', rows.some((r) => Math.max(r.wins, r.losses) > 99));
  box.classList.toggle('named', Boolean(rows[0].name));
  chara.textContent = mr.character ? `${rows[0].name ? '' : '使用: '}${mr.character}` : '今日の変化'; // 種類の名前を出すときは、名前が切れないように短く
  wl.replaceChildren(...rows.map(row));
});
