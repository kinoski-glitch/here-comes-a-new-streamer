// 「録画の分析」の画面: 録画を選んで分析、結果を見る、X と Discord に投稿
import { store, on, api, act, el, $, $$, toast, confirmBox, formatDateTime, formatBytes, formatDuration, debounce } from './core.js';
import { drawResultCard } from './card.js';
import { initPatterns, loadPatterns } from './patterns.js';
import { isFreeKey, setPaidLabel, yenText } from './paid.js';
import { aiNow, hasAiKey, modelNow } from './ai.js';
import { current as currentPage, enablePage, go } from './nav.js';
import { initOpenX } from './review.js';
import { KIND_NAME } from '../shared/kinds.js';

let current = null; // 開いている分析結果
let recordings = [];

const RESULT_WORD = { win: '○ 勝ち', lose: '× 負け', draw: '△ 引き分け', unknown: '? わからない' };

function readyText() {
  const p = $('#analysisReady');
  const { name } = aiNow();
  if (!hasAiKey()) {
    p.className = 'state-text off';
    p.textContent = `${name} の API キーが入っていません(「録画の分析」→「分析の AI」で入れます)`;
  } else {
    p.className = 'state-text ok';
    p.textContent = `${name} の API キーが入っています(モデル: ${modelNow()})`;
  }
}

async function loadRecordings(button) {
  const r = await act(button, () => api('/api/analysis/recordings'));
  if (!r) return;
  recordings = r.recordings;
  const sel = $('#recordingSelect');
  const keep = sel.value;
  sel.textContent = '';
  for (const rec of recordings) {
    sel.append(el('option', { value: rec.file, text: `${formatDateTime(rec.mtime)}  ${rec.name}(${formatBytes(rec.size)})` }));
  }
  if (!recordings.length) sel.append(el('option', { value: '', text: '録画が見つかりません(配信ソフトで、配信と一緒に録画してください)' }));
  if (keep && recordings.some((x) => x.file === keep)) sel.value = keep;
  showJob(r.job ? { ...r.job, running: true } : r.stopped ? { error: r.stopped } : null);
  estimate();
}

const priceNote = (p) => `${p.checked} に確かめた料金表と、1ドル${p.yenPerDollar}円での計算です。答えの長さは見こみなので、実際の料金は前後します。`;

// このツールを開き直す前は、画面だけ新しくて本体が古い。古いやり方で送ってしまわないように止める
const NEED_RESTART = '▲ 分析の作りが新しくなりました。このツールを開き直すと使えます。';

// 何試合を送るか。録画をまだ読んでいないときは、見こみ
function planText(e) {
  const what = e.scope === 'lost' ? '負けた試合だけ、' : '';
  const kept = e.kept ? `(前に答えの来た ${e.kept} 試合は送り直しません)` : '';
  if (e.read) return `${e.total} 試合のうち、${what}${e.send} 試合・合わせて ${e.sees === 'images' ? `写真 ${e.events} 組` : formatDuration(e.seconds * 1000)} を ${e.model} に送ります${kept}。`;
  return `まだこの録画を読んでいないので、見こみです(${what}約 ${e.send} 試合を ${e.model} に送る計算)。`;
}

let estimateNo = 0; // 選び直したあとに、前の録画の返事が届いても出さない
const estimate = debounce(async () => {
  const no = ++estimateNo;
  const file = $('#recordingSelect').value;
  const out = $('#estimateOut');
  out.textContent = '';
  setPaidLabel($('#btnAnalyze'), '分析を始める');
  if (!file) return;
  try {
    const e = await api('/api/analysis/estimate', { file });
    if (no !== estimateNo) return;
    setPaidLabel($('#btnAnalyze'), e.price && !isFreeKey() ? `分析を始める(${yenText(e.price.yen)})` : '分析を始める');
    if (e.read === undefined) return void (out.textContent = NEED_RESTART);
    const link = el('a', { href: aiNow().priceUrl, target: '_blank', rel: 'noopener noreferrer', text: `${aiNow().name} の料金表` });
    out.append(
      el('strong', { class: 'estimate-yen', text: e.price ? `${isFreeKey() ? '無料枠のキーなら0円。有料枠のキーだったとき' : '料金のめやす'}: ${yenText(e.price.yen)}` : '▲ このモデルの料金はわかりません' }),
      e.price ? `(${e.sees === 'images' ? '写真' : '動画'}を渡す分 ${yenText(e.price.videoYen)}+答えの分)` : '',
      el('br'),
      `${planText(e)} `,
      ...(e.price ? [priceNote(e.price), link] : [link, 'で確かめるか、「AI のモデル」でほかのモデルを選んでください。']),
    );
  } catch (err) {
    if (no === estimateNo) out.textContent = err.message;
  }
}, 250);

