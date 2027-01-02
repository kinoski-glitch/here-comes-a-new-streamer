// 配信・録画を始める・止める。スマホの手元の画面と、パネルの「配信中の操作」で同じに使う。
import { store, api, act, $, el, toast, confirmBox, recordOnly, debounce } from './core.js';

// can: 押してよいか(つながっていないときなどは false)
export function renderOnair(can) {
  const s = store.state;
  $('#btnStream').hidden = recordOnly() && !s.streaming;
  one($('#btnStream'), s.streaming, '▶ 配信を始める', '■ 配信を止める', can);
  one($('#btnRecord'), s.recording, '● 録画を始める', '■ 録画を止める', can);
}

function one(b, on, start, stop, can) {
  if (b.classList.contains('busy')) return; // 押している途中は、返事が来るまでそのまま
  b.textContent = on ? stop : start;
  b.classList.toggle('stop', Boolean(on));
  b.disabled = !can;
}

// ---- 配信を始める前に、題名を見せて直してもらう ----
let box;
function makeBox() {
  const title = el('input', { type: 'text', id: 'startTitle', maxlength: '120', autocomplete: 'off', enterkeyhint: 'done' });
  const list = el('ul', { class: 'start-titles', 'aria-live': 'polite' });
  const note = el('p', { class: 'hint' });
  const dialog = el('dialog', { class: 'start-box', 'aria-labelledby': 'startHead' },
    el('form', { method: 'dialog' },
      el('h2', { id: 'startHead', text: '配信を始めますか?' }),
      el('label', { class: 'field' }, el('span', { text: '配信タイトル' }), title),
      list, note,
      el('div', { class: 'dialog-buttons' },
        el('button', { type: 'submit', value: 'cancel', text: 'キャンセル' }),
        el('button', { type: 'submit', value: 'ok', class: 'primary', text: '配信を始める' }))));
  // Enter で「キャンセル」が押されないように。題名を打ち終えただけで配信が始まらないようにもする
  title.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault();
    title.blur();
  });
  title.addEventListener('input', debounce(preview, 300));
  document.body.append(dialog);
  return { dialog, title, list, note };
}

let asked = 0;
async function preview() {
  const no = ++asked;
  const { title, list, note } = box;
  const { id, name } = store.state.software;
  const studio = id === 'studio';
  const text = title.value.trim();
  const t = await api(`/api/stream/titles?title=${encodeURIComponent(text)}`).catch(() => null);
  if (no !== asked) return; // もっとあとに打った題名の返事を待っている
  const sites = studio ? (store.settings.studio.toTwitch && t ? [{ name: 'Twitch', title: t.twitch }] : []) : t?.sites || [];
  list.textContent = '';
  if (text || studio) for (const s of sites) list.append(el('li', {}, el('strong', { text: s.name }), ` ${s.title}`));
  const what = studio ? 'すぐに、見ている人に映ります。' : `送り先は、${name} の前の設定のままです。`;
  note.textContent = !text ? `タイトルが空なので、前のタイトルで始まります。${what}` : sites.length ? what : `ここからタイトルを入れられる送り先が見つかりません。${studio ? '' : '前のタイトルで始まります。'}${what}`;
}

function askStart() {
  box ||= makeBox();
  box.title.value = $('#streamTitle')?.value || store.settings?.stream?.title || ''; // パネルでは、打ちかけのものも
  box.list.textContent = '';
  box.note.textContent = '';
  box.dialog.returnValue = '';
  box.dialog.showModal();
  preview();
  return new Promise((resolve) => {
    box.dialog.addEventListener('close', () => resolve(box.dialog.returnValue === 'ok' ? { title: box.title.value.trim() } : null), { once: true });
  });
}

// 題名を入れられなかったサイトを知らせる
export function tellTitles(titles = []) {
  for (const r of titles.filter((x) => !x.ok)) toast(`${r.name} のタイトルは、変わっていないかもしれません: ${r.error}`, 'error');
}

// 録画を始めるときのほかは、押しまちがいのないように確かめる
const ASK = {
  streamOn: askStart,
  streamOff: async () => (await confirmBox('配信を止めますか?', '配信を止める', '配信を続ける')) && {},
  recordOff: async () => (await confirmBox('録画を止めますか?', '録画を止める', '録画を続ける')) && {},
};

export function initOnair(render) {
  for (const [id, kind, key, what] of [['#btnStream', 'stream', 'streaming', '配信'], ['#btnRecord', 'record', 'recording', '録画']]) {
    $(id).addEventListener('click', async (e) => {
      const button = e.currentTarget;
      const on = !store.state[key];
      const ask = ASK[`${kind}${on ? 'On' : 'Off'}`];
      const more = ask ? await ask() : {};
      if (!more) return;
      if (Boolean(store.state[key]) === on) return; // 聞いているあいだに、PC のほうで変わった
      button.textContent = on ? '… 始めています' : '… 止めています';
      const r = await act(button, () => api(`/api/broadcast/${kind}`, { on, ...more }), { ok: `${what}を${on ? '始め' : '止め'}ました` });
      tellTitles(r?.titles);
      render();
    });
  }
}
