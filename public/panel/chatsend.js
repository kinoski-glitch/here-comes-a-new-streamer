// チャットの欄のまわり(パネルとスマホの手元の画面で同じもの): Twitch のチャットを打つ欄、YouTube のチャットを開くボタン、視聴者数
import { store, api, act, el, $, platformBadge } from './core.js';

const studioTo = () => (store.settings?.broadcast?.software === 'studio' ? store.settings.studio : null); // かんたん配信だけは、送り先がわかる
const usesTwitch = () => studioTo()?.toTwitch !== false;
export const usesYoutube = (state) => Boolean(studioTo()?.toYoutube || state.youtubeLive?.on);

// 視聴者数。YouTube は、配信しているときだけ並べる
export function renderViewers(box, state) {
  const sites = [usesTwitch() && 'twitch', usesYoutube(state) && 'youtube'].filter(Boolean);
  const counts = sites.map((s) => [s, state.viewers?.[s] ?? '--']);
  const now = JSON.stringify(counts);
  if (box.dataset.now === now) return;
  box.dataset.now = now;
  box.replaceChildren(...counts.map(([s, n]) => el('span', { class: 'site' }, platformBadge(s), counts.length === 1 ? ' 視聴者 ' : ' ', el('strong', { text: String(n) }), ' 人')));
}

// YouTube のチャットは、権限が強くなりすぎるので、このツールからは打てない。打つ画面を開く
let linkFor = null;
function renderYoutube(state) {
  const on = usesYoutube(state);
  $('#ytChat').hidden = !on;
  $('#ytHidden').hidden = !state.youtubeLive?.hidden;
  if (!on) return;
  const out = store.settings && state.platforms?.youtube?.status !== 'ok';
  $('#ytNote').hidden = out || !state.youtubeLive?.note || state.youtubeLive.hidden;
  $('#ytNote').textContent = `▲ ${state.youtubeLive?.note || ''}`;
  $('#ytLogin').hidden = !out;
  const key = String(Boolean(state.youtubeLive?.on));
  if (linkFor === key) return;
  linkFor = key;
  api('/api/youtube/live', {}).then((r) => {
    const link = $('#ytChatLink');
    const url = r[link.dataset.open] || '';
    if (/^https:\/\/www\.youtube\.com\//.test(url)) link.href = url;
  }).catch(() => {
    linkFor = null;
  });
}

export function renderChatSend(state) {
  $('#chatForm').hidden = state.chatSend !== 'ok' || !usesTwitch();
  $('#chatLogin').hidden = state.chatSend !== 'scope' || !usesTwitch();
  renderYoutube(state);
}

export function initChatSend() {
  const input = $('#chatText');
  // Enter でも送れるが、変換を決める Enter では送られない(フォームの送信はブラウザに任せる)
  $('#chatForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value;
    if (!text.trim()) return;
    const sent = await act($('#btnChatSend'), () => api('/api/twitch/chat', { text }));
    if (sent && input.value === text) input.value = ''; // 断られた文と、待つあいだに書き足した文は残す
  });
}
