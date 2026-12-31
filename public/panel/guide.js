// はじめの案内: 使い方を選ぶと、要る画面だけを出す
import { store, on, api, act, el, $, $$, saveSettings, formatDateTime, recordOnly, wording } from './core.js';
import { go, showMenu } from './nav.js';

const STEPS = {
  stream: ['use', 'software', 'dest', 'tools', 'done'],
  record: ['use', 'software', 'tools', 'done'],
  watch: ['use', 'folder', 'tools', 'done'],
};
// 使い方ごとに、メニューから外す項目。「分類」か「分類/項目」
const HIDE = {
  watch: ['live', 'software', 'overlay', 'tts', 'links/calls', 'links/twitch', 'links/games'],
  record: ['live/alerts', 'overlay/alerts', 'tts', 'links/twitch'],
  noSf6: ['live/mr', 'review/main', 'review/matches', 'review/scenes', 'analysis', 'videos/cut', 'links/ai'],
};
const RECORD_NAMES = { use: '録画する', after: '録画のあと', live: '録画の操作', software: '録画の設定', 'software/main': '録画の設定' };
const SOFTWARE = { studio: 'かんたん配信', streamlabs: 'Streamlabs', obs: 'OBS' };

const guide = () => store.settings?.guide;
const list = () => STEPS[guide().use] || STEPS.stream;
let at = 'use';
let found = null;
let timer = null;

function hidden() {
  const g = guide();
  if (!g || g.all) return [];
  const { launch, broadcast, tts, studio } = store.settings;
  const out = g.use === 'watch' ? [...HIDE.watch] : [...(HIDE[g.use] || []), ...(g.sf6 ? [] : HIDE.noSf6)];
  if (g.use === 'record' && !g.sf6) out.push('links/x', 'links/discord'); // 知らせるのは、配信と SF6 の結果だけ
  // ゲームだけを録るなら、重ねる部品はない
  if (g.use === 'record' && broadcast.software === 'studio' && studio.recordView === 'game') out.push('overlay', 'links/calls', 'software/face');
  // 起動するソフトが1つもなければ、「まとめて起動」は出さない
  if (broadcast.software === 'studio' && !['vseeface', 'vts'].includes(launch.avatar) && !(launch.voicevox && tts.engine === 'voicevox')) out.push('live/launch');
  return out;
}

function toolRows() {
  const g = guide();
  const rows = [];
  const add = (ok, text, fix) => rows.push(el('li', { class: ok ? 'ok' : 'warn' }, el('span', { class: 'm', 'aria-hidden': 'true', text: ok ? '●' : '▲' }), el('span', { text: wording(ok || !fix ? text : `${text}。${fix}`) })));
  if (g.use !== 'watch') {
    const id = store.settings.broadcast.software;
    if (id === 'studio') add(found.software.studio, found.software.studio ? '配信の画面を開くブラウザがあります' : 'Edge も Chrome も見つかりません', 'どちらかを入れてください');
    else add(found.software[id], found.software[id] ? `${SOFTWARE[id]} があります` : `${SOFTWARE[id]} が、いつもの場所に見つかりません`, '入れてあるなら、「配信ソフト・送り先」→「まとめて起動」の「ソフトの場所」で教えてください');
  }
  if (g.use === 'watch' || g.sf6) add(found.ffmpeg.ok, found.ffmpeg.text, 'MR を読むこと・録画の分析・動画作りに使います。ほかの機能は、なくても使えます');
  return rows;
}

function folderRows() {
  const now = store.settings.analysis.recordDir;
  const rows = found.folders.map((f) => el('li', {},
    el('button', { type: 'button', class: 'small', 'aria-pressed': String(f.dir === now), text: f.dir === now ? '● 選んでいます' : 'ここを使う', 'aria-label': `${f.dir} を使う`, on: { click: (e) => act(e.currentTarget, () => saveSettings({ analysis: { recordDir: f.dir } }), { ok: 'この場所の録画を使います' }) } }),
    el('span', {}, f.dir, el('span', { class: 'hint', text: `動画 ${f.count} 本・新しいもの ${formatDateTime(new Date(f.newest).toISOString())}` }))));
  return rows.length ? rows : [el('li', { text: '「ビデオ」の中に、動画が見つかりませんでした。下に場所を入れてください。' })];
}

function render() {
  if (!guide()) return;
  showMenu(hidden(), recordOnly() ? RECORD_NAMES : guide().use === 'watch' ? { after: 'ふりかえる' } : {});
  if (!list().includes(at)) at = 'use';
  const i = list().indexOf(at);
  for (const s of $$('#guideCard [data-step]')) s.hidden = s.dataset.step !== at;
  for (const n of $$('#guideCard [data-with]')) n.hidden = n.dataset.with !== store.settings.broadcast.software;
  for (const n of $$('#guideCard [data-dest]')) n.hidden = !store.settings.studio[n.dataset.dest];
  $('#guideStep').textContent = `${i + 1} / ${list().length}`;
  $('#btnGuidePrev').hidden = i === 0;
  $('#btnGuideNext').textContent = at === 'done' ? '終わる' : '次へ ▶';
  $('#guideOwner').hidden = !guide().done;
  if (!found) return;
  for (const [id, ok] of Object.entries(found.software)) $(`#guideCard [data-found="${id}"]`).textContent = id === 'studio' ? '' : ok ? '(この PC に入っています)' : '(この PC には見つかりません)';
  $('#guideTools').replaceChildren(...toolRows());
  const { ok, installing, error } = found.ffmpeg;
  $('#guideFfmpeg').hidden = ok || !(guide().use === 'watch' || guide().sf6);
  $('#btnGuideFfmpeg').disabled = Boolean(installing);
  $('#guideFfmpegState').textContent = installing ? '▶ 入れています。数分かかります…' : error ? `▲ ${error}` : '';
  $('#guideFolders').replaceChildren(...folderRows());
}

const look = async () => {
  found = await api('/api/guide');
  render();
  clearTimeout(timer);
  if (found.ffmpeg.installing) timer = setTimeout(() => look().catch(() => {}), 3000);
};

const homeOf = () => (guide()?.use === 'watch' ? ['analysis', 'main'] : ['live', 'main']);
// 場所を決めずに開いたときの、はじめの画面。案内がまだなら案内、配信中・録画中ならその操作
export const firstPage = () => (guide() && !guide().done ? ['guide', 'main'] : store.state.streaming || store.state.recording ? ['live', 'main'] : ['home', 'main']);

export function initGuide() {
  on('settings', render);
  on('page', ({ tab }) => {
    if (tab === 'guide' && !found) look().catch(() => {});
  });
  $('#btnGuidePrev').addEventListener('click', () => {
    at = list()[list().indexOf(at) - 1];
    render();
  });
  $('#btnGuideNext').addEventListener('click', (e) => act(e.currentTarget, async () => {
    if (at !== 'done') {
      at = list()[list().indexOf(at) + 1];
      render();
      return;
    }
    await saveSettings({ guide: { done: true } }, { quiet: true });
    at = 'use';
    render();
    go(...homeOf());
  }));
  $('#btnGuideLook').addEventListener('click', (e) => act(e.currentTarget, look));
  $('#btnGuideFfmpeg').addEventListener('click', (e) => act(e.currentTarget, async () => {
    await api('/api/guide/ffmpeg', {});
    await look();
  }));
  render();
}
