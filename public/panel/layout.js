// 「レイアウト」の画面: 見本の上で部品を動かして、ゲーム・ジャンル・型ごとの並びを直す
import { store, on, api, act, el, $, toast, confirmBox } from './core.js';
import { current } from './nav.js';

const SIZE = { horizontal: [1920, 1080], vertical: [1080, 1920] };
const SLOTS = ['game', 'avatar', 'heart']; // 配信ソフトが置くもの
const PARTS = ['clock', 'title', 'mr', 'viewers', 'chat', 'input', 'note', 'alerts', 'cover'];
const NAMES = { game: 'ゲーム画面', avatar: 'アバター', heart: '心拍', away: '離席の文', clock: '時計', title: '題名', mr: 'MR', viewers: '視聴者数', chat: 'チャット', input: '入力表示', note: 'ひとこと', alerts: 'アラート', cover: '隠す箱' };
// はじめて出すときの大きさ
const FIRST = { game: [1280, 720], avatar: [400, 400], heart: [176, 64], clock: [408, 100], title: [900, 80], mr: [408, 84], viewers: [244, 68], chat: [400, 420], input: [1440, 198], note: [500, 80], alerts: [960, 540], cover: [400, 120] };
const KEEP_SHAPE = new Set(['game', 'clock', 'mr', 'viewers', 'alerts']); // 形を保ったまま大きさを変えるもの
const LOOKS = { chat: ['clear', 'opacity', 'size', 'sec'], note: ['text', 'clear', 'opacity'], cover: ['text'], input: ['opacity'], alerts: ['opacity'] };
const MIN = 16; // サーバーが受け取る、いちばん小さい辺
const MAX_FRAMES = 12;
const UNDO = 100;

let doc = null; // 直しているもの: { kind, id, category, up, edited, start, now }
let saved = ''; // 保存してある並び(くらべる用)
let past = [];
let future = [];
let display = 'horizontal';
let scene = 'play';
let picked = 'game';
let scale = 0.3;
const lastPlace = new Map(); // しまったものを、もう一度出すときの場所

const copy = (v) => JSON.parse(JSON.stringify(v));
const stamp = () => JSON.stringify([doc.up, doc.now]);
const dirty = () => Boolean(doc) && stamp() !== saved;
const view = (from = doc.now) => (scene === 'afk' ? from[display].afk : from[display]);
const isFrame = (k) => k.startsWith('frame');
const nameOf = (k) => (isFrame(k) ? `枠 ${Number(k.slice(5)) + 1}` : NAMES[k]);
const keys = () => (scene === 'afk' ? ['away', ...PARTS] : [...SLOTS, ...PARTS]);

function rectOf(k, v = view()) {
  if (isFrame(k)) return v.frames[Number(k.slice(5))] || null;
  return (PARTS.includes(k) ? v.parts[k] : v[k]) || null;
}
function setRect(k, r) {
  const v = view();
  if (isFrame(k)) v.frames[Number(k.slice(5))] = r;
  else if (!PARTS.includes(k)) v[k] = r;
  else if (r) v.parts[k] = r;
  else delete v.parts[k];
}
const shown = () => [...view().frames.map((_, i) => `frame${i}`), ...keys()].filter((k) => rectOf(k));

// ---- 覚えて、元に戻す ----
function change(fn) {
  const before = stamp();
  fn();
  if (stamp() !== before) remember(before);
  draw();
}
function remember(before) {
  past = [...past, { text: before, start: doc.start }].slice(-UNDO);
  future = [];
}
function step(from, to) {
  const s = from.pop();
  if (!s) return;
  to.push({ text: stamp(), start: doc.start });
  [doc.up, doc.now] = JSON.parse(s.text);
  doc.start = s.start;
  draw();
}
const undo = () => step(past, future);
const redo = () => step(future, past);

// ---- 見本 ----
const frameSrc = () => `/overlay/stage.html?layer=sample&edit=1${display === 'vertical' ? '&display=vertical' : ''}${scene === 'afk' ? '&scene=afk' : ''}`;

function showStage() {
  const stage = $('#layoutFrame').contentWindow?.overlayStage;
  if (stage && doc) stage.show(copy(doc.now[display]), { name: doc.name, genre: doc.kind === 'genre' ? doc.id : doc.up });
}

