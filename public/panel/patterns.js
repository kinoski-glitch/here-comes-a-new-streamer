// 「録画の分析」の画面の、勝ちと負けの共通パターン。数えるのは PC だけで、AI は使わない
import { api, el, svg, $, formatDateTime } from './core.js';
import { paged } from './pager.js';
import { showTrend, initTrend } from './trend.js';

const LEVELS = { clear: '● はっきり差がある', maybe: '◐ 差があるかも', none: '○ 差は見えない', few: '… 数が足りない' };
const NAMES = { match: ['勝った試合', '負けた試合'], round: ['取ったラウンド', '落としたラウンド'] };

const value = (t) => (t.n ? t.hit / t.n : null);
// 割合は %、回数は1ラウンドあたり
const show = (r, t) => (!t.n ? '—' : r.rate ? `${Math.round(value(t) * 100)}%` : `${value(t).toFixed(2)}${r.unit}`);
const base = (r, t) => (r.rate ? `${t.hit}/${t.n}` : `${t.hit}${r.unit}・${t.n}ラウンド`);
// 図の長さ。全体の平均がまん中の輪(0.5)、2倍で外の輪。それより多くても外の輪で止める
const reach = (r, t) => (!t.n ? null : value(r.all) ? Math.min(1, value(t) / value(r.all) / 2) : 0.5);

// 点の形。勝ちは丸、負けはばつ(色だけに頼らない)
function dot(key, x, y, title) {
  const shape = key === 'won' ? svg('circle', { cx: x, cy: y, r: 5, class: 'dot won' }) : svg('path', { d: `M${x - 4.5} ${y - 4.5}l9 9m0 -9l-9 9`, class: 'dot lost' });
  const g = svg('g', {}, shape, svg('circle', { cx: x, cy: y, r: 13, fill: 'transparent' }));
  if (title) g.append(svg('title', {}, title));
  return g;
}

const SIZE = { w: 520, h: 400, x: 260, y: 200, r: 135 };

function radar(rows, names) {
  const at = (i, v) => {
    const a = (i / rows.length) * Math.PI * 2 - Math.PI / 2;
    return [SIZE.x + Math.cos(a) * SIZE.r * v, SIZE.y + Math.sin(a) * SIZE.r * v];
  };
  const ring = (values) => values.map((v, i) => at(i, v).map((n) => n.toFixed(1)).join(',')).join(' ');
  const root = svg('svg', { class: 'radar', viewBox: `0 0 ${SIZE.w} ${SIZE.h}`, role: 'img', 'aria-label': `${rows.length}項目のレーダーチャート。${names[0]}と${names[1]}。まん中の輪が全体の平均。数は「数を表で見る」にあります` });
  for (const v of [0.25, 0.5, 0.75, 1]) root.append(svg('polygon', { points: ring(rows.map(() => v)), class: v === 0.5 ? 'area all' : 'grid' }));
  rows.forEach((r, i) => {
    const [x, y] = at(i, 1);
    root.append(svg('line', { x1: SIZE.x, y1: SIZE.y, x2: x, y2: y, class: 'grid' }));
    const [tx, ty] = at(i, 1.13);
    const side = Math.abs(tx - SIZE.x) < 5 ? 'middle' : tx > SIZE.x ? 'start' : 'end';
    const mark = { clear: '● ', maybe: '◐ ', few: '… ' }[r.level] || '';
    root.append(svg('text', { x: tx, y: ty + 5, 'text-anchor': side, class: r.level === 'few' ? 'few' : '' }, `${mark}${r.name}`));
  });
  for (const key of ['lost', 'won']) {
    // 数のない項目は、まん中に落とさず、線から抜く
    const points = rows.flatMap((r, i) => (r[key].n ? [at(i, reach(r, r[key]))] : []));
    root.append(svg('polygon', { points: points.map((p) => p.map((n) => n.toFixed(1)).join(',')).join(' '), class: `area ${key}` }));
  }
  for (const [k, key] of [[1, 'lost'], [0, 'won']]) {
    rows.forEach((r, i) => {
      if (r[key].n) root.append(dot(key, ...at(i, reach(r, r[key])), `${r.name}・${names[k]}: ${show(r, r[key])}(${base(r, r[key])})。全体 ${show(r, r.all)}`));
    });
  }
  for (const [v, text] of [[0.5, '平均'], [1, '2倍']]) root.append(svg('text', { x: SIZE.x + 4, y: SIZE.y - SIZE.r * v + 13, class: 'scale' }, text));
  return root;
}

