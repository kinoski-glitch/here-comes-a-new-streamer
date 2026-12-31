// 「勝ちと負けの共通パターン」の下の、項目ごとの移り変わり。数は PC が数えたもので、AI は使わない
import { el, svg, $ } from './core.js';

const LEVELS = { clear: '● はっきり変わった', maybe: '◐ 変わったかも', none: '○ 変わったとは言えない', few: '… 数が足りない' };
let H = 250;
const PAD = { top: 26, bottom: 44, left: 44, right: 30 };

let trend = null;
let picked = null; // 下に数を出している点
let drawn = 0; // 描いたときの幅

const value = (t) => (t.n ? t.hit / t.n : null);
const show = (r, v) => (v === null ? '—' : r.rate ? `${Math.round(v * 100)}%` : `${v.toFixed(2)}${r.unit}`);
const base = (r, t) => (r.rate ? `${t.n}回のうち${t.hit}回` : `${t.n}ラウンドで${t.hit}${r.unit}`);
const day = (s) => s.split('-').slice(1).map(Number).join('/');
const days = (p) => (p.from === p.to ? day(p.from) : `${day(p.from)}〜${day(p.to)}`);
const size = (p) => p.last - p.first + 1;
// 横の軸の2行。区切りの名前と、その中身
function labels(p) {
  if (trend.step === '20') return [`${p.first}〜${p.last}`, p.from === p.to ? day(p.from) : `${day(p.from)}〜`];
  return [trend.step === 'week' ? `${day(p.from)}〜` : day(p.from), `${size(p)}試合`];
}
const name = (p) => (trend.step === '20' ? `${p.first}〜${p.last}試合目(${days(p)})` : trend.step === 'week' ? `${day(p.from)}からの週(${size(p)}試合)` : `${day(p.from)}(${size(p)}試合)`);

// 目もりの上の端。1・2・5 のきりのよい数にする
function ceiling(max) {
  if (!max) return 1;
  const unit = 10 ** Math.floor(Math.log10(max));
  return [1, 2, 5, 10].map((k) => k * unit).find((v) => v >= max * 0.999);
}

