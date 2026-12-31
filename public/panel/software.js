// 「配信ソフト・送り先」の画面: どのソフトを使うか(Streamlabs / OBS)、つながりの状態、シーンとマイクの選び方
import { store, on, api, act, el, $, $$, getPath, recordOnly, wording } from './core.js';

const HOW = {
  studio: '「配信中の操作」の画面で、配信の画面を開いて始めます。',
  streamlabs: 'Streamlabs を起動すると、自動でつながります。Streamlabs の「リモートコントロール」はオフのままで大丈夫です。',
  obs: 'OBS を起動すると、自動でつながります。はじめに一度だけ、下の「OBS のはじめの準備」をしてください。',
};
const NAMES = { studio: 'かんたん配信', streamlabs: 'Streamlabs', obs: 'OBS' };
const chosen = () => (Object.hasOwn(NAMES, store.settings?.broadcast?.software) ? store.settings.broadcast.software : 'streamlabs');
const nameOf = (id) => wording(NAMES[id]);

function renderState(state) {
  const sw = state.software || {};
  const s = $('#swState');
  s.className = `state-text ${sw.connected ? 'ok' : sw.error ? 'error' : 'off'}`;
  s.textContent = wording(sw.connected ? `${sw.name} ${sw.id === 'studio' ? 'の準備ができています' : 'につながっています'}` : sw.error || (sw.id === 'studio' ? '配信の画面は、まだ開いていません' : `つながっていません(${sw.name} を起動すると、自動でつながります)`));
  $('#swMicNow').textContent = sw.connected ? (sw.mic ? `今使っているマイク: ${sw.mic}` : `▲ マイクが見つかりません。上の欄で選んでください${sw.id === 'obs' ? '。一覧にもないときは、OBS の「設定」→「音声」の「マイク音声」で選びます' : ''}`) : '';
}

// 選べる名前を配信ソフトから受け取ったものに入れかえる。今の設定は、一覧になくても残す
function fillSelect(sel, names, missingNote) {
  if (document.activeElement === sel) return;
  const value = getPath(store.settings, sel.dataset.set) || '';
  const first = sel.dataset.empty ? [el('option', { value: '', text: sel.dataset.empty })] : [];
  const options = names.map((n) => el('option', { value: n, text: n }));
  if (value && !names.includes(value)) options.push(el('option', { value, text: missingNote ? `${value}(今の ${missingNote} にはありません)` : value }));
  sel.replaceChildren(...first, ...options);
  sel.value = value;
}

// 録画だけの人には、data-record の言葉を出す
const plain = new Map(); // もとの言葉
function renderWords() {
  for (const n of $$('[data-record]')) {
    const box = $('.fold', n) || n; // カードの見出しは、中がボタンになっている
    if (!plain.has(n)) plain.set(n, box.textContent);
    box.textContent = recordOnly() ? n.dataset.record : plain.get(n);
  }
}

// 選んでいる配信ソフトと、使い方の欄だけを出す
function renderChoice() {
  if (!store.settings) return;
  const id = chosen();
  const has = (list, x) => !list || list.split(' ').includes(x);
  for (const n of $$('[data-software], [data-use]')) n.hidden = !has(n.dataset.software, id) || !has(n.dataset.use, store.settings.guide.use);
  for (const b of $$('.golive .tips-button')) b.hidden = !$('.tip:not([hidden])', b.closest('.card'));
  renderWords();
  for (const n of $$('[data-software-name]')) n.textContent = nameOf(id);
  $('#swHow').textContent = wording(HOW[id]);
  const sw = store.state?.software;
  // 切りかえた直後は、前のソフトの一覧がまだ残っている
  const now = sw?.id === id ? sw : {};
  const missing = now.connected ? nameOf(id) : '';
  for (const sel of $$(`#tab-software [data-software="${id}"] select[data-names]`)) fillSelect(sel, now[sel.dataset.names] || [], missing);
}

// 作ったあとに、見つからなかったもの・大きさがわからなかったものを伝える
function sceneNote(r) {
  const name = nameOf(chosen());
  const out = [];
  if (r.missing?.length) out.push(`▲ ${name} に見つからなかったので、入れていません: ${r.missing.join('、')}`);
  if (r.unseen?.length) out.push(`▲ まだ映っていないので、仮の位置に置きました: ${r.unseen.join('、')}。起動してから「位置を合わせ直す」を押してください`);
  if (r.made) out.unshift(`● ${r.made.map((n) => `「${n}」`).join('と')}を作りました。${name} の画面で見てみてください`);
  return out.join(' / ') || '● 合わせ直しました';
}

export function initSoftware() {
  for (const [id, path, out] of [['#btnBuildScene', '/api/scene/build', '#sceneResult'], ['#btnFitScene', '/api/scene/fit', '#sceneResult'], ['#btnTrialScene', '/api/scene/trial', '#trialResult']]) {
    $(id).addEventListener('click', (e) =>
      act(e.currentTarget, async () => {
        $(out).textContent = '';
        $(out).textContent = sceneNote(await api(path, {}));
      }),
    );
  }
  on('state', (state) => {
    renderState(state);
    renderChoice();
  });
  on('settings', renderChoice);
}