function fit() {
  const room = $('#layoutView').clientWidth;
  if (!room) return;
  const [w, h] = SIZE[display];
  // 見本の下に、状態とボタンの分を残す
  const top = $('#layoutView').getBoundingClientRect().top + window.scrollY;
  scale = Math.min(room / w, Math.max(240, window.innerHeight - top - 130) / h);
  for (const node of [$('#layoutBox'), $('#layoutFrame')]) {
    node.style.width = `${Math.round(w * scale)}px`;
    node.style.height = `${Math.round(h * scale)}px`;
  }
  place();
}

const px = (n) => `${n * scale}px`;
function putBox(node, r) {
  Object.assign(node.style, { left: px(r[0]), top: px(r[1]), width: px(r[2]), height: px(r[3]) });
}
// 箱の場所だけを合わせる(動かしているあいだは、これだけ)
function place() {
  if (!doc) return;
  for (const node of $('#layoutHandles').querySelectorAll('[data-key]')) putBox(node, rectOf(node.dataset.key));
  const r = rectOf(picked);
  if (r) ['X', 'Y', 'W', 'H'].forEach((n, i) => {
    const input = $(`#layout${n}`);
    if (document.activeElement !== input) input.value = r[i];
  });
  showStage();
}

// ---- 吸いつく線 ----
function lines(axis, but) {
  const size = SIZE[display][axis];
  const out = [0, size / 2, size];
  for (const k of shown()) {
    if (k === but) continue;
    const r = rectOf(k);
    out.push(r[axis], r[axis] + r[axis + 2]);
  }
  return out;
}
// points(いまの端や真ん中)のどれかが線に近ければ、その線までのずれを返す
function pull(points, targets) {
  let best = null;
  for (const p of points) for (const t of targets) {
    const d = t - p;
    if (Math.abs(d) <= 7 / scale && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, t };
  }
  return best;
}
function guide(axis, at) {
  const node = $(axis ? '#layoutGuideY' : '#layoutGuideX');
  node.hidden = at === null;
  if (at !== null) node.style[axis ? 'top' : 'left'] = px(at);
}

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
function moved(r, dx, dy, snap) {
  const out = [r[0] + dx, r[1] + dy, r[2], r[3]];
  for (const a of [0, 1]) {
    const hit = snap ? pull([out[a], out[a] + r[a + 2] / 2, out[a] + r[a + 2]], lines(a, picked)) : null;
    out[a] = clamp(Math.round(out[a] + (hit?.d || 0)), 0, SIZE[display][a] - r[a + 2]);
    guide(a, hit ? hit.t : null);
  }
  return out;
}
function resized(r, w, h, snap) {
  const [W, H] = SIZE[display];
  let size = [w, h];
  for (const a of [0, 1]) {
    const hit = snap ? pull([r[a] + size[a]], lines(a, picked)) : null;
    size[a] += hit?.d || 0;
    guide(a, hit ? hit.t : null);
  }
  if ($('#layoutKeep').checked) {
    const shape = r[2] / r[3];
    const wide = clamp(Math.abs(size[0] - r[2]) >= Math.abs(size[1] - r[3]) * shape ? size[0] : size[1] * shape, MIN * Math.max(1, shape), Math.min(W - r[0], (H - r[1]) * shape));
    size = [wide, wide / shape];
  }
  return [r[0], r[1], clamp(Math.round(size[0]), MIN, W - r[0]), clamp(Math.round(size[1]), MIN, H - r[1])];
}

// ---- つかんで動かす ----
// 重なっている所では、小さいものを選ぶ。同じ大きさなら、いま選んでいるもの
function hit(x, y) {
  const area = (k) => rectOf(k)[2] * rectOf(k)[3];
  const under = shown().filter((k) => {
    const [l, t, w, h] = rectOf(k);
    return x >= l && y >= t && x < l + w && y < t + h;
  });
  const least = Math.min(...under.map(area));
  const top = under.filter((k) => area(k) === least);
  return top.includes(picked) ? picked : top.find((k) => k !== 'alerts') || top[0];
}