let estimatedWith = '';
function settingsChanged() {
  readyText();
  const a = store.settings?.analysis || {};
  const key = [a.ai, modelNow(), a.detail, a.scope, a.keyPlan].join('/');
  $('#autoNeedRestart').hidden = a.autoMaxYen !== undefined;
  if (key !== estimatedWith && !$('#tab-analysis').hidden) estimate();
  estimatedWith = key;
}

// 始める前に、料金のめやすを見せて確かめる
async function startAnalysis(button) {
  const file = $('#recordingSelect').value;
  if (!file) return toast('録画を選んでください', 'error');
  const rec = recordings.find((x) => x.file === file);
  const e = await act(button, () => api('/api/analysis/estimate', { file }));
  if (!e) return;
  if (e.read === undefined) return toast(NEED_RESTART, 'error');
  const cost = e.price
    ? `${isFreeKey() ? '「無料枠」のキーを使う設定です。もし有料枠のキーだったときの料金のめやす' : '料金のめやす'}: ${yenText(e.price.yen)}\n${priceNote(e.price)}`
    : '▲ このモデルの料金はわかりません。料金表で確かめてから送ってください。';
  const steps = e.read ? '' : '\n\n先に録画を読んで、試合に分けます(19分の録画で1分ほどかかります)。読んでみて、めやすより2割以上高くなるときは、送らずに止めて知らせます。';
  const after = isFreeKey() ? '' : '途中でやめても、それまでに送った分の料金はかかります。';
  const message = `「${rec?.name || '録画'}」の${e.sees === 'images' ? '体力が大きく減った所の写真' : '対戦しているところ'}を、${aiNow().maker} の AI に送ります。\n${planText(e)}\n\n${cost}${steps}\n\n名前は黒くぬり、音は送りません。${after}`;
  if (!(await confirmBox(message, e.price && !isFreeKey() ? `送る(${yenText(e.price.yen)})` : '送る'))) return;
  const r = await act(button, () => api('/api/analysis/start', { file, sessionId: rec?.sessionId || null, maxYen: e.price?.yen ?? null }), { ok: '分析を始めました。長い録画は数十分かかります' });
  if (r) showJob({ running: true, ratio: 0, message: '準備しています' });
}

function showJob(job) {
  const box = $('#analysisProgress');
  const running = Boolean(job?.running);
  $('#btnAnalyze').hidden = running;
  $('#btnReadOnly').hidden = running;
  $('#btnAnalyzeCancel').hidden = !running;
  if (!job) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  $('progress', box).value = Math.max(0, Math.min(1, Number(job.ratio) || (job.done ? 1 : 0)));
  $('.msg', box).textContent = job.error ? `▲ ${job.error}` : job.message || '';
}

// 録画を試合に分けて数えるだけ。AI には送らない
async function readOnly(button) {
  const file = $('#recordingSelect').value;
  if (!file) return toast('録画を選んでください', 'error');
  const r = await act(button, () => api('/api/analysis/start', { file, readOnly: true }), { ok: '録画を読み始めました。2時間半の録画で20分ほどかかります' });
  if (r) showJob({ running: true, ratio: 0, message: '準備しています' });
}

async function loadResults() {
  try {
    const r = await api('/api/analysis/results');
    const ul = $('#resultList');
    ul.textContent = '';
    for (const it of r.results) {
      const b = el('button', { type: 'button', 'aria-current': String(current?.id === it.id) },
        el('span', { class: 'date', text: formatDateTime(it.recordedAt || it.createdAt) }),
        el('span', { text: `${it.headline || it.file}${it.old ? '(前の作り方)' : ''}` }),
        el('span', { class: 'wl-mini', text: `${it.stats?.wins ?? 0}勝${it.stats?.losses ?? 0}敗` }),
      );
      b.addEventListener('click', () => openResult(it.id));
      ul.append(el('li', {}, b));
    }
    if (!r.results.length) ul.append(el('li', { class: 'muted', text: 'まだありません' }));
  } catch (err) {
    toast(err.message, 'error');
  }
}

function stat(k, v) {
  return el('div', { class: 'stat' }, el('div', { class: 'k', text: k }), el('div', { class: 'v', text: v }));
}

