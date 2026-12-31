// ホーム: つぎの一歩・これまでの歩み・前回の配信・つながり
import { store, on, api, el, $, formatDateTime, recordOnly, wording } from './core.js';
import { go, isHidden } from './nav.js';
import { openUpload } from './videos.js';
import { scoreRows } from '../shared/kinds.js';

let data = null;

const hours = (min) => (min < 60 ? `${min} 分` : `${Math.floor(min / 60)} 時間${min % 60 ? ` ${min % 60} 分` : ''}`);
const usesTwitch = () => store.settings.broadcast.software !== 'studio' || store.settings.studio.toTwitch; // かんたん配信で、YouTube などだけに送る人には、Twitch をすすめない
const softwareReady = () => store.settings.broadcast.software === 'studio' || store.state.software.connected;

// いまの様子から、することを1つだけ選ぶ。上から順に、当てはまったもの。勝ち負けの良し悪しは言わない
function nextStep() {
  const { guide, broadcast } = store.settings;
  const { streaming, recording, platforms } = store.state;
  if (!guide.done) return { title: 'まずは、使い方を選びましょう', text: '1画面に1つずつ聞きます。選ぶだけで、要る画面がそろいます。', button: 'はじめの案内を開く', to: ['guide', 'main'] };
  if (guide.use === 'watch') {
    if (!data.reviews) return { title: '録画を1本、ふりかえってみましょう', text: '録画を選ぶと、試合ごとに分けて数えます。お金はかかりません。', button: '録画を選ぶ', to: ['analysis', 'main'] };
    return { title: 'きょうの録画も、試合ごとに分けておきましょう', text: 'あとから見返したい場面が、すぐに見つかります。', button: '録画を選ぶ', to: ['analysis', 'main'], more: ['負けた場面を見る', ['review', 'scenes']] };
  }
  if (streaming) return { title: '配信中です。楽しんで！', text: 'マイク・離席・チャットは「配信中の操作」にまとまっています。', button: '配信中の操作へ', to: ['live', 'main'] };
  if (recording) return { title: '録画しています', text: wording('止めるときも、「配信中の操作」から。'), button: wording('配信中の操作へ'), to: ['live', 'main'] };
  if (recordOnly()) return nextRecord();
  if (!softwareReady()) return { title: `${store.state.software.name} を起動しましょう`, text: 'つながると、ここから操作できるようになります。ほかのソフトなしで始めるなら「かんたん配信」も選べます。', button: '配信の用意をする', to: isHidden('live/launch') ? ['software', 'main'] : ['live', 'launch'], more: ['配信ソフトを選び直す', ['software', 'main']] };
  if (!data.recordings && !data.streams) return { title: 'はじめの一歩は、録画だけで', text: 'だれにも見られずに、映りと声を確かめられます。うまくいったら、そのまま配信へ。', button: '録画で試す', to: ['live', 'main'] };
  if (!data.streams) return { title: 'つぎは、はじめての配信です', text: '録画で試したとおりに映ります。短い時間でも、だれも来なくても、りっぱな1回目です。', button: '配信の画面へ', to: ['live', 'main'] };
  if (usesTwitch() && platforms.twitch.status === 'off') return { title: 'Twitch とつなぐと、声が届きます', text: 'コメントを画面に出したり、声で読み上げたり、フォローをお知らせしたりできます。', button: 'Twitch とつなぐ', to: ['links', 'twitch'], more: ['このまま配信する', ['live', 'main']] };
  if (guide.sf6 && data.matches && !data.reviews) return { title: '前回の試合を、見返してみませんか', text: '録画から、負けた場面を自動で探して短い動画にします。', button: '場面を探す', to: ['review', 'scenes'], more: ['今日も配信する', ['live', 'main']] };
  return { title: 'おかえりなさい。今日も始めましょう', text: broadcast.software === 'studio' ? 'ゲームを起動してから、配信の画面を開きます。' : '用意はできています。', button: '配信の画面へ', to: ['live', 'main'], more: guide.sf6 && data.matches ? ['前回をふりかえる', ['review', 'main']] : null };
}

