// 左のメニュー(やりたいことで分ける)と「さがす」、項目の中のタブ、スマホでのカードの折りたたみ、「説明」のボタン
import { emit, el, $, $$ } from './core.js';
import { MENU, ITEMS, WORDS, search } from './menu.js';

const narrow = window.matchMedia('(max-width: 899px)');
const off = new Set(['analysis/result', 'analysis/post']); // まだ中身のない画面
const marks = new Map(); // 見てほしいことがある画面の印
let here = { tab: null, page: null };
let names = {}; // 使い方で変える名前。見出し・項目・「分類/項目」のどれか
let unused = []; // メニューから外す画面(「分類」か「分類/項目」)。外しても、リンクからは開ける
const nameOf = (id, name) => names[id] || name;

export const isHidden = (path) => unused.includes(path) || unused.includes(path.split('/')[0]);
export const current = () => ({ ...here });
const pathNow = () => `${here.tab}/${here.page}`;
const itemOf = (path) => ITEMS.find((i) => i.pages.some(([p]) => p === path));
const shownPages = (item) => item.pages.filter(([p]) => !off.has(p) && !isHidden(p));

// 画面を出す。知らない名前なら、その分類のはじめの画面にする
export function go(tab, page) {
  const all = ITEMS.flatMap((i) => i.pages.map(([p]) => p)).filter((p) => !off.has(p));
  const inTab = all.filter((p) => p.startsWith(`${tab}/`));
  const path = inTab.find((p) => p === `${tab}/${page}`) || inTab.find((p) => !isHidden(p)) || inTab[0] || all[0];
  const [id, name] = path.split('/');
  const changed = here.tab !== id;
  const moved = changed || here.page !== name;
  here = { tab: id, page: name };
  for (const s of $$('main > .tab')) s.hidden = s.id !== `tab-${id}`;
  for (const c of $$(`#tab-${id} [data-page]`)) c.classList.toggle('off-page', !['*', name].includes(c.dataset.page));
  showHere();
  if (moved) foldCards();
  openMenu(false);
  if (moved) window.scrollTo(0, 0);
  if (location.hash !== `#${path}`) history.replaceState(null, '', `#${path}`);
  if (changed) emit('tab', id);
  if (moved) emit('page', here);
}

// いまいる項目と、その中のタブ
function showHere() {
  if (!here.tab) return;
  const path = pathNow();
  const item = itemOf(path);
  const mark = (b, on) => (on ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  for (const b of $$('#menuList [data-item]')) mark(b, b.dataset.item === item.id);
  $('#menuHere').textContent = nameOf(item.id, item.label);
  const pages = item.pages.filter(([p]) => p === path || shownPages(item).some(([q]) => q === p));
  const box = $('#pageTabs');
  box.hidden = pages.length < 2;
  const key = JSON.stringify(pages.map(([p, text]) => [p, nameOf(p, text), marks.get(p)]));
  if (key !== box.dataset.now) {
    box.dataset.now = key;
    box.replaceChildren(...pages.map(([p, text]) => el('button', { type: 'button', 'data-go': p, on: { click: () => go(...p.split('/')) } }, el('span', { text: nameOf(p, text) }), marks.get(p) ? el('span', { class: 'mark', text: marks.get(p) }) : null)));
  }
  for (const b of $$('button', box)) mark(b, b.dataset.go === path);
}

export function enablePage(path) {
  off.delete(path);
  showHere();
}

export function showMenu(list = unused, called = names) {
  unused = list;
  names = called;
  drawMenu();
  showHere();
}

export function markPage(path, text) {
  if ((marks.get(path) || '') === text) return;
  marks.set(path, text);
  drawMenu();
  showHere();
}

function openMenu(on) {
  document.body.classList.toggle('menu-open', on);
  $('#btnMenu').setAttribute('aria-expanded', String(on));
}

let drawn = '';
function drawMenu() {
  // 変わったときだけ作り直す(押したボタンから、キーボードの位置を外さないため)
  const key = JSON.stringify([ITEMS.map((i) => [nameOf(i.id, i.label), shownPages(i).length > 0, i.pages.map(([p]) => marks.get(p))]), MENU.map((g) => nameOf(g.id, g.label))]);
  if (key === drawn) return;
  drawn = key;
  $('#menuList').replaceChildren(...MENU.map((g) => {
    const items = g.items.filter((i) => shownPages(i).length);
    if (!items.length) return null;
    return el('div', { class: 'menu-group', role: 'group', ...(g.label ? { 'aria-labelledby': `mh-${g.id}` } : {}) },
      g.label ? el('p', { class: 'menu-title', id: `mh-${g.id}`, text: nameOf(g.id, g.label) }) : null,
      ...items.map((i) => el('button', { type: 'button', 'data-item': i.id, on: { click: () => go(...shownPages(i)[0][0].split('/')) } },
        el('span', { class: 'ic', 'data-ic': i.id, 'aria-hidden': 'true' }),
        el('span', { class: 'label', text: nameOf(i.id, i.label) }),
        el('span', { class: 'mark', text: i.pages.map(([p]) => marks.get(p)).find(Boolean) || '' }))));
  }).filter(Boolean));
}

// ---- さがす ----
// いま使える設定だけを、画面に書いてある言葉のまま集める
function collect() {
  const list = [];
  for (const item of ITEMS) {
    for (const [path, name] of shownPages(item)) {
      const [tab, page] = path.split('/');
      const where = [nameOf(item.id, item.label), ...(item.pages.length > 1 ? [nameOf(path, name)] : [])].join(' › ');
      list.push({ path, where, text: item.pages.length > 1 ? nameOf(path, name) : nameOf(item.id, item.label), words: WORDS[path], level: 0 });
      for (const card of $$(`#tab-${tab} [data-page="${page}"]`)) {
        for (const n of $$('h2, h3, summary, .field > span:first-child, label.check, button:not(.fold, .tips-button)', card)) {
          let up = n;
          while (up !== card && !up.hidden) up = up.parentElement;
          const text = n.textContent.replace(/\s+/g, ' ').trim();
          if (up.hidden || text.length < 2) continue;
          list.push({ path, where, text: text.length > 34 ? `${text.slice(0, 33)}…` : text, level: n.matches('h2, h3') ? 1 : 2, node: n });
        }
      }
    }
  }
  return list;
}

function jump({ path, node }) {
  $('#menuFind').value = '';
  drawFound();
  go(...path.split('/'));
  if (!node?.isConnected) return;
  const card = node.closest('.card');
  if (card?.classList.contains('folded')) foldCards(card);
  for (let d = node.closest('details'); d; d = d.parentElement.closest('details')) d.open = true;
  emit('page', here);
  const at = node.closest('.field, .check') || node;
  at.scrollIntoView({ block: 'center' });
  at.classList.add('found-here');
  setTimeout(() => at.classList.remove('found-here'), 4000);
  (at.querySelector?.('input, select, textarea') || (at.matches('button, summary') ? at : null))?.focus({ preventScroll: true });
}

let known = [];
function drawFound() {
  const typed = $('#menuFind').value.trim();
  const box = $('#menuFound');
  $('#menuList').hidden = Boolean(typed);
  box.hidden = !typed;
  if (!typed) return box.replaceChildren();
  const found = search(known, typed);
  return box.replaceChildren(...(found.length
    ? found.map((x) => el('button', { type: 'button', on: { click: () => jump(x) } }, el('span', {}, x.text, el('small', { text: x.where }))))
    : [el('p', { class: 'hint', text: '見つかりませんでした。ほかの言葉でも試してください。' })]));
}

function initFind() {
  const input = $('#menuFind');
  input.addEventListener('focus', () => { known = collect(); });
  input.addEventListener('input', drawFound);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) $('#menuFound button')?.click();
    if (e.key === 'Escape' && input.value) {
      input.value = '';
      drawFound();
      e.stopPropagation();
    }
  });
}