function legend(names) {
  const line = (key, mark) => svg('svg', { class: 'radar', viewBox: '0 0 34 14', 'aria-hidden': 'true' }, svg('line', { x1: 0, y1: 7, x2: 34, y2: 7, class: `area ${key}` }), mark ? dot(key, 17, 7) : null);
  return el('ul', { class: 'radar-key' }, el('li', {}, line('won', true), `○ ${names[0]}`), el('li', {}, line('lost', true), `× ${names[1]}`), el('li', {}, line('all', false), '全体の平均'));
}

// 図からわかることを、文で。はっきりした差と、差があるかもしれないものだけ(項目の意味は「数を表で見る」に出す)
function findings(rows, names) {
  const say = rows.filter((r) => r.level === 'clear' || r.level === 'maybe').sort((a, b) => (a.level === b.level ? 0 : a.level === 'clear' ? -1 : 1)).map((r) => {
    return el('li', {}, el('strong', { text: `${LEVELS[r.level]}: ${r.name}` }), el('span', { class: 'why', text: `${names[0]} ${show(r, r.won)}・${names[1]} ${show(r, r.lost)}` }));
  });
  if (say.length) return pagedBox(el('ul', { class: 'issues differences' }, ...say));
  return el('p', { text: '勝ちと負けで、はっきりちがう項目はまだありません。録画が増えると見えてくることがあります。' });
}

// 長いときに、画面の高さでページを分ける
function pagedBox(list) {
  const box = el('div', { class: 'table-scroll' }, list);
  const wrap = el('div', {}, box);
  paged(list, box);
  return wrap;
}

function table(rows, by) {
  const [won, lost] = by === 'match' ? ['勝ち', '負け'] : ['取った', '落とした'];
  const cell = (r, t) => el('td', {}, show(r, t), el('small', { text: base(r, t) }));
  return pagedBox(el('table', { class: 'pattern-table' },
    el('tr', {}, ...['項目', `○ ${won}`, `× ${lost}`, '全体'].map((text) => el('th', { text }))),
    ...rows.map((r) => el('tr', {}, el('td', {}, r.name, el('span', { class: 'muted', text: `  ${LEVELS[r.level]}` }), el('small', { text: r.text })), cell(r, r.won), cell(r, r.lost), cell(r, r.all))),
  ));
}

// 数える範囲。days:日数 か id:録画。空なら通算
const rangeQuery = (v) => (v ? `&${v.replace(':', '=').replace(/=(.*)/, (_, x) => `=${encodeURIComponent(x)}`)}` : '');