function chart(row, width, onPick) {
  const vals = row.values.map(value);
  const known = vals.filter((v) => v !== null);
  const all = value({ hit: row.old.hit + row.now.hit, n: row.old.n + row.now.n });
  const top = row.rate ? 1 : ceiling(Math.max(...known));
  const inner = width - PAD.left - PAD.right;
  const x = (i) => PAD.left + (vals.length === 1 ? inner / 2 : (i / (vals.length - 1)) * inner);
  const y = (v) => H - PAD.bottom - (v / top) * (H - PAD.top - PAD.bottom);
  const root = svg('svg', { class: 'trend', width, height: H, viewBox: `0 0 ${width} ${H}`, role: 'group', 'aria-label': `${row.name}の移り変わり。${vals.length}つの点。数は下の表にあります` });
  for (const v of [0, top / 2, top]) {
    root.append(svg('line', { x1: PAD.left, x2: width - PAD.right, y1: y(v), y2: y(v), class: 'grid' }), svg('text', { x: PAD.left - 8, y: y(v) + 4, 'text-anchor': 'end' }, row.rate ? `${v * 100}%` : String(Number(v.toPrecision(3)))));
  }
  if (all !== null) root.append(svg('line', { x1: PAD.left, x2: width - PAD.right, y1: y(all), y2: y(all), class: 'mean' }));
  // もとになる数がない所では、線を切る
  let path = '';
  vals.forEach((v, i) => {
    if (v !== null) path += `${i && vals[i - 1] !== null ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
  });
  root.append(svg('path', { d: path, class: 'line' }));
  // 字が重ならないように、後ろから何個おきかで出す
  const every = Math.max(1, Math.ceil((vals.length * 88) / inner));
  vals.forEach((v, i) => {
    if ((vals.length - 1 - i) % every === 0) {
      const at = vals.length > 1 && i === vals.length - 1 ? { x: width - 4, 'text-anchor': 'end' } : { x: x(i), 'text-anchor': 'middle' };
      labels(trend.points[i]).forEach((text, k) => root.append(svg('text', { ...at, y: H - PAD.bottom + 20 + k * 16 }, text)));
      if (v !== null) root.append(svg('text', { x: x(i), y: y(v) - 11, 'text-anchor': 'middle', class: 'num' }, `${row.values[i].few ? '…' : ''}${show(row, v)}`));
    }
    if (v === null) return;
    const spot = svg('g', { class: `spot${i === picked ? ' on' : ''}`, tabindex: 0, role: 'button', 'aria-label': `${name(trend.points[i])} ${show(row, v)}` },
      svg('circle', { cx: x(i), cy: y(v), r: 14, class: 'hit', fill: 'transparent' }), svg('circle', { cx: x(i), cy: y(v), r: 9, class: 'ring' }), svg('circle', { cx: x(i), cy: y(v), r: 5, class: `dot${row.values[i].few ? ' few' : ''}` }));
    for (const type of ['pointerenter', 'click', 'focus']) spot.addEventListener(type, () => onPick(i, spot));
    root.append(spot);
  });
  return root;
}

function draw() {
  const out = $('#trendOut');
  const row = trend?.rows.find((r) => r.key === $('#trendItem').value);
  if (!row || !out.clientWidth) return; // 画面が隠れている間は、幅がわからない
  drawn = out.clientWidth;
  H = Math.max(150, Math.min(250, window.innerHeight - 560)); // 低い画面でも、図の下まで見えるように
  const last = row.values.findLastIndex((v) => v.n);
  if (picked === null || !row.values[picked]?.n) picked = last;
  const read = el('p', { class: 'trend-read', 'aria-live': 'polite' });
  const tell = () => {
    const v = row.values[picked];
    read.textContent = `${name(trend.points[picked])}: ${show(row, value(v))}(${base(row, v)})${v.few ? '。数が少ないので、まだあてになりません' : ''}`;
  };
  const pick = (i, spot) => {
    picked = i;
    out.querySelectorAll('.spot.on').forEach((s) => s.classList.remove('on'));
    spot.classList.add('on');
    tell();
  };
  tell();
  const [a, b] = [value(row.old), value(row.now)];
  const move = a === b ? '同じ' : row.rate ? (b > a ? '上がった' : '下がった') : b > a ? '増えた' : '減った';
  const change = a === null || b === null || row.level === 'few'
    ? `${LEVELS.few}: 前半と後半をくらべるには、試合がもっと要ります。`
    : `${LEVELS[row.level]}: 前半の${trend.half[0]}試合 ${show(row, a)} → 後半の${trend.half[1]}試合 ${show(row, b)}${row.level === 'none' ? '' : `(${move})`}`;
  out.textContent = '';
  out.append(
    el('p', {}, el('strong', { text: change })),
    chart(row, drawn, pick), read,
    el('details', {}, el('summary', { text: '移り変わりを表で見る・図の見方' }), el('p', { class: 'hint', text: `${row.name}: ${row.text}。${row.rate ? '' : '1ラウンドあたりの数です。'}点線は、選んだ範囲の平均です。点の少しの上下は、たまたまのことも多いので、変わったかどうかは前半と後半でくらべています。中が抜けた点と「…」は、もとになる数が少ない所です。` }), el('div', { class: 'table-scroll' }, el('table', { class: 'pattern-table' },
      el('tr', {}, el('th', { text: '区切り' }), el('th', { text: row.name })),
      ...row.values.map((v, i) => el('tr', {}, el('td', { text: name(trend.points[i]) }), el('td', {}, `${v.few && v.n ? '…' : ''}${show(row, value(v))}`, el('small', { text: v.n ? base(row, v) : '' }))))))),
  );
}

export function showTrend(data) {
  const item = $('#trendItem');
  const keep = item.value || 'antiair';
  trend = data;
  picked = null;
  $('#trendBox').hidden = !data.rows.length;
  item.textContent = '';
  item.append(...data.rows.map((r) => el('option', { value: r.key, text: r.name })));
  if (data.rows.some((r) => r.key === keep)) item.value = keep;
  $('#trendOut').textContent = '';
  draw();
}

export function initTrend(reload) {
  $('#trendStep').addEventListener('change', reload);
  $('#trendItem').addEventListener('change', () => {
    picked = null;
    draw();
  });
  new ResizeObserver(() => {
    if ($('#trendOut').clientWidth !== drawn) draw();
  }).observe($('#trendBox'));
}