// ---- カード ----
// スマホで1つの画面にカードが2枚以上あるときは、1枚だけ開く
function foldCards(open) {
  const cards = $$(`#tab-${here.tab} .card[data-page="${here.page}"]`).filter((c) => c.dataset.nofold === undefined);
  const many = narrow.matches && cards.filter((c) => !c.hidden).length > 1;
  const first = open || cards.find((c) => c.dataset.first !== undefined) || cards.find((c) => !c.hidden);
  for (const c of cards) {
    const fold = $('.fold', c);
    c.classList.toggle('foldable', many);
    c.classList.toggle('folded', many && c !== first);
    if (!fold) continue;
    fold.disabled = !many;
    if (many) fold.setAttribute('aria-expanded', String(c === first));
    else fold.removeAttribute('aria-expanded');
  }
}

// カードが出たり消えたりしたとき。開いているカードは、そのままにする
export function refold() {
  const open = $(`#tab-${here.tab} .card.foldable[data-page="${here.page}"]:not(.folded)`);
  foldCards(open?.hidden ? null : open);
}

function dressCards() {
  for (const card of $$('main .card[data-page]')) {
    const h2 = $('h2', card);
    if (card.dataset.nofold === undefined && h2.parentElement === card) {
      const fold = el('button', { type: 'button', class: 'fold', disabled: true, text: h2.textContent });
      fold.addEventListener('click', () => {
        foldCards(card.classList.contains('folded') ? card : null);
        emit('page', here);
      });
      h2.replaceChildren(fold);
    }
    const head = el('div', { class: 'card-head' });
    h2.before(head);
    head.append(h2);
    if (!$('.tip', card)) continue;
    const tips = el('button', { type: 'button', class: 'tips-button', 'aria-expanded': 'false', text: '？ 説明' });
    tips.addEventListener('click', () => {
      const on = card.classList.toggle('tips');
      tips.setAttribute('aria-expanded', String(on));
      tips.textContent = on ? '× 説明を閉じる' : '？ 説明';
      emit('page', here);
    });
    head.append(tips);
  }
}

export function initNav() {
  drawMenu();
  dressCards();
  initFind();
  $('#btnMenu').addEventListener('click', () => openMenu(!document.body.classList.contains('menu-open')));
  document.addEventListener('keydown', (e) => e.key === 'Escape' && openMenu(false));
  narrow.addEventListener('change', () => {
    foldCards();
    openMenu(false);
  });
}

const fromHash = () => location.hash.slice(1).split('/');
export function startNav(first) {
  window.addEventListener('hashchange', () => go(...fromHash()));
  if (location.hash.length > 1) go(...fromHash());
  else go(...first);
}