function resultNotes(r) {
  if (!r.version) return '▲ 前の作り方の結果です。勝敗・試合の数・相手のキャラは AI の読み取りなので、まちがっていることがあります。';
  const out = ['勝敗・相手・MR は録画から読んだ記録です。▲ 課題と良かった点は AI の見立てで、まちがうことがあります。録画のその時刻と見くらべてください。'];
  if (r.failed) out.push(`▲ ${r.failed} 試合は AI の答えがありません(${r.failedReason})。勝敗と MR は全部の試合の分が出ています。同じ設定でもう一度始めると、答えのない試合だけを送ります。`);
  if (r.dropped) out.push(`録画と合わない AI の答えを ${r.dropped} 個、使わずに捨てました。`);
  return out.join(' ');
}

const mrText = (m) => (m.mrAfter === null || m.mrAfter === undefined ? '' : `MR ${m.mrBefore ? `${m.mrBefore} → ` : ''}${m.mrAfter}${m.mrChange ? `(${m.mrChange > 0 ? '▲ +' : '▼ '}${m.mrChange})` : ''}`);

// 1試合ぶん。見出しを押すと、課題と、体力が減った所の一覧が開く
function matchView(m) {
  const head = el('summary', {},
    el('span', { class: 'mono', text: m.startLabel || '' }),
    el('span', { class: `res-${m.result}`, text: RESULT_WORD[m.result] || m.result }),
    el('span', { class: 'who', text: `対 ${m.opponentCharacter || '不明'}` }),
    m.rounds ? el('span', { class: 'mono', text: m.rounds }) : '',
    KIND_NAME[m.kind] ? el('span', { class: 'muted', text: KIND_NAME[m.kind] }) : '',
    el('span', { class: 'mono muted', text: mrText(m) }),
  );
  const box = el('details', { class: 'rv-match' }, head);
  if (m.notes) box.append(el('p', { text: m.notes }));
  if (m.ai === 'none') box.append(el('p', { class: 'muted', text: `▲ AI の答えがありません(${m.reason || '理由不明'})` }));
  if (m.ai === 'skipped') box.append(el('p', { class: 'muted', text: 'この試合は AI に見せていません' }));
  const list = (title, items, body) => {
    if (items?.length) box.append(el('h4', { text: title }), el('ul', {}, ...items.map((x) => el('li', {}, el('span', { class: 'mono', text: `${x.label} ` }), ...body(x)))));
  };
  list('課題', m.issues, (x) => [el('strong', { text: x.title }), el('span', { class: 'why', text: x.text }), x.option ? el('span', { class: 'practice', text: `別の選び方: ${x.option}` }) : '']);
  list('良かった点', m.good, (x) => [x.text]);
  list('体力が大きく減った所', m.events, (x) => [`${x.side === 'mine' ? '▼ 自分' : '▲ 相手'} ${x.before}% → ${x.after}%`, x.how ? `: ${x.how}` : '', x.seen?.length ? el('span', { class: 'why', text: `録画から: ${x.seen.join('・')}` }) : '']);
  return box;
}

