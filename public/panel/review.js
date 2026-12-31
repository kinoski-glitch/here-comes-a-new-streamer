// 「ふりかえり」の画面: 1日の試合の記録、MR のグラフ、X の投稿画面を開く
import { on, emit, api, act, el, $, toast, debounce } from './core.js';
import { refold } from './nav.js';
import { drawMrChart } from './mrchart.js';

let view = null; // 今出している日のまとめ
let shown = false;
let edited = false; // 投稿の文を自分で直したか(試合が増えても、書きかけを消さない)

const WORD = { win: '勝ち', lose: '負け' };
const signed = (n) => (n > 0 ? `▲ +${n}` : n < 0 ? `▼ ${n}` : '± 0');
const dayLabel = (day) => {
  const [y, m, d] = day.split('-').map(Number);
  return `${m}/${d}(${'日月火水木金土'[new Date(y, m - 1, d).getDay()]})`;
};

async function load(day) {
  try {
    const next = await api(`/api/matches${day ? `?day=${encodeURIComponent(day)}` : ''}`);
    if (view?.day !== next.day) edited = false;
    view = next;
    render();
  } catch (err) {
    toast(err.message, 'error');
  }
}

const stat = (k, v) => el('div', { class: 'stat' }, el('div', { class: 'k', text: k }), el('div', { class: 'v', text: v }));

function render() {
  const { day, today, days, matches, stats } = view;
  $('#reviewTitle').textContent = day === today ? '今日のふりかえり' : `${dayLabel(day)} のふりかえり`;
  const sel = $('#reviewDay');
  sel.replaceChildren(...[...new Set([today, day, ...days])].sort().reverse().map((d) => el('option', { value: d, text: d === today ? `今日 ${dayLabel(d)}` : dayLabel(d) })));
  sel.value = day;
  emit('reviewDay', day);

  const none = !matches.length;
  $('#reviewEmpty').hidden = !none;
  for (const id of ['#reviewStats', '#reviewShare', '#reviewPostCard', '#reviewOpponents', '#reviewLog']) $(id).hidden = none;
  refold();
  if (none) return;

  const box = $('#reviewStats');
  box.replaceChildren(stat('勝敗', `${stats.wins}勝${stats.losses}敗`), stat('勝率', `${stats.winRate}%`));
  for (const c of stats.characters) {
    if (c.end === null) continue;
    box.append(stat(`${c.name || 'キャラ不明'} の MR`, `${c.end}${c.delta === null ? '' : ` ${signed(c.delta)}`}`));
    if (c.points.length > 1) box.append(stat(`${c.name || 'キャラ不明'} の最高`, String(c.peak)));
  }

  drawMrChart($('#mrChart'), view);
  if (!edited) $('#reviewPost').value = view.post;
  count();

  const row = (cells, tag = 'td') => el('tr', {}, cells.map((c) => (c instanceof Node ? c : el(tag, { text: c }))));
  $('#reviewOpp').replaceChildren(
    row(['相手', '試合', '勝ち', '負け', '勝率'], 'th'),
    ...stats.opponents.map((o) => row([o.name || '不明', String(o.total), String(o.wins), String(o.losses), `${o.winRate}%`])),
  );
  $('#reviewMatches').replaceChildren(
    row(['時刻', '結果', '自分', '相手', 'MR', ''], 'th'),
    ...matches.toSorted((a, b) => b.time.localeCompare(a.time)).map((m) => row([
      new Date(m.time).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' }),
      el('td', { class: `res-${m.outcome}`, text: WORD[m.outcome] }),
      m.me || '不明',
      m.opp || '不明',
      m.mr === null ? '—' : m.mrBefore === null ? String(m.mr) : `${m.mrBefore} → ${m.mr}`,
      el('td', {}, el('button', { type: 'button', class: 'small', text: '直す', on: { click: () => openEdit(m) } })),
    ])),
  );
}