function grab(ev) {
  if (!doc || ev.button > 0) return;
  const box = $('#layoutHandles').getBoundingClientRect();
  const at = (e) => [(e.clientX - box.left) / scale, (e.clientY - box.top) / scale];
  const from = at(ev);
  const grip = Boolean(ev.target.closest('.layout-grip'));
  const k = grip ? picked : hit(...from);
  if (!k) return;
  ev.preventDefault();
  $('#layoutHandles').focus({ preventScroll: true });
  if (k !== picked) pick(k);
  const before = stamp();
  const r = [...rectOf(k)];
  const node = $('#layoutHandles');
  node.setPointerCapture(ev.pointerId);
  const move = (e) => {
    const [dx, dy] = at(e).map((v, i) => v - from[i]);
    if (Math.hypot(dx, dy) * scale < 3 && stamp() === before) return; // 押しただけで、ずれないように
    setRect(k, grip ? resized(r, r[2] + dx, r[3] + dy, !e.altKey) : moved(r, dx, dy, !e.altKey));
    place();
  };
  const end = () => {
    node.removeEventListener('pointermove', move);
    for (const t of ['pointerup', 'pointercancel']) node.removeEventListener(t, end);
    guide(0, null);
    guide(1, null);
    if (stamp() !== before) remember(before);
    draw();
  };
  node.addEventListener('pointermove', move);
  for (const t of ['pointerup', 'pointercancel']) node.addEventListener(t, end);
}

const nudge = (dx, dy) => rectOf(picked) && change(() => setRect(picked, moved(rectOf(picked), dx, dy, false)));
const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
function onKey(ev) {
  if (!doc) return;
  if (ev.ctrlKey && !ev.target.matches('input:not([type="checkbox"])') && ['z', 'y'].includes(ev.key.toLowerCase())) {
    ev.preventDefault();
    if (ev.key.toLowerCase() === 'y' || ev.shiftKey) redo();
    else undo();
  }
  const a = ev.target.closest('#layoutHandles, .layout-list') && ARROWS[ev.key];
  if (!a) return;
  ev.preventDefault();
  nudge(...a.map((v) => v * (ev.shiftKey ? 10 : 1)));
}

// ---- 部品の一覧と、選んだものの設定 ----
function pick(k) {
  picked = k;
  $('#layoutKeep').checked = KEEP_SHAPE.has(k);
  draw();
}

function toggle(k, show) {
  const id = [display, scene, k].join();
  change(() => {
    if (!show) {
      lastPlace.set(id, rectOf(k));
      setRect(k, null);
      return;
    }
    const [W, H] = SIZE[display];
    const [w, h] = FIRST[k];
    const s = Math.min(1, (W - 40) / w);
    const size = [Math.round(w * s), Math.round(h * s)];
    setRect(k, lastPlace.get(id) || copy(rectOf(k, view(doc.start))) || [Math.round((W - size[0]) / 2), Math.round((H - size[1]) / 2), ...size]);
  });
  pick(k);
}

function setLook(field, value) {
  change(() => {
    const look = (view().look[picked] ??= {});
    if (value === null) delete look[field];
    else look[field] = value;
    if (!Object.keys(look).length) delete view().look[picked];
  });
}

function lookFields() {
  const now = view().look[picked] || {};
  const number = (field, label, min, max, hint) => el('label', {}, el('span', { text: label }),
    el('input', { type: 'number', min, max, value: now[field] ?? '', placeholder: hint, 'data-look': field, on: { change: (e) => setLook(field, e.target.value === '' ? null : clamp(Math.round(Number(e.target.value)) || min, min, max)) } }));
  const make = {
    clear: () => el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: Boolean(now.clear), 'data-look': 'clear', on: { change: (e) => setLook('clear', e.target.checked || null) } }), '下地を透明にする'),
    opacity: () => number('opacity', '濃さ(%)', 10, 100, '100'),
    size: () => number('size', '字の大きさ', 12, 60, '設定'),
    sec: () => number('sec', '消える秒数', 0, 600, '設定'),
    text: () => el('label', { class: 'field' }, el('span', { text: '出す文(60字まで)' }), el('input', { type: 'text', maxlength: 60, autocomplete: 'off', value: now.text || '', 'data-look': 'text', on: { change: (e) => setLook('text', e.target.value.trim() || null) } })),
  };
  if (!PARTS.includes(picked) || !rectOf(picked)) return [];
  const fields = LOOKS[picked] || (picked === 'title' ? ['opacity'] : ['clear', 'opacity']);
  const numbers = fields.filter((f) => ['opacity', 'size', 'sec'].includes(f));
  return [
    ...fields.filter((f) => !numbers.includes(f)).map((f) => make[f]()),
    numbers.length ? el('div', { class: 'layout-nums three' }, numbers.map((f) => make[f]())) : null,
    picked === 'chat' ? el('p', { class: 'tip hint', text: '消える秒数の 0 は「消さない」です。空なら、「チャット・時計・離席」の設定のままにします。' }) : null,
  ].filter(Boolean);
}