async function openResult(id) {
  let r;
  try {
    r = await api(`/api/analysis/result?id=${encodeURIComponent(id)}`);
  } catch (err) {
    toast(err.message, 'error');
    return;
  }
  current = r;
  $('#resultView').hidden = false;
  $('#resultPost').hidden = false;
  const s = r.stats || {};
  const sum = r.summary || {};
  $('#rvHeadline').textContent = sum.headline || '試合の振り返り';
  $('#rvMeta').textContent = `${formatDateTime(r.recordedAt || r.sessionStartedAt || r.createdAt)} に始めた${r.sessionId ? '配信' : '録画'}・長さ ${formatDuration((r.durationSec || 0) * 1000)}・モデル ${r.model || ''}${typeof r.yen === 'number' ? `・料金 約${r.yen}円(有料枠のとき。使った量から計算)` : ''}`;
  const notes = resultNotes(r);
  $('#rvNote').hidden = !notes;
  $('#rvNote').textContent = notes;
  const st = $('#rvStats');
  st.textContent = '';
  st.append(stat('勝ち', String(s.wins ?? 0)), stat('負け', String(s.losses ?? 0)), stat('勝率', s.winRate !== null && s.winRate !== undefined ? `${s.winRate}%` : '—'));
  if (s.mrDelta !== null && s.mrDelta !== undefined) st.append(stat('MR', `${s.mrDelta > 0 ? '▲ +' : s.mrDelta < 0 ? '▼ ' : '± '}${s.mrDelta}`));
  for (const o of s.otherKinds || (s.others?.total ? [s.others] : [])) st.append(stat(KIND_NAME[o.kind] || KIND_NAME.other, `${o.wins}勝${o.losses}敗`));
  if (s.practice) st.append(stat('練習(勝敗に入れません)', `${s.practice}試合`));
  if (s.unknown) st.append(stat('結果が読めなかった試合', String(s.unknown)));
  $('#rvSummary').textContent = sum.summary || '';

  const ol = $('#rvIssues');
  ol.textContent = '';
  for (const [i, it] of (sum.topIssues || []).entries()) {
    ol.append(el('li', { value: String(i + 1) }, el('strong', { text: it.title }), el('span', { class: 'why', text: it.why }), el('span', { class: 'practice', text: it.practice }), it.matches?.length ? el('span', { class: 'muted', text: `出てきた試合: ${it.matches.map((n) => `${n}試合目`).join('、')}` }) : ''));
  }
  const ul = $('#rvGood');
  ul.textContent = '';
  for (const g of sum.goodPoints || []) ul.append(el('li', { text: g }));

  const bo = $('#rvByOpp');
  bo.textContent = '';
  bo.append(el('tr', {}, el('th', { text: '相手のキャラ' }), el('th', { text: '試合' }), el('th', { text: '勝ち' }), el('th', { text: '負け' })));
  for (const o of s.byOpponent || []) bo.append(el('tr', {}, el('td', { text: o.character }), el('td', { text: String(o.total) }), el('td', { text: String(o.wins) }), el('td', { text: String(o.losses) })));
  const mt = $('#rvMatches');
  mt.textContent = '';
  for (const m of r.matches || []) mt.append(matchView(m));

  drawResultCard($('#cardCanvas'), r);
  $('#xText').value = sum.xPost || '';
  $('#discordText').value = sum.discordPost || '';
  const mode = store.settings?.x.postMode || 'quote';
  for (const radio of $$('input[name="xMode"]')) radio.checked = radio.value === mode;
  $('#archiveUrl').value = (r.posted || []).find((p) => p.archiveUrl)?.archiveUrl || '';
  renderPosted();
  modeChanged();
  loadResults();
  enablePage('analysis/result');
  enablePage('analysis/post');
  $('#rvFirst').open = true;
  if (currentPage().tab === 'analysis') go('analysis', 'result');
}

