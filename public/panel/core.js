// パネルの共通部品: サーバーへの問い合わせ、設定の読み書き、知らせの受け取り、小さな画面部品
import { keepFresh } from '../shared/version.js';

export const TOKEN = document.querySelector('meta[name="hub-token"]')?.content || '';

export const store = {
  settings: null,
  secrets: {},
  state: null,
  info: {}, // games, lan, port
  listeners: new Map(), // 名前 -> Set(fn)
};

export function on(name, fn) {
  if (!store.listeners.has(name)) store.listeners.set(name, new Set());
  store.listeners.get(name).add(fn);
}

export function emit(name, data) {
  for (const fn of store.listeners.get(name) || []) {
    try {
      fn(data);
    } catch (err) {
      console.error(err);
    }
  }
}

export class ApiError extends Error {}

// サーバーへの問い合わせ。失敗したらサーバーからの説明(日本語)を投げる
export async function api(path, body, { method } = {}) {
  const m = method || (body === undefined ? 'GET' : 'POST');
  const res = await fetch(path, {
    method: m,
    headers: { 'X-Hub-Token': TOKEN, ...(m === 'POST' ? { 'Content-Type': 'application/json' } : {}) },
    body: m === 'POST' ? JSON.stringify(body || {}) : undefined,
    cache: 'no-store',
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  // 画面のファイルは新しいのに、動いている本体が古いと、窓口そのものがない(理由の書かれていない 404)
  if (res.status === 404 && !data?.error) throw new ApiError('動いているこのツールが古い版のままです。いちど終わらせて、もう一度起動してください');
  if (!res.ok) throw new ApiError(data?.error || `問題が起きました(${res.status})`);
  return data;
}

// 録画だけの人には、「配信」の言葉を「録画」に置きかえて出す
export const recordOnly = () => store.settings?.guide?.use === 'record';
const WORDS = [['配信の画面', '録画の画面'], ['配信中の操作', '録画の操作'], ['「配信ソフト・送り先」', '「録画の設定」'], ['「配信」', '「録画」'], ['かんたん配信', 'かんたん録画']];
export const wording = (text) => (recordOnly() ? WORDS.reduce((t, [a, b]) => t.replaceAll(a, b), text) : text);

// ボタンを押している間は二重に押せないようにし、失敗したら知らせる
export async function act(button, fn, { ok } = {}) {
  if (button) {
    if (button.disabled) return undefined;
    button.disabled = true;
    button.classList.add('busy');
  }
  try {
    const r = await fn();
    if (ok) toast(typeof ok === 'function' ? ok(r) : ok);
    return r;
  } catch (err) {
    toast(err.message || String(err), 'error');
    return undefined;
  } finally {
    if (button) {
      button.disabled = false;
      button.classList.remove('busy');
    }
  }
}

// 要素を作る。文字は必ず textContent で入れる(人が書いた文を HTML として読まない)
export function svg(tag, attrs = {}, ...kids) {
  const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  n.append(...kids.filter((k) => k !== null));
  return n;
}

export function el(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'text') e.textContent = v;
    else if (k === 'class') e.className = v;
    else if (k === 'on') for (const [ev, fn] of Object.entries(v)) e.addEventListener(ev, fn);
    else if (k === 'dataset') Object.assign(e.dataset, v);
    else if (k in e && typeof v !== 'string') e[k] = v;
    else e.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return e;
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function toast(message, kind = 'ok', ms = kind === 'error' ? 7000 : 2600) {
  const box = $('#toasts');
  const t = el('div', { class: `toast ${kind}`, text: wording(message) });
  box.append(t);
  while (box.children.length > 4) box.firstChild.remove();
  setTimeout(() => t.remove(), ms);
}

// 確かめる小窓。はい なら true
// noLabel は、しないほうのボタン。「止める」「消す」などとまぎれるときは、「配信を続ける」のように、押すとどうなるかを書く
export function confirmBox(message, okLabel = 'はい', noLabel = 'キャンセル') {
  const dlg = $('#confirmDialog');
  $('#confirmText').textContent = message;
  $('#confirmOk').textContent = okLabel;
  $('#confirmNo').textContent = noLabel;
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok'), { once: true });
  });
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('コピーしました');
  } catch {
    // http の LAN ではクリップボードが使えないことがある
    window.prompt('コピーしてください', text);
  }
}

export function getPath(obj, path) {
  return path.split('.').reduce((o, k) => (o === null || o === undefined ? undefined : o[k]), obj);
}

export function patchFor(path, value) {
  const keys = path.split('.');
  const root = {};
  let o = root;
  keys.forEach((k, i) => {
    if (i === keys.length - 1) o[k] = value;
    else o = o[k] = {};
  });
  return root;
}

export async function saveSettings(patch, { quiet = false } = {}) {
  const r = await api('/api/settings', { patch });
  store.settings = r.settings;
  store.secrets = r.secrets;
  emit('settings', store.settings);
  if (!quiet) toast('保存しました');
  return r;
}