function drawList() {
  const v = view();
  const row = (k, always) => {
    const have = Boolean(rectOf(k));
    return el('li', {},
      el('input', { type: 'checkbox', checked: have, disabled: always, 'aria-label': `${nameOf(k)}を出す`, on: { change: (e) => (isFrame(k) ? removeFrame(k) : toggle(k, e.target.checked)) } }),
      el('button', { type: 'button', class: 'small', 'aria-pressed': String(k === picked), 'data-pick': k, disabled: !have, text: nameOf(k), on: { click: () => pick(k) } }));
  };
  $('#layoutList').replaceChildren(...keys().map((k) => row(k, k === 'away')), ...v.frames.map((_, i) => row(`frame${i}`)));
  $('#btnLayoutFrame').disabled = v.frames.length >= MAX_FRAMES;
}

function removeFrame(k) {
  if (isFrame(picked)) picked = scene === 'afk' ? 'away' : 'chat';
  change(() => view().frames.splice(Number(k.slice(5)), 1));
}

// ---- 重なりの知らせ ----
function overlaps() {
  const list = shown().filter((k) => !isFrame(k) && !['game', 'alerts', 'cover'].includes(k));
  const out = [];
  list.forEach((a, i) => list.slice(i + 1).forEach((b) => {
    const [p, q] = [rectOf(a), rectOf(b)];
    if (p[0] < q[0] + q[2] && q[0] < p[0] + p[2] && p[1] < q[1] + q[3] && q[1] < p[1] + p[3]) out.push(`${nameOf(a)}と${nameOf(b)}`);
  }));
  return out;
}

function draw() {
  if (!doc) return;
  if (!rectOf(picked)) {
    picked = shown().find((k) => !isFrame(k)) || shown()[0] || picked;
    $('#layoutKeep').checked = KEEP_SHAPE.has(picked);
  }
  const focus = document.activeElement?.dataset?.pick; // 描き直しても、矢印キーを続けて使えるように
  drawList();
  if (focus) $(`#layoutList [data-pick="${picked}"]`)?.focus();
  $('#layoutHandles').replaceChildren(
    ...shown().map((k) => el('div', { class: `layout-item${k === picked ? ' on' : ''}${isFrame(k) ? ' frame' : ''}`, 'data-key': k }, el('span', { text: nameOf(k) }), k === picked ? el('i', { class: 'layout-grip' }) : null)),
  );
  $('#layoutPicked').textContent = nameOf(picked);
  $('#layoutLook').replaceChildren(...lookFields());
  $('#layoutUp').value = doc.up || '';
  const hits = overlaps();
  $('#layoutState').textContent = [dirty() ? '● まだ保存していません' : doc.edited ? '○ 直した並びを保存してあります' : '○ はじめの並びのままです', hits.length ? `▲ 重なっています: ${hits.slice(0, 3).join('、')}` : ''].filter(Boolean).join(' / ');
  $('#btnLayoutUndo').disabled = !past.length;
  $('#btnLayoutRedo').disabled = !future.length;
  $('#btnLayoutSave').disabled = !dirty();
  $('#btnLayoutReset').disabled = !doc.edited && !dirty();
  for (const [group, value] of [['display', display], ['scene', scene]]) {
    for (const b of document.querySelectorAll(`[data-layout-${group}]`)) b.setAttribute('aria-pressed', String(b.getAttribute(`data-layout-${group}`) === value));
  }
  place();
}

// ---- 読みこみと保存 ----
function open(d) {
  doc = d;
  saved = stamp();
  past = [];
  future = [];
  const kind = { genre: 'types', title: 'genres' }[d.kind];
  $('#layoutUpField').hidden = !kind;
  $('#layoutUpName').textContent = d.kind === 'genre' ? 'もとにする型' : 'ジャンル';
  $('#layoutUp').replaceChildren(...(d.kind === 'title' ? [el('option', { value: 'none', text: '(なし。枠つき)' })] : []), ...(kind ? list[kind].map((x) => el('option', { value: x.id, text: x.name })) : []));
  $('#layoutKeep').checked = KEEP_SHAPE.has(picked);
  draw();
  fit();
}