// 録画だけの人。配信はすすめない
function nextRecord() {
  const { guide, broadcast } = store.settings;
  if (!softwareReady()) return { title: `${store.state.software.name} を起動しましょう`, text: 'つながると、録画したものを、このツールが自動で覚えます。', button: '録画の用意をする', to: isHidden('live/launch') ? ['software', 'main'] : ['live', 'launch'], more: ['録画のソフトを選び直す', ['software', 'main']] };
  if (!data.recordings) return { title: 'はじめての録画をしてみましょう', text: '10秒だけ録って、映りと声を確かめます。録ったものは、この PC の中にだけ残ります。', button: '録画の画面へ', to: ['live', 'main'] };
  const { newest: made } = data;
  if (made && !made.posted && Date.now() - Date.parse(made.at) < 86400000) return { title: '録画できました。YouTube に出してみませんか', text: 'むずかしい準備はいりません。はじめは、URL を知っている人だけが見られる形で出せます。', button: 'YouTube に投稿する', to: ['videos', 'upload'], file: made.file, more: guide.sf6 && data.matches && !data.reviews ? ['負けた場面を探す', ['review', 'scenes']] : ['もう一度録画する', ['live', 'main']] };
  if (guide.sf6 && data.matches && !data.reviews) return { title: '録った試合を、見返してみませんか', text: '録画から、負けた場面を自動で探して短い動画にします。', button: '場面を探す', to: ['review', 'scenes'], more: ['今日も録画する', ['live', 'main']] };
  return { title: 'おかえりなさい。今日も残しましょう', text: broadcast.software === 'studio' ? 'ゲームを起動してから、録画の画面を開きます。' : '用意はできています。', button: '録画の画面へ', to: ['live', 'main'], more: guide.sf6 && data.matches ? ['前回をふりかえる', ['review', 'main']] : made && !made.posted ? ['YouTube に投稿する', ['videos', 'upload']] : ['録った動画を見る', ['videos', 'shelf']] };
}

function drawNext() {
  const n = nextStep();
  $('#homeTitle').textContent = n.title;
  $('#homeText').textContent = n.text;
  $('#homeButtons').replaceChildren(
    el('button', { type: 'button', class: 'primary big-go', text: n.button, on: { click: () => (n.file ? openUpload(n.file) : go(...n.to)) } }),
    n.more && el('button', { type: 'button', class: 'ghost', text: n.more[0], on: { click: () => go(...n.more[1]) } }) || '');
}

function drawSteps() {
  const { guide } = store.settings;
  const { platforms } = store.state;
  const live = guide.use === 'stream';
  const record = recordOnly();
  const list = [
    ['使い方を選ぶ', guide.done],
    (live || record) && ['はじめての録画', data.recordings > 0 || data.streams > 0],
    live && ['はじめての配信', data.streams > 0],
    live && usesTwitch() && ['コメントが届く', platforms.twitch.status === 'ok'],
    guide.sf6 && ['試合をふりかえる', data.reviews > 0],
    !(record && !guide.sf6) && ['動画に残す', data.videos > 0],
    live && ['10回目の配信', data.streams >= 10],
    record && ['YouTube に投稿する', data.posted > 0],
    record && ['10本目の録画', data.recordings >= 10],
  ].filter(Boolean);
  const now = list.findIndex(([, ok]) => !ok);
  $('#homeSteps').replaceChildren(...list.map(([text, ok], i) => el('li', { class: ok ? 'done' : i === now ? 'now' : '' },
    el('span', { class: 'pin', 'aria-hidden': 'true', text: !ok && i === now ? '！' : '' }),
    el('span', { text }), el('span', { class: 'sr', text: ok ? '(できました)' : i === now ? '(つぎ)' : '(これから)' }))));
  const count = (n, unit, label) => el('li', {}, el('strong', {}, String(n), el('small', { text: unit })), el('span', { text: label }));
  $('#homeCounts').replaceChildren(...[
    record && count(data.recordings, '本', '録画'),
    live && count(data.streams, '回', '配信'),
    live && count(Math.round(data.minutes / 6) / 10, '時間', '配信した時間'),
    guide.sf6 && count(data.matches, '試合', '記録した試合'),
    guide.sf6 && count(data.reviews, '本', 'ふりかえった録画'),
    !(record && !guide.sf6) && count(data.videos, '本', '作った動画'),
  ].filter(Boolean));
}