export async function loadPatterns() {
  const sel = $('#patternSelect');
  const by = $('#patternBy').value;
  const note = $('#patternNote');
  const out = $('#patternOut');
  let r;
  try {
    r = await api(`/api/analysis/patterns?by=${by}&kind=${$('#patternKind').value}&step=${$('#trendStep').value}${rangeQuery(sel.value)}`);
  } catch (err) {
    note.textContent = err.message;
    return;
  }
  const keep = sel.value;
  sel.textContent = '';
  sel.append(
    el('option', { value: '', text: `通算(読んだ録画ぜんぶ・${r.recordings.length}本)` }),
    el('option', { value: 'days:30', text: 'この30日間' }), el('option', { value: 'days:7', text: 'この7日間' }),
    ...(r.recordings.length ? [el('optgroup', { label: '録画1本' }, ...r.recordings.map((x) => el('option', { value: `id:${x.id}`, text: `${formatDateTime(x.startedAt)}(${x.matches}試合)` })))] : []),
  );
  sel.value = keep;
  // 選び直しても、開いていた所を開いたままにする
  const parts = [...out.querySelectorAll(':scope > .part')];
  const at = r.trend.rows.length && $('#trendBox').open ? -1 : Math.max(0, parts.findIndex((x) => x.open));
  out.textContent = '';
  showTrend(r.trend);
  const left = r.hidden ? `ほかの種類の試合が ${r.hidden} 試合あります(「試合の種類」で選べます)。` : '';
  if (!r.rows.length) return void (note.textContent = left ? `この種類の試合は、まだありません。${left}` : r.recordings.length ? 'この範囲には、読んだ試合がありません。「数える範囲」を広げてください。' : 'まだ読んだ録画がありません。「録画を分析する」の画面で録画を選んで、「試合を読むだけ」を押してください。');
  const names = NAMES[r.by];
  const chosen = r.recordings.filter((x) => x.used);
  const old = chosen.filter((x) => x.old).length;
  note.textContent = `${names[0]} ${r.won}・${names[1]} ${r.lost}。${left}`
    + (old ? `前の読み方の録画が ${old} 本あります。「録画を分析する」の画面で選んで「試合を読むだけ」をもう一度押すと、無敵技暴れ・小技暴れなども数えます。` : '')
    + (chosen.some((x) => !x.old && !x.acted) ? '入力表示が映っていない録画は、ボタンの要る項目を数えられません。' : '');
  const main = r.rows.filter((x) => !x.more);
  out.append(
    el('details', { class: 'part', name: 'pattern', open: at === 0 }, el('summary', { text: '図でくらべる' }), el('div', { class: 'pattern-view' }, el('div', {}, main.length > 2 ? radar(main, names) : '', main.length > 2 ? legend(names) : '', main.some((x) => x.level === 'few') ? el('p', { class: 'hint', text: '名前に「…」がある項目は、数が少ないので、まだあてになりません。' }) : ''), el('div', {}, el('h3', { text: '勝ちと負けでちがう所(回数は1ラウンドあたり)' }), findings(r.rows, names),
      el('p', { class: 'hint', text: 'いっしょに起きやすい、というだけです。負けていたから起きた(原因ではなく結果)ということもあります。' })))),
    el('details', { class: 'part', name: 'pattern', open: at === 1 }, el('summary', { text: '数を表で見る' }), table(r.rows, r.by)),
    el('details', { class: 'part', name: 'pattern', open: at === 2 }, el('summary', { text: '図の見方と、数字の正しさ' }), el('p', { class: 'hint', text: '図は、全体の平均をまん中の輪にそろえて、多いか少ないかだけを表します。外側ほど良い、という意味ではありません(バーンアウトは少ないほど良い)。対空・投げ抜け・無敵技暴れ・小技暴れ・インパクト対応は成功した割合、ほかは1ラウンドあたりの回数です。' }),
    el('p', { class: 'hint', text: 'PC が画面から数えた見こみです。映像と見くらべると、ほとんどの項目は10回のうち9回ほど正しく、パリィと「投げられた」は少なめに出ます。小技暴れは画面に字が出ないので、いちばん不確かです。相手のインパクトは体の後ろに広がる色で見分けるので、色をまだ調べていないキャラとの試合は、インパクト対応などに入りません。ジャストパリィは、まだ読めません。' })),
  );
}

export function initPatterns() {
  $('#patternSelect').addEventListener('change', loadPatterns);
  $('#patternBy').addEventListener('change', loadPatterns);
  $('#patternKind').addEventListener('change', loadPatterns);
  initTrend(loadPatterns);
}
