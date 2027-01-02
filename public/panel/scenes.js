// 「ふりかえり」の中の「負けた場面」: 録画から探す、動画を見る、AI に理由を聞く(有料なので、必ず料金を見せてから)
import { aiNow, hasAiKey, modelNow } from './ai.js';
import { store, on, api, act, el, $, toast, confirmBox, formatDateTime, formatBytes } from './core.js';
import { isFreeKey, paidButton, yenText } from './paid.js';
import { go } from './nav.js';
import { KIND_NAME } from '../shared/kinds.js';
import { paged, pause } from './pager.js';

let day = null; // 「ふりかえり」で選んでいる日
let view = null;
let urls = [];
const opened = new Map(); // 試合ごとの、開いているか閉じているか
const media = new Map(); // 場面ごとの動画の部品。答えが届いて作り直しても、見ている動画を止めない

async function blobUrl(run, scene, type) {
  const res = await fetch(`/api/scenes/media?run=${encodeURIComponent(run)}&scene=${encodeURIComponent(scene)}&type=${type}`, {
    headers: { 'X-Hub-Token': document.querySelector('meta[name="hub-token"]').content },
    cache: 'no-store',
  });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || '動画を読み込めませんでした');
  const url = URL.createObjectURL(await res.blob());
  urls.push(url);
  return url;
}

function mediaBox(run, s, { label, loop = true }) {
  const key = `${run.id}/${s.id}`;
  if (media.has(key)) return media.get(key);
  const box = el('div', { class: 'scene-media' });
  // 「動画の投稿・片づけ」の画面で片づけたあとは、画像だけが残っている
  const play = el('button', { type: 'button', 'aria-label': label, disabled: Boolean(run.cleared) }, el('span', { class: 'play', text: run.cleared ? '動画は消しました' : '▶ 見る' }));
  play.addEventListener('click', () => act(play, async () => {
    const v = el('video', { controls: true, playsinline: true, loop });
    v.src = await blobUrl(run.id, s.id, 'video');
    // 音が重ならないよう、ほかの場面は止める
    v.addEventListener('play', () => {
      for (const other of media.values()) for (const x of other.querySelectorAll('video')) if (x !== v) x.pause();
    });
    box.replaceChildren(v);
    v.play().catch(() => {}); // 自動で始められないときは、再生ボタンを押してもらう
  }));
  box.append(play);
  blobUrl(run.id, s.id, 'image').then((url) => play.prepend(el('img', { src: url, alt: '' })), () => {});
  media.set(key, box);
  return box;
}

async function ask(button, run, s) {
  if (isFreeKey()) return toast(`${view.model} は、有料枠のキーでしか使えません。有料枠のキーに替えたら、「録画の分析」の「分析の AI」で「有料枠」を選んでください`, 'error');
  const ai = aiNow();
  if (!hasAiKey()) return toast(`${ai.name} の API キーが入っていません。「録画の分析」→「分析の AI」で入れてください`, 'error');
  const seconds = Math.round((s.to - s.from) * 10) / 10;
  const ok = await confirmBox(`この場面(${seconds}秒)の${ai.sees === 'images' ? '写真(続けて撮ったもの)' : '動画'}を ${ai.maker} の AI(${view.model})に送って、やられた理由を聞きます。

${s.yen === null ? '▲ このモデルの料金はわかりません。料金表で確かめてから送ってください。' : `料金のめやす: 約${s.yen}円(いちばん多くて約${s.maxYen}円)
${view.priceChecked} に確かめた料金表と、1ドル160円での計算です。`}

名前は黒くぬってあります。音(あなたや通話の相手の声)は外して送ります。ほかに見せたくないものが映っていないか、先に動画で確かめてください。`, s.yen === null ? '送る' : `送る(約${s.yen}円)`);
  if (!ok) return undefined;
  return act(button, () => api('/api/scenes/ask', { run: run.id, scene: s.id, model: view.model }), { ok: (r) => r.yen === null ? '答えが届きました' : `答えが届きました(約${r.yen}円)` });
}

function answerPart(run, s) {
  if (s.asking) return [el('p', { class: 'scene-wait', text: '… AI に聞いています(1分ほど)' })];
  if (s.ask?.state === 'done') {
    return [
      el('p', { class: 'scene-note', text: '▲ AI の助言です。まちがうことがあります' }),
      el('p', { class: 'scene-answer', text: s.ask.text }),
      s.ask.complete ? null : el('p', { class: 'scene-note', text: '▲ 答えが長く、途中で切れています' }),
      el('p', { class: 'hint', text: s.ask.yen === null ? s.ask.model : `${s.ask.model}・約${s.ask.yen}円` }),
    ];
  }
  if (run.cleared) return [];
  const button = paidButton({ class: 'small' }, `${s.ask ? 'もう一度聞く' : '理由を聞く'}(${isFreeKey() ? '有料枠のキーが要ります'   : s.yen === null ? '料金は不明' : yenText(s.yen)})`);
  button.addEventListener('click', () => ask(button, run, s));
  return [
    s.ask ? el('p', { class: 'scene-note', text: '▲ 前に送ったとき、答えを受け取れませんでした。料金がかかっているかもしれません' }) : null,
    el('p', {}, button),
  ];
}