function drawLast() {
  const card = $('#homeLast');
  const l = data.last;
  card.hidden = !l || store.settings.guide.use !== 'stream';
  if (card.hidden) return;
  const sf6 = store.settings.guide.sf6;
  const rows = sf6 ? scoreRows(l) : [];
  const counts = rows.filter((r) => r.wins + r.losses > 0).map((r) => `${rows.length > 1 ? `${r.name} ` : ''}○ ${r.wins} 勝 × ${r.losses} 敗`);
  $('#homeLastText').replaceChildren(
    el('p', { class: 'last-when' }, el('strong', { text: formatDateTime(l.startedAt) }), ` から ${hours(l.minutes)}`),
    el('p', { class: 'muted' }, [l.game, ...counts].filter(Boolean).join(' ・ ')));
  $('#btnHomeReview').hidden = !store.settings.guide.sf6;
}

const MARK = { ok: ['●', 'つながっています'], waiting: ['▲', '待っています'], error: ['▲', '確かめてください'], off: ['○', 'まだ'] };

function drawLinks() {
  const { broadcast, tts, analysis } = store.settings;
  const { software, platforms, tts: voice } = store.state;
  const p = (id) => platforms[id]?.status || 'off';
  const list = [
    ['software', broadcast.software === 'studio' ? wording('かんたん配信') : software.name, softwareReady() ? 'ok' : 'off', ['software', 'main'], recordOnly() ? '録画のソフト' : '配信ソフト', broadcast.software === 'studio' ? '使えます' : null],
    ['chat', 'Twitch', p('twitch'), ['links', 'twitch'], 'チャット・アラート'],
    ['videos', 'YouTube', p('youtube'), ['links', 'youtube'], recordOnly() ? '動画の投稿' : 'チャット・動画の投稿'],
    ...(store.settings.x.api ? [['links', 'X', p('x'), ['links', 'x'], '結果の投稿']] : []),
    ['bell', 'Discord', store.secrets.discordWebhookUrl ? 'ok' : 'off', ['links', 'discord'], recordOnly() ? '結果の投稿' : '配信のお知らせ', store.secrets.discordWebhookUrl ? '使えます' : null],
    ['tts', tts.engine === 'voicevox' ? 'VOICEVOX' : 'Windows の声', tts.enabled ? 'ok' : 'off', ['tts', 'voice'], '読み上げ', tts.enabled ? 'オン' : 'オフ', voice],
    ['ai', '分析の AI', p('ai'), ['links', 'ai'], store.info.ais?.[analysis.ai]?.name || '場面の相談'],
    ['phone', 'スマホ', store.info.lan ? 'ok' : 'off', ['links', 'phone'], '手元で操作', store.info.lan ? '使えます' : null],
  ].filter(([, , , to]) => !isHidden(to.join('/')) && !isHidden(to[0]));
  $('#homeLinks').replaceChildren(...list.map(([icon, name, status, to, use, word]) => {
    const [mark, text] = MARK[status] || MARK.off;
    return el('li', {}, el('button', { type: 'button', class: `link-tile ${status}`, on: { click: () => go(...to) } },
      el('span', { class: 'ic', 'data-ic': icon, 'aria-hidden': 'true' }),
      el('span', { class: 'tile-name' }, name, el('small', { text: use })),
      el('span', { class: 'tile-state' }, el('span', { class: 'm', 'aria-hidden': 'true', text: mark }), ` ${word || text}`)));
  }));
}

function draw() {
  if (!data) return;
  drawNext();
  drawSteps();
  drawLast();
  drawLinks();
}

function light() {
  const h = new Date().getHours();
  $('#homeHero').dataset.time = h >= 5 && h < 11 ? 'morning' : h >= 16 && h < 19 ? 'evening' : 'night';
}

const load = async () => {
  data = await api('/api/home');
  light();
  draw();
};

export function initHome() {
  on('page', ({ tab }) => tab === 'home' && load().catch(() => {}));
  for (const name of ['settings', 'secrets', 'state']) on(name, () => !$('#tab-home').hidden && draw());
  $('#btnHomeReview').addEventListener('click', () => go('review', 'main'));
}