let list = { types: [], genres: [], games: [], current: null };
const valueOf = (kind, x) => JSON.stringify(kind === 'title' ? { kind, category: x.category } : { kind, id: x.id });
const target = () => JSON.parse($('#layoutTarget').value);

async function loadList(keep) {
  list = await api('/api/layouts');
  const group = (label, kind, items) => el('optgroup', { label }, items.map((x) => el('option', { value: valueOf(kind, x), text: `${x.name}${x.edited ? '(直した)' : ''}` })));
  const playing = list.games.filter((g) => g.category === list.current);
  const others = list.games.filter((g) => !playing.includes(g));
  $('#layoutTarget').replaceChildren(...(playing.length ? [group('いま遊んでいるゲーム', 'title', playing)] : []), group('ジャンル(そのジャンルのゲーム全部)', 'genre', list.genres), group('型(その型のジャンル全部)', 'type', list.types), group('ゲーム(そのゲームだけ)', 'title', others));
  if (keep) $('#layoutTarget').value = keep;
  const sel = $('#exportLayout');
  const was = sel.value;
  const some = (label, kind, items) => el('optgroup', { label }, items.map((x) => el('option', { value: JSON.stringify({ kind, id: x.id }), text: x.name })));
  const files = [...new Map(list.games.filter((g) => g.id).map((g) => [g.id, g])).values()];
  sel.replaceChildren(some('ゲーム', 'title', files), some('ジャンル', 'genre', list.genres));
  if (was) sel.value = was;
}

// ---- 配信ソフトのシーンとして書き出す ----
function exportNote(r, app) {
  const out = [`● ${[r.made.length && `${r.made.map((n) => `「${n}」`).join('と')}を作りました`, r.fitted.length && `${r.fitted.map((n) => `「${n}」`).join('と')}を、今の並びに合わせ直しました`].filter(Boolean).join('。')}。${app} の画面で見てみてください`];
  if (r.pick === 'game') out.push(`▲ どのゲームを映すかは、まだ決まっていません。${app} で「${r.source}」を開き、ウィンドウを選んでください`);
  if (r.pick === 'screen') out.push(`▲ ${app} で「${r.source}」を開き、どの画面を映すか選んでください`);
  if (r.missing.length) out.push(`▲ ${app} に見つからなかったので、入れていません: ${r.missing.join('、')}`);
  if (r.unseen.length) out.push(`▲ まだ映っていないので、仮の位置に置きました: ${r.unseen.join('、')}。起動してから、もう一度押してください`);
  return out;
}

async function exportScene() {
  $('#exportResult').replaceChildren();
  if (dirty()) throw new Error('レイアウトに、まだ保存していない直しがあります。先に「保存」を押すか、「元に戻す」で戻してください');
  const { kind, id } = JSON.parse($('#exportLayout').value);
  const to = $('#exportTo');
  const app = { streamlabs: 'Streamlabs', obs: 'OBS' }[to.value];
  if (kind === 'genre' && id.startsWith('screen') && !(await confirmBox('この並びは、パソコンの画面をまるごと映します。通知・メール・ストリームキーなど、その画面に出たものは全部映ります。作りますか?', '作る'))) return;
  const r = await api('/api/scene/export', { software: to.value, kind, id, afk: $('#exportAfk').checked });
  $('#exportResult').replaceChildren(...exportNote(r, app).map((text) => el('p', { class: 'hint', text })));
}
const ask = (q) => api(`/api/layouts/one?${new URLSearchParams(q)}`);

let chosen = null; // いま開いている選択(やめたときに戻す)
async function choose() {
  if (dirty() && !(await confirmBox('保存していない並びは消えます。ほかのものを開きますか?', '開く'))) {
    $('#layoutTarget').value = chosen;
    return;
  }
  const d = await ask(target());
  chosen = $('#layoutTarget').value;
  open(d);
}

