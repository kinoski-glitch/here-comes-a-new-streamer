// 「画面の見た目」の画面: 見本、URL の一覧、アラートの文、コントローラーの形とボタンの設定
import { store, on, el, $, toast, copyText, saveSettings, confirmBox, onUserChange } from './core.js';
import { SCHEMES, LAYOUTS, DIRS, layoutId, schemeId, buttonsKey, actionsOf, wiringOf, drawing, drawDevice, readPad, pressedIndexes, activeGamepad } from '/shared/controller.js';
import { ALERT_CHOICES } from './live.js';
import { reveal } from './pager.js';

// 配信ソフトのブラウザソースに入れる URL と大きさ
const OVERLAYS = [
  { name: '背景(枠)', path: '/overlay/background.html', w: 1920, h: 1080 },
  { name: '入力表示', path: '/overlay/input.html', w: 1440, h: 198 },
  { name: '時計', path: '/overlay/clock.html', w: 408, h: 100 },
  { name: 'MR', path: '/overlay/mr.html', w: 408, h: 84 },
  { name: '視聴者数(Twitch)', path: '/overlay/viewers.html', w: 244, h: 68 },
  { name: '題名(縦画面用)', path: '/overlay/title.html', w: 1032, h: 70 },
  { name: '背景(縦画面用)', path: '/overlay/background.html?layout=vertical', w: 1080, h: 1920 },
  { name: 'チャット(Twitch)', path: '/overlay/chat.html?platforms=twitch&label=1', w: 408, h: 200 },
  { name: 'アラート', path: '/overlay/alerts.html', w: 1920, h: 1080 },
  { name: '状態表示(マイク OFF・読み上げの表記)', path: '/overlay/status.html', w: 1920, h: 1080 },
  { name: '離席画面', path: '/overlay/afk.html', w: 1920, h: 1080 },
  { name: '離席画面(縦画面用)', path: '/overlay/afk.html?layout=vertical', w: 1080, h: 1920 },
  { name: '読み上げの音', path: '/overlay/tts.html', w: 320, h: 60, noPreview: true },
  // 名前(ov-p1 など)が前とずれないよう、足すものは後ろに置く
  { name: 'チャット(YouTube)', path: '/overlay/chat.html?platforms=youtube&label=1', w: 408, h: 200 },
  { name: '視聴者数(YouTube)', path: '/overlay/viewers.html?platforms=youtube', w: 244, h: 68 },
];

// 名前(ov-p1 など)はオーバーレイごとに変える。同じ名前だと、つなげる数の上限(6本)を分けあってしまう
function base(i) {
  return `http://ov-p${i + 1}.localhost:${store.info.port || location.port || 8910}`;
}

function renderUrls() {
  const t = $('#overlayUrls');
  t.textContent = '';
  t.append(el('tr', {}, el('th', { text: '名前' }), el('th', { text: 'URL' }), el('th', { text: '幅×高さ' }), el('th', { text: '' })));
  for (const [i, o] of OVERLAYS.entries()) {
    const url = base(i) + o.path;
    t.append(el('tr', {}, el('td', { text: o.name }), el('td', { text: url }), el('td', { text: `${o.w}×${o.h}` }), el('td', {}, el('button', { type: 'button', class: 'small', text: 'コピー', on: { click: () => copyText(url) } }))));
  }
}

// ---- 見本 ----
let current = null;
function showPreview() {
  const o = OVERLAYS.find((x) => x.path === $('#previewSelect').value) || OVERLAYS[0];
  current = o;
  const box = $('#previewBox');
  const frame = $('#previewFrame');
  // 横は枠いっぱいまで、縦は画面の半分くらいまでに収める
  const room = box.parentElement.clientWidth;
  if (!room) return; // 見えていないあいだは、幅がわからない
  const scale = Math.min(2, room / o.w, Math.max(200, window.innerHeight - 200) / o.h);
  frame.width = String(o.w);
  frame.height = String(o.h);
  frame.style.transform = `scale(${scale})`;
  box.style.aspectRatio = 'auto';
  box.style.width = `${Math.round(o.w * scale)}px`;
  box.style.height = `${Math.round(o.h * scale)}px`;
  const src = o.path;
  if (frame.getAttribute('src') !== src) frame.setAttribute('src', src);
}