// ---- data-set="tts.speed" の入力と設定を結ぶ ----
function readInput(input) {
  const type = input.dataset.type;
  if (input.type === 'checkbox') return input.checked;
  if (input.type === 'radio') return input.value;
  if (type === 'boolean') return input.value === 'true';
  if (type === 'lines') {
    return input.value
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (input.type === 'number' || input.type === 'range' || type === 'number') {
    if (input.value === '') return undefined;
    const n = Number(input.value);
    if (!Number.isFinite(n)) return undefined;
    const min = input.min !== '' ? Number(input.min) : -Infinity;
    const max = input.max !== '' ? Number(input.max) : Infinity;
    return Math.min(max, Math.max(min, n));
  }
  return input.value;
}

function writeInput(input, value) {
  if (document.activeElement === input && input.type !== 'checkbox' && input.type !== 'radio') return; // 入力中は上書きしない
  if (input.type === 'checkbox') input.checked = Boolean(value);
  else if (input.type === 'radio') input.checked = String(value) === input.value;
  else if (input.dataset.type === 'lines') input.value = Array.isArray(value) ? value.join('\n') : '';
  else if (input.tagName === 'SELECT') {
    const v = value === null || value === undefined ? '' : String(value);
    if (v && ![...input.options].some((o) => o.value === v)) input.append(el('option', { value: v, text: v }));
    input.value = v;
  } else input.value = value === null || value === undefined ? '' : String(value);
  showOutputs(input.dataset.set, value);
}

function showOutputs(path, value) {
  for (const o of $$(`output[data-show="${path}"]`)) o.textContent = typeof value === 'number' ? String(Math.round(value * 100) / 100) : String(value ?? '');
}

export function fillBoundInputs(root = document) {
  if (!store.settings) return;
  for (const input of $$('[data-set]', root)) writeInput(input, getPath(store.settings, input.dataset.set));
  // シーンの名前。前から使っている人は、作ったときの名前のまま
  for (const x of $$('[data-base]', root)) x.textContent = store.settings.broadcast.sceneBase || '配信者現る';
}

// 人が触って変えたときだけ fn を呼ぶ。
// ブラウザは、保存したパスワードの入力や前の画面の復元で、欄に別の文字を勝手に入れて change を出すことがある。
// 触っていない欄の変化は受けとらず、restore で元の値に戻す
export function onUserChange(input, fn, restore) {
  let touched = false;
  for (const ev of ['focus', 'pointerdown', 'click', 'keydown']) input.addEventListener(ev, () => (touched = true));
  input.addEventListener('blur', () => (touched = false));
  input.addEventListener('change', () => (touched || document.activeElement === input ? fn() : restore()));
}

export function bindSettings(root = document) {
  for (const input of $$('[data-set]', root)) {
    if (input.dataset.bound) continue;
    input.dataset.bound = '1';
    const path = input.dataset.set;
    if (input.type === 'range') input.addEventListener('input', () => showOutputs(path, readInput(input)));
    onUserChange(input, async () => {
      if (input.type === 'radio' && !input.checked) return;
      const value = readInput(input);
      if (value === undefined) {
        toast('数を入れてください', 'error');
        writeInput(input, getPath(store.settings, path));
        return;
      }
      try {
        await saveSettings(patchFor(path, value), { quiet: input.type === 'range' || input.type === 'checkbox' || input.type === 'radio' });
      } catch (err) {
        toast(err.message, 'error');
        writeInput(input, getPath(store.settings, path));
      }
    }, fillBoundInputs);
  }
}

// ---- 鍵(パスワードなど)の入力欄 ----
export function bindSecrets(root = document) {
  for (const row of $$('[data-secret]', root)) {
    const key = row.dataset.secret;
    const input = $('input', row);
    const button = $('button', row);
    const save = () =>
      act(
        button,
        async () => {
          const r = await api('/api/secret', { key, value: input.value });
          store.secrets = r.secrets;
          input.value = '';
          emit('secrets', store.secrets);
          return r;
        },
        { ok: input.value ? '保存しました' : '消しました' },
      );
    button.addEventListener('click', save);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') save();
    });
  }
}

export function showSecrets() {
  for (const row of $$('[data-secret]')) {
    const set = Boolean(store.secrets[row.dataset.secret]);
    const s = $('.secret-state', row);
    s.className = `secret-state ${set ? 'set' : 'unset'}`;
    s.textContent = set ? '入っています' : 'まだ入っていません';
    $('input', row).placeholder = set ? '変えるときだけ入れる(空で保存すると消えます)' : '';
  }
}

// ---- サーバーからの知らせ(SSE) ----
export function connectEvents(topics) {
  const url = `/events?topics=${encodeURIComponent(topics.join(','))}&k=${encodeURIComponent(TOKEN)}`;
  const es = new EventSource(url);
  for (const t of topics.concat(['chat-history'])) {
    es.addEventListener(t, (ev) => {
      let data;
      try {
        data = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (t === 'state' && keepFresh(data.version)) return;
      emit(`ev:${t}`, data);
    });
  }
  es.addEventListener('open', () => emit('connection', true));
  es.addEventListener('error', () => emit('connection', false));
  return es;
}

export function formatDuration(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}

export function formatDateTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const w = '日月火水木金土'[d.getDay()];
  return `${d.getMonth() + 1}/${d.getDate()}(${w}) ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function formatBytes(n) {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${Math.round(n / 1024 ** 2)} MB`;
  return `${Math.round(n / 1024)} KB`;
}

export const PLATFORM_LABEL = { twitch: 'Twitch', youtube: 'YouTube', x: 'X' };

export function platformBadge(p) {
  return el('span', { class: `pf ${p}`, text: PLATFORM_LABEL[p] || p });
}

export function debounce(fn, ms) {
  let t = null;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}