const kindOf = (s) => [s.biggest ? 'いちばん減った攻め' : null, s.ko ? 'KO' : null].filter(Boolean).join('・') || '最後の攻め';
const clock = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

// ラウンドの始まりから決着まで。見るためだけで、AI には送らない
function roundCard(run, r, list) {
  return el('article', { class: 'scene whole' },
    mediaBox(run, r, { label: `ラウンド${r.round}全体の動画を見る`, loop: false }),
    el('div', { class: 'scene-text' },
      el('p', { class: 'scene-title' }, el('strong', { text: `ラウンド${r.round}` }), ` 全体(${clock(r.to - r.from)})`),
      el('p', { class: 'scene-hp', text: list.map((s) => `${clock(Math.max(0, s.from - r.from))} から ${kindOf(s)}`).join('、') })));
}

function sceneCard(run, s) {
  const kind = kindOf(s);
  return el('article', { class: `scene${s.ask?.state === 'done' ? ' answered' : ''}` },
    mediaBox(run, s, { label: `ラウンド${s.round}の${kind}の動画を見る` }),
    el('div', { class: 'scene-text' },
      el('p', { class: 'scene-title' }, el('strong', { text: `ラウンド${s.round}` }), ` ${kind}`),
      el('p', { class: 'scene-hp', text: `体力 ${s.before}% → ${s.after}%(▼ ${s.lost}%)・${Math.round(s.to - s.from)}秒${s.cut ? '(長いので途中まで)' : ''}` }),
      ...answerPart(run, s),
    ));
}

// 1試合分。閉じているあいだは中身を作らない(画像を読まない)。開いているあいだは、ほかの試合を隠す(CSS)
function matchPart(run, list) {
  const key = `${run.id}/${list[0].match}`;
  const time = new Date(list[0].time).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
  const answers = list.filter((s) => s.ask?.state === 'done').length;
  const body = el('div', { class: 'scene-list' });
  const box = el('details', { class: 'scene-match', open: opened.get(key) ?? false },
    el('summary', {}, `${time} ${list[0].opp || '相手不明'}戦 × 負け(${KIND_NAME[list[0].kind] ? `${KIND_NAME[list[0].kind]}・` : ''}${list.length}場面`,
      answers > 0 && ['・', el('span', { class: 'scene-answers', text: `AI の答え ${answers}` })], ')'),
    body);
  const fill = () => {
    if (!box.open || body.children.length) return;
    for (const [round, scenes] of Map.groupBy(list, (s) => s.round)) {
      const whole = run.rounds?.find((r) => r.match === list[0].match && r.round === round);
      body.append(...[whole ? roundCard(run, whole, scenes) : null, ...scenes.map((s) => sceneCard(run, s))].filter(Boolean));
    }
    paged(body);
  };
  box.addEventListener('toggle', () => {
    opened.set(key, box.open);
    if (!box.open) pause(box);
    fill();
  });
  fill();
  return box;
}

function runPart(run, i) {
  const matches = [...Map.groupBy(run.scenes, (s) => s.match).values()].reverse(); // 新しい試合から
  const remove = el('button', { type: 'button', class: 'small', text: 'この録画の場面を消す' });
  remove.addEventListener('click', async () => {
    const asked = run.scenes.filter((s) => s.ask?.state === 'done').length;
    const ok = await confirmBox(`「${run.name}」から作った場面の動画${asked ? `と、AI の答え ${asked} 個` : ''}を消します。元の録画は消えません。`, '消す');
    if (ok) act(remove, () => api('/api/scenes/delete', { run: run.id }), { ok: '消しました' });
  });
  const list = el('div', { class: 'solo' }, ...matches.map((m) => matchPart(run, m)));
  const part = el('details', { class: 'part scene-run', name: 'run', open: i === 0 },
    el('summary', { text: `${formatDateTime(run.startedAt)} の録画(負け${run.matches.lost} / ${run.matches.total}試合)` }),
    run.scenes.length ? null : el('p', { class: 'muted', text: `${run.name}: 負けた場面はありませんでした(${run.matches.total}試合)` }),
    list,
    el('p', { class: 'scene-foot hint' }, `録画: ${run.name}(${run.matches.total}試合のうち、負け${run.matches.lost})`, remove));
  paged(list);
  return part;
}

let status = null; // 場面探しの、いまの状態
const LAST = { done: '●', skipped: '－', stopped: '■', error: '▲' };