// ---- アラートの文 ----
function renderAlertTypes(s) {
  const box = $('#alertTypes');
  if (box.dataset.ready) {
    for (const [type, v] of Object.entries(s.alerts.types)) {
      const row = box.querySelector(`[data-type="${type}"]`);
      if (!row) continue;
      row.querySelector('input[type="checkbox"]').checked = v.enabled;
      const ti = row.querySelector('input[type="text"]');
      if (document.activeElement !== ti) ti.value = v.template;
    }
    return;
  }
  box.dataset.ready = '1';
  for (const [type, name] of ALERT_CHOICES) {
    const v = s.alerts.types[type];
    if (!v) continue;
    const cb = el('input', { type: 'checkbox', checked: v.enabled, 'aria-label': `${name} のアラートを出す` });
    const restore = () => renderAlertTypes(store.settings);
    const ti = el('input', { type: 'text', autocomplete: 'off', value: v.template, maxlength: '120', 'aria-label': `${name} の文` });
    onUserChange(cb, () => saveSettings({ alerts: { types: { [type]: { enabled: cb.checked } } } }, { quiet: true }).catch((e) => toast(e.message, 'error')), restore);
    onUserChange(ti, () => saveSettings({ alerts: { types: { [type]: { template: ti.value } } } }).catch((e) => toast(e.message, 'error')), restore);
    box.append(el('div', { class: 'row', 'data-type': type }, cb, el('span', { text: name }), ti));
  }
}

// ---- コントローラー ----
let learning = null; // 押して合わせている位置(X・Y… か、left・up…)
let lastPressed = new Set();
let padRaf = 0;
let art = null;
let show = () => {};

const row = (place) => document.querySelector(`#mappingTable tr[data-place="${place}"]`);
const saveController = (patch) => saveSettings({ controller: patch }, { quiet: true });
const failed = (e) => toast(e.message, 'error');

function chooseAction(place, key) {
  const c = store.settings.controller;
  saveController({ buttons: { ...(c.buttons || {}), [buttonsKey(c)]: { ...actionsOf(c), [place]: key } } }).catch(failed);
}

// place を番号 index のボタンに合わせる。ほかの位置がその番号だったら、番号を入れかえる
function learn(place, index) {
  const c = store.settings.controller;
  const now = wiringOf(c);
  const next = { ...now, [place]: index };
  for (const [k, v] of Object.entries(now)) if (v === index && k !== place) next[k] = DIRS[k] ? null : now[place];
  const name = LAYOUTS[layoutId(c)].names[place] || DIRS[place];
  saveController({ wiring: { ...(c.wiring || {}), [layoutId(c)]: next } }).then(() => toast(`「${name}」を、今押したボタンに合わせました`)).catch(failed);
}

