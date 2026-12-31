// 長い一覧を、画面の高さに入る分ずつに分けて出す
import { on, el, $ } from './core.js';

const LEAST = 160; // これより低い所しか残っていないときは、この高さまでは出す(画面はスクロールになる)
const pagers = new Set();

// 見えなくなった動画は止める(音だけ残らないように)
export const pause = (box) => box.querySelectorAll('video').forEach((v) => v.pause());

class Pager {
  constructor(list, after) {
    this.list = list;
    this.page = 0;
    this.pages = [];
    this.where = el('span', { class: 'muted', 'aria-live': 'polite' });
    this.prev = el('button', { type: 'button', class: 'small', text: '◀ 前へ', on: { click: () => this.turn(-1) } });
    this.next = el('button', { type: 'button', class: 'small', text: '次へ ▶', on: { click: () => this.turn(1) } });
    this.bar = el('div', { class: 'pager', hidden: true }, this.prev, this.where, this.next);
    after.after(this.bar);
  }

  get items() {
    return [...this.list.children].filter((c) => !c.querySelector(':scope > th'));
  }

  turn(by) {
    this.page = Math.max(0, Math.min(this.pages.length - 1, this.page + by));
    this.show();
  }

  show() {
    const now = new Set(this.pages[this.page]);
    for (const i of this.items) {
      i.classList.toggle('paged-out', !now.has(i));
      if (!now.has(i)) pause(i);
    }
    this.bar.hidden = this.pages.length < 2;
    this.where.textContent = `${this.page + 1} / ${this.pages.length}`;
    this.prev.disabled = this.page === 0;
    this.next.disabled = this.page === this.pages.length - 1;
  }

  layout() {
    const { list } = this;
    for (const i of this.items) i.classList.remove('paged-out');
    const items = this.items.filter((i) => i.getClientRects().length); // 1つ開いているときの、隠れたほかの行は数えない
    if (!list.getClientRects().length || !items.length) {
      this.bar.hidden = true;
      return;
    }
    const keep = this.pages[this.page]?.find((i) => i.isConnected); // いま見ている所から離れないように
    this.bar.hidden = false;
    const box = list.getBoundingClientRect();
    const card = list.closest('.card').getBoundingClientRect();
    const barHeight = this.bar.getBoundingClientRect().height + 12;
    const rows = [];
    for (const i of items) {
      const r = i.getBoundingClientRect();
      const row = rows.at(-1);
      if (row && Math.abs(row.top - r.top) < 2) {
        row.items.push(i);
        row.bottom = Math.max(row.bottom, r.bottom);
      } else rows.push({ top: r.top, bottom: r.bottom, items: [i] });
    }
    const head = rows[0].top - box.top; // 表の見出しの分
    const room = Math.max(LEAST, window.innerHeight - (box.top + window.scrollY) - head - (card.bottom - box.bottom) - 14);
    this.pages = [];
    if (rows.at(-1).bottom - rows[0].top <= room + barHeight) this.pages.push(items);
    else {
      let start = null;
      for (const row of rows) {
        if (start === null || row.bottom - start > room) {
          this.pages.push([]);
          start = row.top;
        }
        this.pages.at(-1).push(...row.items);
      }
    }
    const kept = this.pages.findIndex((p) => p.includes(keep));
    this.page = kept >= 0 ? kept : Math.min(this.page, this.pages.length - 1);
    this.show();
  }
}

export function relayout() {
  for (const p of pagers) {
    if (p.list.isConnected) p.layout();
    else if (p.used) pagers.delete(p);
    p.used ||= p.list.isConnected;
  }
}

// list の子を1つずつの行とみなす。after は、ページ送りを置く所の1つ前(ふつうは list)
export function paged(list, after = list) {
  const p = new Pager(list, after);
  pagers.add(p);
  return list;
}

// 足した行など、見せたいもののページへ移る
export function reveal(item) {
  relayout();
  for (const p of pagers) {
    const n = p.pages.findIndex((page) => page.includes(item));
    if (n >= 0) {
      p.page = n;
      p.show();
    }
  }
}

export function initPagers() {
  for (const id of ['#reviewOpp', '#resultList', '#shelfRecordings', '#shelfEdits', '#shelfScenes', '#cutMade', '#lagList', '#overlayUrls', '#dictTable', '#gamesTable', '#videoUploads', '#rvMatches', '#rvIssues', '#mappingTable']) paged($(id));
  paged($('#reviewMatches'), $('#reviewMatches').parentElement);
  const main = $('main');
  // 一覧が変わったら、画面に描かれる前に分け直す(ちらつかない)
  new MutationObserver((list) => list.some((m) => !m.target.closest?.('.pager, .chatlist, .logs')) && relayout()).observe(main, { childList: true, subtree: true });
  for (const type of ['toggle', 'load', 'loadedmetadata']) main.addEventListener(type, relayout, true);
  window.addEventListener('resize', relayout);
  on('page', () => {
    for (const v of main.querySelectorAll('video')) if (!v.getClientRects().length) v.pause();
    relayout();
  });
}