function leftText(endsAt) {
  if (!endsAt) return '';
  const min = Math.ceil((endsAt - Date.now()) / 60000);
  if (min <= 1) return '・もうすぐ終わります';
  return `・あと約${min >= 60 ? `${Math.floor(min / 60)}時間` : ''}${min % 60 ? `${min % 60}分` : ''}`;
}

// 上の小さな表示(どのタブでも出る)と、「負けた場面」の中の状態の欄
function showStatus(st = status) {
  if (!st) return;
  status = st;
  const { job, queue, waiting, last } = st;
  const percent = job && `${Math.floor(job.ratio * 100)}%${leftText(job.endsAt)}`;
  const badge = $('#sceneBadge');
  badge.hidden = !job && !queue.length;
  badge.textContent = job ? `▶ 場面探し ${percent}` : `… 場面探し: ${waiting || 'まもなく始まります'}`;

  const box = $('#sceneStatus');
  const auto = store.settings?.coach?.auto;
  $('.now', box).textContent = job
    ? `▶ 探しています ${percent}`
    : queue.length
      ? `… 待っています。${waiting || 'まもなく始まります'}(待っている録画 ${queue.length} 本)`
      : `○ いまは動いていません。${auto ? '録画が終わって SF6 を閉じると、自動で始まります' : '自動で探す設定はオフです'}`;
  const bar = $('progress', box);
  bar.hidden = !job;
  if (job) bar.value = job.ratio;
  const note = $('.last', box);
  note.hidden = !job && !last;
  if (job) note.textContent = `${job.message}。録画: ${job.name}${job.startedAt ? `(${formatDateTime(job.startedAt)} に開始)` : ''}`;
  else if (last) note.textContent = `前回 ${formatDateTime(last.at)}: ${LAST[last.state]} ${last.message}(${last.state === 'done' ? `${Math.max(1, Math.round(last.seconds / 60))}分かかりました。` : ''}録画: ${last.name})`;
  $('#btnSceneFind').disabled = Boolean(job);
  $('#btnSceneCancel').hidden = !job;
}

async function load() {
  if (!day) return;
  try {
    const next = await api(`/api/scenes?day=${encodeURIComponent(day)}`);
    if (next.day !== day) return; // 読んでいるあいだに日を変えた
    view = next;
    showStatus(view.status);
    $('#sceneKeyHint').hidden = hasAiKey();
    $('#sceneEmpty').hidden = view.runs.length > 0;
    $('#sceneRuns').replaceChildren(...view.runs.map(runPart));
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function loadRecordings() {
  const sel = $('#sceneRecording');
  try {
    const { recordings } = await api('/api/analysis/recordings');
    const keep = sel.value;
    sel.replaceChildren(...recordings.map((r) => el('option', { value: r.file, text: `${formatDateTime(r.mtime)}  ${r.name}(${formatBytes(r.size)})` })));
    if (!recordings.length) sel.append(el('option', { value: '', text: '録画が見つかりません' }));
    if (recordings.some((r) => r.file === keep)) sel.value = keep;
  } catch (err) {
    toast(err.message, 'error');
  }
}

export function initScenes() {
  on('reviewDay', (next) => {
    if (next !== day) {
      urls.forEach((u) => URL.revokeObjectURL(u));
      urls = [];
      media.clear();
    }
    day = next;
    load();
  });
  on('ev:scenes', (m) => {
    showStatus(m);
    if (m.error) toast(m.error, 'error');
    if (m.done) toast(m.done);
    if (m.day && m.day === day) load();
  });
  // どのタブを開いていても、動いているかがわかるように
  const refresh = () => api('/api/scenes').then((v) => showStatus(v.status)).catch(() => {});
  refresh();
  on('connection', (up) => up && refresh());
  let free = isFreeKey();
  on('settings', () => {
    showStatus();
    if (free !== isFreeKey()) load(); // 「理由を聞く」の文を変える
    free = isFreeKey();
  });
  setInterval(() => status?.job && showStatus(), 20000); // 「あと約何分」を進める
  $('#sceneBadge').addEventListener('click', () => {
    go('review', 'scenes');
  });
  // AI を選び直したら、モデルと料金のめやすも出し直す
  let seen = null;
  on('settings', () => {
    const now = `${aiNow().name}/${modelNow()}`;
    if (seen !== null && seen !== now) load();
    seen = now;
    $('#sceneKeyHint').hidden = hasAiKey();
  });
  on('secrets', () => ($('#sceneKeyHint').hidden = hasAiKey()));
  $('#sceneFindBox').addEventListener('toggle', (e) => e.target.open && loadRecordings());
  $('#btnSceneFind').addEventListener('click', (e) => act(e.currentTarget, () => {
    const file = $('#sceneRecording').value;
    if (!file) throw new Error('録画を選んでください');
    return api('/api/scenes/find', { file });
  }, { ok: '探し始めました' }));
  $('#btnSceneCancel').addEventListener('click', (e) => act(e.currentTarget, () => api('/api/scenes/cancel', {})));
}