function renderMapping(s) {
  const c = s.controller;
  const { names, buttons } = LAYOUTS[layoutId(c)];
  const { actions } = SCHEMES[schemeId(c)];
  const [chosen, wiring] = [actionsOf(c), wiringOf(c)];
  art = drawing(c);
  show = drawDevice($('#padDevice'), art, {
    onPick: (place) => {
      reveal(row(place));
      row(place)?.querySelector('select')?.focus();
    },
  });
  const line = (place, name, what) => el('tr', { 'data-place': place, class: learning === place ? 'learning' : '' },
    el('td', { text: name }),
    el('td', {}, what),
    el('td', {}, el('button', {
      type: 'button',
      class: 'small',
      'aria-label': `${name}を押して合わせる`,
      text: learning === place ? '押してください…(やめる)' : '押して合わせる',
      on: {
        click: () => {
          learning = learning === place ? null : place;
          lastPressed = new Set(pressedIndexes(activeGamepad()));
          renderMapping(store.settings);
        },
      },
    })),
  );
  const t = $('#mappingTable');
  const focused = t.contains(document.activeElement) ? document.activeElement.closest('tr')?.dataset.place : null;
  t.textContent = '';
  t.append(el('tr', {}, el('th', { text: '位置' }), el('th', { text: '技' }), el('th', { text: '' })));
  for (const place of Object.keys(buttons)) {
    const sel = el('select', { 'aria-label': `${names[place]}の技` }, el('option', { value: '', text: 'なし' }));
    for (const a of actions) sel.append(el('option', { value: a.key, text: a.name === a.label ? a.name : `${a.name}(${a.label})` }));
    sel.value = chosen[place];
    onUserChange(sel, () => chooseAction(place, sel.value), () => (sel.value = chosen[place]));
    t.append(line(place, names[place], sel));
  }
  for (const [dir, arrow] of Object.entries(DIRS)) t.append(line(dir, `方向 ${arrow}`, el('span', { class: 'now', text: wiring[dir] === null ? '自動' : `ボタン ${wiring[dir]}` })));
  if (focused) row(focused)?.querySelector('select, button')?.focus({ preventScroll: true }); // 作り直しても、選んでいた所にいるように
}

function padLoop() {
  const gp = activeGamepad();
  const st = $('#padState');
  const text = gp ? `つながっています: ${gp.id.slice(0, 60)}` : 'コントローラーが見つかりません(つないで、ボタンを1回押してください)';
  if (st.textContent !== text) {
    st.className = `pad-state ${gp ? 'ok' : 'none'}`;
    st.textContent = text;
  }
  if (gp && art) {
    const now = new Set(pressedIndexes(gp));
    const fresh = [...now].find((i) => !lastPressed.has(i));
    lastPressed = now;
    if (learning && fresh !== undefined) {
      const place = learning;
      learning = null;
      learn(place, fresh);
    }
    const input = readPad(gp, store.settings.controller, art);
    show(input);
    for (const tr of document.querySelectorAll('#mappingTable tr[data-place]')) tr.classList.toggle('pressed', input.on.has(tr.dataset.place));
  }
  padRaf = requestAnimationFrame(padLoop);
}

export function initOverlays() {
  const sel = $('#previewSelect');
  for (const o of OVERLAYS) if (!o.noPreview) sel.append(el('option', { value: o.path, text: o.name }));
  sel.addEventListener('change', showPreview);
  $('#btnPreviewReload').addEventListener('click', () => {
    const f = $('#previewFrame');
    f.setAttribute('src', 'about:blank');
    setTimeout(() => {
      f.removeAttribute('src');
      showPreview();
    }, 50);
  });
  window.addEventListener('resize', () => current && showPreview());
  on('tab', (name) => {
    if (name === 'overlay') {
      showPreview();
      renderUrls();
      if (!padRaf) padRaf = requestAnimationFrame(padLoop);
    } else if (padRaf) {
      cancelAnimationFrame(padRaf);
      padRaf = 0;
      learning = null;
    }
  });
  on('page', ({ tab, page }) => tab === 'overlay' && page === 'preview' && showPreview());
  on('info', renderUrls);
  on('settings', (s) => {
    renderAlertTypes(s);
    renderMapping(s);
  });

  $('#btnMapReset').addEventListener('click', async () => {
    const s = store.settings;
    const c = s.controller;
    const what = `${LAYOUTS[layoutId(c)].label}・${SCHEMES[schemeId(c)].label}`;
    if (!(await confirmBox(`${what} のボタンの設定を、はじめの形に戻しますか?`, '戻す'))) return;
    saveController({ buttons: { ...(c.buttons || {}), [buttonsKey(c)]: null }, wiring: { ...(c.wiring || {}), [layoutId(c)]: null } }).catch(failed);
  });
}
