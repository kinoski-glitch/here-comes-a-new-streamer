// 1日の MR の動きを、X に付ける画像(1200×675)に描く。
// 線は自分のキャラごと。勝ちは ○、負けは × の形でも示す
import { paintBackground, font, NUM } from './card.js';

const W = 1200;
const H = 675;
const LINES = ['#5ad7ff', '#ffd166', '#c0a5ff', '#ff9ecb'];
const GOOD = '#7ee08a';
const BAD = '#ff9a9a';
const DIM = '#a9b1c7';
const PLOT = { left: 116, right: 90, top: 212, bottom: 128 };

export function drawMrChart(canvas, { day, stats }) {
  const c = canvas.getContext('2d');
  canvas.width = W;
  canvas.height = H;
  paintBackground(c, W, H);
  c.textBaseline = 'alphabetic';
  const text = (t, x, y, color, f, align = 'left') => {
    Object.assign(c, { fillStyle: color, font: f, textAlign: align });
    c.fillText(t, x, y);
    return x + c.measureText(t).width;
  };

  const [, month, date] = day.split('-').map(Number);
  text(`${month}/${date} のスト6 ランクマッチ`, 56, 80, '#fff', font(800, 42));
  let x = 56;
  x = text(String(stats.wins), x, 146, GOOD, font(800, 54, NUM)) + 4;
  x = text('勝', x, 146, '#fff', font(700, 28)) + 18;
  x = text(String(stats.losses), x, 146, BAD, font(800, 54, NUM)) + 4;
  x = text('敗', x, 146, '#fff', font(700, 28)) + 30;
  text(`勝率 ${stats.winRate}%`, x, 146, DIM, font(700, 30));

  // 2点以上ないと線にならない。多く使ったキャラから4人まで
  const series = stats.characters.filter((s) => s.points.length > 1).sort((a, b) => b.points.length - a.points.length).slice(0, LINES.length);
  if (!series.length) {
    text('MR の動きは、2試合目から出ます', W / 2, 400, DIM, font(700, 28), 'center');
    return;
  }

  const values = series.flatMap((s) => s.points.map((p) => p.mr));
  const pad = Math.max(8, Math.floor((Math.max(...values) - Math.min(...values)) / 8));
  const lo = Math.min(...values) - pad;
  const hi = Math.max(...values) + pad;
  // 初めの点が「試合の前の MR」のキャラは 0 戦目、わからないキャラは 1 戦目から描く
  const from = series.map((s) => (s.points[0].outcome === null ? 0 : 1));
  const offset = Math.min(...from);
  const most = Math.max(...series.map((s, n) => s.points.length + from[n] - offset));
  const px = (i) => PLOT.left + ((W - PLOT.left - PLOT.right) * i) / (most - 1);
  const py = (v) => H - PLOT.bottom - ((H - PLOT.top - PLOT.bottom) * (v - lo)) / (hi - lo);

  // 横の線は、切りのよい数で4〜6本
  const step = [5, 10, 20, 50, 100, 200, 500, 1000].find((n) => (hi - lo) / n <= 6) || 2000;
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
    c.strokeStyle = 'rgba(255, 255, 255, 0.13)';
    c.lineWidth = 1;
    c.beginPath();
    c.moveTo(PLOT.left, py(v));
    c.lineTo(W - PLOT.right, py(v));
    c.stroke();
    text(String(v), PLOT.left - 20, py(v) + 7, DIM, font(600, 20, NUM), 'right');
  }
  const every = Math.ceil(most / 12);
  for (let i = 0; i < most; i += every) text(i + offset ? `${i + offset}戦目` : 'はじめ', px(i), H - PLOT.bottom + 34, DIM, font(700, 19), 'center');

  const r = most > 40 ? 5 : most > 24 ? 7 : 9;
  series.forEach((s, n) => {
    c.strokeStyle = LINES[n];
    c.lineWidth = 4;
    c.lineJoin = 'round';
    c.beginPath();
    const at = (i) => px(i + from[n] - offset);
    s.points.forEach((p, i) => (i ? c.lineTo(at(i), py(p.mr)) : c.moveTo(at(i), py(p.mr))));
    c.stroke();
  });
  series.forEach((s, n) => {
    const at = (i) => px(i + from[n] - offset);
    s.points.forEach((p, i) => mark(c, at(i), py(p.mr), r, p.outcome, LINES[n]));
    // 最高と最後の値を書く。同じ点なら1つにまとめる
    const last = s.points.length - 1;
    const top = s.points.findIndex((p) => p.mr === s.peak);
    const up = (i) => py(s.points[i].mr) - r - 16;
    if (top !== last) text(`最高 ${s.peak}`, Math.max(at(top), PLOT.left + 30), up(top), LINES[n], font(800, 24, NUM), 'center');
    text(`${top === last ? '最高 ' : ''}${s.end}`, at(last), up(last), LINES[n], font(800, 26, NUM), 'center');
  });

  // 下: キャラごとの増減
  x = 56;
  series.forEach((s, n) => {
    c.fillStyle = LINES[n];
    c.fillRect(x, H - 50, 8, 28);
    x = text(`${s.name || 'キャラ不明'}  ${s.start} → ${s.end}`, x + 18, H - 28, '#fff', font(700, 24)) + 12;
    x = text(s.delta > 0 ? `▲ +${s.delta}` : s.delta < 0 ? `▼ ${s.delta}` : '± 0', x, H - 28, s.delta > 0 ? GOOD : s.delta < 0 ? BAD : DIM, font(800, 24, NUM)) + 36;
  });
  if (x < W - 260) text('○ 勝ち　× 負け', W - 56, H - 28, DIM, font(700, 20), 'right');
}

function mark(c, x, y, r, outcome, color) {
  c.fillStyle = '#141a33';
  c.beginPath();
  c.arc(x, y, r + 4, 0, Math.PI * 2);
  c.fill();
  c.lineWidth = Math.max(3, r / 2);
  c.beginPath();
  if (outcome === 'win') {
    c.strokeStyle = GOOD;
    c.arc(x, y, r, 0, Math.PI * 2);
    c.stroke();
  } else if (outcome === 'lose') {
    c.strokeStyle = BAD;
    c.moveTo(x - r, y - r);
    c.lineTo(x + r, y + r);
    c.moveTo(x + r, y - r);
    c.lineTo(x - r, y + r);
    c.stroke();
  } else {
    c.fillStyle = color;
    c.arc(x, y, r - 1, 0, Math.PI * 2);
    c.fill();
  }
}