// ---- 1試合を直す ----
function openEdit(m) {
  const dlg = $('#matchDialog');
  const f = $('#matchForm').elements;
  $('#matchTitle').textContent = `${new Date(m.time).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })} の試合を直す`;
  for (const k of ['me', 'opp']) {
    const names = [...new Set([...view.characters, m[k]].filter(Boolean))];
    f[k].replaceChildren(el('option', { value: '', text: '不明' }), ...names.map((n) => el('option', { value: n, text: n })));
    f[k].value = m[k] || '';
  }
  f.outcome.value = m.outcome;
  for (const k of ['mrBefore', 'mr']) f[k].value = m[k] ?? '';
  dlg.returnValue = '';
  dlg.showModal();
  dlg.addEventListener('close', () => {
    const { day } = view;
    if (dlg.returnValue === 'delete') return act(null, () => api('/api/matches/delete', { day, id: m.id }), { ok: '消しました' });
    if (dlg.returnValue !== 'ok') return undefined;
    const num = (v) => (v === '' ? null : Number(v));
    const patch = { outcome: f.outcome.value, me: f.me.value, opp: f.opp.value, mrBefore: num(f.mrBefore.value), mr: num(f.mr.value) };
    return act(null, () => api('/api/matches/edit', { day, id: m.id, patch }), { ok: '直しました' });
  }, { once: true });
}

// ---- 投稿 ----
const count = debounce(async () => {
  const c = $('#reviewCounter');
  try {
    const r = await api('/api/x/check', { text: $('#reviewPost').value, mode: 'plain' });
    c.classList.toggle('over', r.tooLong);
    c.textContent = `文字の重さ ${r.weight} / ${r.max}${r.tooLong ? ' — 長すぎます' : ''}`;
  } catch (err) {
    c.textContent = err.message;
  }
}, 200);

const blobOf = (canvas) => new Promise((resolve, reject) => $(canvas).toBlob((b) => (b ? resolve(b) : reject(new Error('画像を作れませんでした'))), 'image/png'));
const chartBlob = () => blobOf('#mrChart');
const canCopy = () => Boolean(window.isSecureContext && navigator.clipboard?.write && window.ClipboardItem);
const copyImage = (canvas) => navigator.clipboard.write([new ClipboardItem({ 'image/png': blobOf(canvas) })]);
const copyChart = () => copyImage('#mrChart');

// 画像をコピーして、文を入れた X の投稿画面を開く。投稿は、使う人が自分で押す(無料)
export function initOpenX({ button, how, text, canvas }) {
  if (!canCopy()) {
    // スマホ(http)では、画像をコピーできない
    $(button).textContent = 'X を開く';
    $(how).textContent = 'X の投稿画面が、この文を入れた形で開きます。画像を付けるときは、先に「画像を保存」を押して、投稿画面で選びます。投稿のボタンは自分で押します。料金はかかりません。';
  }
  $(button).addEventListener('click', (e) => act(e.currentTarget, async () => {
    if (canCopy()) await copyImage(canvas).catch(() => toast('画像をコピーできませんでした。「画像を保存」を使ってください', 'error'));
    window.open(`https://x.com/intent/post?text=${encodeURIComponent($(text).value)}`, '_blank', 'noopener,noreferrer');
  }));
}

export function initReview() {
  on('tab', (name) => {
    shown = name === 'review';
    if (shown) load(view?.day === view?.today ? undefined : view.day);
  });
  on('ev:matches', ({ day }) => {
    if (shown && (!view || day === view.day || view.day === view.today)) load(view && view.day !== view.today ? view.day : undefined);
  });
  $('#reviewDay').addEventListener('change', (e) => load(e.target.value));
  $('#reviewPost').addEventListener('input', () => {
    edited = true;
    count();
  });

  $('#btnChartCopy').hidden = !canCopy();
  $('#btnChartCopy').addEventListener('click', (e) => act(e.currentTarget, copyChart, { ok: '画像をコピーしました' }));
  $('#btnChartSave').addEventListener('click', (e) => act(e.currentTarget, async () => {
    const url = URL.createObjectURL(await chartBlob());
    const a = el('a', { href: url, download: `MR-${view.day}.png` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }));
  initOpenX({ button: '#btnReviewX', how: '#reviewHow', text: '#reviewPost', canvas: '#mrChart' });
}