async function changeUp() {
  const up = $('#layoutUp').value;
  const d = await ask({ ...target(), up });
  change(() => {
    doc.up = up;
    doc.now = d.now;
  });
  doc.start = d.start;
}

async function save() {
  const d = await api('/api/layouts/save', { ...target(), up: doc.up || '', horizontal: doc.now.horizontal, vertical: doc.now.vertical });
  const [p, f] = [past, future];
  open(d);
  [past, future] = [p, f]; // 保存したあとでも、元に戻せる
  await loadList(chosen);
  draw();
}

async function reset() {
  if (!(await confirmBox(`「${doc.name}」の並びを、はじめの形に戻しますか? 直した分は、ファイルを1つだけ控えに残します。`, '戻す'))) return;
  if (doc.edited) await api('/api/layouts/reset', { kind: doc.kind, id: doc.id });
  open(await ask(target()));
  await loadList(chosen);
  toast('はじめの並びに戻しました');
}

let started = false;
async function enter() {
  const here = current();
  const inside = here.tab === 'overlay' && here.page === 'layout';
  const frame = $('#layoutFrame');
  // 見ていないあいだは、見本を止める(知らせのつなぎを使いつづけないように)
  if (!inside) return frame.removeAttribute('src');
  if (!frame.hasAttribute('src')) frame.setAttribute('src', frameSrc());
  if (!started) {
    started = true;
    try {
      await loadList();
      await choose();
    } catch (err) {
      started = false;
      toast(err.message, 'error');
    }
  }
  fit();
}

export function initLayout() {
  $('#btnExport').addEventListener('click', (e) => act(e.currentTarget, exportScene));
  let guessed = false;
  on('settings', () => { // いつもの配信ソフトを、はじめに選んでおく
    if (!guessed && store.settings?.broadcast?.software === 'obs') $('#exportTo').value = 'obs';
    guessed = true;
  });
  const fail = (fn) => () => fn().catch((err) => toast(err.message, 'error'));
  $('#layoutFrame').addEventListener('load', showStage);
  $('#layoutHandles').addEventListener('pointerdown', grab);
  $('#layoutCard').addEventListener('keydown', onKey);
  $('#layoutTarget').addEventListener('change', fail(choose));
  $('#layoutUp').addEventListener('change', fail(changeUp));
  for (const b of document.querySelectorAll('[data-layout-display], [data-layout-scene]')) {
    b.addEventListener('click', () => {
      display = b.getAttribute('data-layout-display') || display;
      scene = b.getAttribute('data-layout-scene') || scene;
      $('#layoutFrame').setAttribute('src', frameSrc());
      draw();
      fit();
    });
  }
  ['X', 'Y', 'W', 'H'].forEach((n, i) => $(`#layout${n}`).addEventListener('change', (e) => {
    const r = rectOf(picked);
    const v = Math.round(Number(e.target.value));
    if (!doc || !r || e.target.value === '' || !Number.isFinite(v)) return draw();
    e.target.blur();
    change(() => setRect(picked, i < 2 ? moved(r, i ? 0 : v - r[0], i ? v - r[1] : 0, false) : resized(r, i === 2 ? v : r[2], i === 3 ? v : r[3], false)));
  }));
  for (const b of document.querySelectorAll('[data-nudge]')) b.addEventListener('click', () => doc && nudge(...b.dataset.nudge.split(',').map((v) => Number(v) * 10)));
  $('#btnLayoutHome').addEventListener('click', () => doc && change(() => {
    const r = rectOf(picked, view(doc.start));
    if (r) setRect(picked, copy(r));
  }));
  $('#btnLayoutFrame').addEventListener('click', () => {
    if (!doc) return;
    const [W, H] = SIZE[display];
    change(() => view().frames.push([W / 2 - 200, H / 2 - 100, 400, 200]));
    pick(`frame${view().frames.length - 1}`);
  });
  $('#btnLayoutUndo').addEventListener('click', undo);
  $('#btnLayoutRedo').addEventListener('click', redo);
  $('#btnLayoutSave').addEventListener('click', (e) => act(e.currentTarget, save, { ok: '保存しました' }).then(draw));
  $('#btnLayoutReset').addEventListener('click', (e) => act(e.currentTarget, reset).then(draw));
  window.addEventListener('resize', fit);
  window.addEventListener('beforeunload', (e) => dirty() && e.preventDefault());
  on('page', enter);
}