function renderPosted() {
  const ul = $('#postedList');
  ul.textContent = '';
  for (const p of current?.posted || []) {
    const where = p.to === 'x' ? `X(${{ quote: '引用', reply: '返信', plain: 'ふつう' }[p.mode] || ''})` : 'Discord';
    const li = el('li', {}, `${formatDateTime(p.at)} に ${where} へ投稿しました `);
    if (p.url && /^https:\/\/x\.com\//.test(p.url)) li.append(el('a', { href: p.url, target: '_blank', rel: 'noopener noreferrer', text: '投稿を開く' }));
    ul.append(li);
  }
}

function xMode() {
  if (!store.settings?.x.api) return 'plain';
  return $$('input[name="xMode"]').find((r) => r.checked)?.value || 'quote';
}

function modeChanged() {
  $('#archiveRow').hidden = xMode() === 'plain';
  checkX();
}

let postCost = 'X の API の料金がかかります。';
const checkX = debounce(async () => {
  const c = $('#xCounter');
  try {
    const r = await api('/api/x/check', { text: $('#xText').value, mode: xMode(), targetUrl: $('#archiveUrl').value });
    c.classList.toggle('over', r.tooLong);
    if (!store.settings.x.api) return void (c.textContent = `文字の重さ ${r.weight} / ${r.max}${r.tooLong ? ' — 長すぎます' : ''}`);
    if (r.yen === undefined) return void (c.textContent = NEED_RESTART);
    const cost = `${yenText(r.yen)}${r.hasUrl ? '(URL を含む投稿)' : ''}`;
    postCost = `料金のめやす: ${cost}\n${r.checked} に確かめた X の料金表と、1ドル${r.yenPerDollar}円での計算です。`;
    setPaidLabel($('#btnPostX'), `X に投稿する(${yenText(r.yen)})`);
    setPaidLabel($('#btnFindArchive'), `自分の投稿から探す(${yenText(r.findMaxYen)}まで)`);
    const need = r.needsTarget ? ' — 先にアーカイブの投稿 URL を入れてください' : '';
    c.textContent = `文字の重さ ${r.weight} / ${r.max}${xMode() === 'quote' ? '(引用の URL 23 を含む)' : ''}${r.tooLong ? ' — 長すぎます' : ''}・1件 ${cost}${need}`;
  } catch (err) {
    c.textContent = err.message;
  }
}, 300);

function cardPng() {
  return $('#cardCanvas').toDataURL('image/png');
}

export function initAnalysis() {
  on('tab', (name) => {
    if (name === 'analysis') {
      loadRecordings(null);
      loadResults();
      loadPatterns();
    }
  });
  on('settings', settingsChanged);
  on('secrets', readyText);
  on('ev:analysis', (job) => {
    showJob(job);
    if (job.done && job.resultId) {
      toast('分析が終わりました');
      openResult(job.resultId);
    } else if (job.done) {
      toast(job.message);
      estimate();
    }
    if (job.done) loadPatterns();
    if (job.error) toast(`分析できませんでした: ${job.error}`, 'error');
  });

  $('#btnRecRefresh').addEventListener('click', (e) => loadRecordings(e.currentTarget));
  $('#recordingSelect').addEventListener('change', estimate);
  $('#btnAnalyze').addEventListener('click', (e) => startAnalysis(e.currentTarget));
  $('#btnReadOnly').addEventListener('click', (e) => readOnly(e.currentTarget));
  initPatterns();
  $('#btnAnalyzeCancel').addEventListener('click', (e) => act(e.currentTarget, () => api('/api/analysis/cancel', {}), { ok: 'やめました' }));

  for (const r of $$('input[name="xMode"]')) r.addEventListener('change', modeChanged);
  $('#xText').addEventListener('input', checkX);
  $('#archiveUrl').addEventListener('input', checkX);

  $('#btnFindArchive').addEventListener('click', (e) =>
    act(e.currentTarget, async () => {
      const f = await api('/api/x/find-archive', { sessionId: current?.sessionId || undefined });
      $('#archiveUrl').value = f.url;
      checkX();
      return f;
    }, { ok: (f) => `見つけました: ${String(f.text || '').slice(0, 40)}` }),
  );

  $('#btnSaveEdits').addEventListener('click', (e) => {
    if (!current) return;
    act(e.currentTarget, async () => {
      current = await api('/api/analysis/edit', { id: current.id, xPost: $('#xText').value, discordPost: $('#discordText').value });
    }, { ok: '保存しました' });
  });

  initOpenX({ button: '#btnOpenX', how: '#openXHow', text: '#xText', canvas: '#cardCanvas' });
  $('#btnCardDownload').addEventListener('click', () => {
    const a = el('a', { href: cardPng(), download: `振り返り-${current?.id || 'card'}.png` });
    document.body.append(a);
    a.click();
    a.remove();
  });

  $('#btnPostX').addEventListener('click', async (e) => {
    if (!current) return;
    const mode = xMode();
    const target = $('#archiveUrl').value.trim();
    if (mode !== 'plain' && !target) return toast('アーカイブの投稿の URL を入れるか、「自分の投稿から探す」を押してください', 'error');
    const how = { quote: 'アーカイブを引用して', reply: 'アーカイブへの返信として', plain: '' }[mode];
    if (!(await confirmBox(`X に${how}投稿しますか?\n\n${postCost}\n\n${$('#xText').value}`, '投稿する'))) return;
    const btn = e.currentTarget;
    const r = await act(btn, () =>
      api('/api/x/post', {
        text: $('#xText').value,
        imageBase64: $('#xWithImage').checked ? cardPng() : null,
        mode,
        targetUrl: target,
        analysisId: current.id,
      }),
    );
    if (r) {
      toast('X に投稿しました');
      current = await api(`/api/analysis/result?id=${encodeURIComponent(current.id)}`).catch(() => current);
      renderPosted();
    }
  });

  $('#btnPostDiscord').addEventListener('click', async (e) => {
    if (!current) return;
    if (!(await confirmBox(`Discord に投稿しますか?\n\n${$('#discordText').value}`, '投稿する'))) return;
    const r = await act(e.currentTarget, () =>
      api('/api/discord/post', { text: $('#discordText').value, imageBase64: $('#dcWithImage').checked ? cardPng() : null, analysisId: current.id }),
    );
    if (r) {
      toast('Discord に投稿しました');
      current = await api(`/api/analysis/result?id=${encodeURIComponent(current.id)}`).catch(() => current);
      renderPosted();
    }
  });
}
