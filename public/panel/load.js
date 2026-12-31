// 「ふりかえり」の中の「PC と回線」: 何をしているときに重いかの表と、時刻ごとのグラフ
import { on, api, act, el, $, toast, svg } from './core.js';
import { lagList, lagSaved } from './lag.js';

const ROWS = [['gpu', 'GPU'], ['enc', 'エンコーダー'], ['cpu', 'CPU']];
const NET = ['ping', '回線(ping)'];
const BARS = [['g', 'ゲーム'], ['s', '配信'], ['r', '録画'], ['f', '場面探し']];
const SLOW = [['p', '電力の上限'], ['t', '温度'], ['h', '保護']];
const STRIP = 62; // 1段の高さ
const HEAD = 26; // 段の名前の高さ
const LEFT = 48;
const BAR = 16;

let day = null;
let view = null;
const opened = new Map();

const pct = (v) => (v === null ? '—' : `${v}%`);
const time = (t, sec = false) => new Date(t).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', ...(sec ? { second: '2-digit' } : {}) });
const gb = (mb) => (mb / 1024).toFixed(1);

function table() {
  const row = (cells, tag = 'td') => el('tr', {}, cells.map((text) => el(tag, { text })));
  const load = (v) => (v.avg === null ? '—' : `${v.avg}%(${v.busy}%)`);
  const vram = (g) => (g.vram === null ? '—' : `${gb(g.vram)}${view.vramTotal ? ` / ${gb(view.vramTotal)}` : ''} GB`);
  const ping = (n) => (!n || n.lost === null ? '—' : `${n.avg ?? '—'}ms(最高${n.max ?? '—'}ms)・返事なし${n.lost}回`);
  $('#loadTable').replaceChildren(
    row(['', '時間', 'GPU', 'エンコーダー', 'CPU', 'ビデオメモリー', '回線の ping'], 'th'),
    ...view.groups.map((g) => row([g.name, g.minutes ? `${g.minutes}分` : '1分未満', load(g.gpu), load(g.enc), load(g.cpu), vram(g), ping(g.ping)])),
  );
}

function speeds() {
  const list = view.speeds.toReversed();
  const row = (cells, tag = 'td') => el('tr', {}, cells.map((text) => el(tag, { text })));
  const n = (v, unit) => (v === null ? '—' : `${v >= 100 ? Math.round(v) : v} ${unit}`);
  const when = (t) => new Date(t).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  $('#speedTable').hidden = !list.length;
  $('#speedTable').replaceChildren(row(['測った時刻', '下り', '上り', 'ping', '混んでいるときの ping'], 'th'),
    ...list.map((r) => row([when(r.time), n(r.down, 'Mbps'), n(r.up, 'Mbps'), n(r.ping, 'ms'), n(r.busyPing, 'ms')])));
}

// 平均の線と、いちばん高い値までの帯。記録が抜けた所では線を切る
function paths(points, step, key, x, y) {
  const parts = [];
  let last = null;
  for (const p of points) {
    if (p[key][0] === null) {
      last = null;
      continue;
    }
    if (!last || p.t - last.t > step * 2.5) parts.push([]);
    parts.at(-1).push(p);
    last = p;
  }
  const line = (list, i) => list.map((p) => `${x(p.t).toFixed(1)},${y(p[key][i]).toFixed(1)}`);
  return {
    avg: parts.map((l) => `M${line(l, 0).join('L')}`).join(''),
    band: parts.map((l) => `M${line(l, 1).join('L')}L${line(l, 0).reverse().join('L')}Z`).join(''),
  };
}

const hasNet = (p) => (p.lost ?? null) !== null;

function readout(p) {
  const pair = ([name, v]) => (v[0] === null ? null : `${name} ${v[0]}%${v[1] > v[0] ? `(最高${v[1]}%)` : ''}`);
  return [
    time(p.t, true),
    ...ROWS.map(([k, name]) => pair([name, p[k]])),
    hasNet(p) ? `ping ${p.ping[1] === null ? '—' : `${p.ping[1]}ms`}${p.home === null ? '' : `(ルーターまで ${p.home}ms)`}${p.lost ? `・返事なし${p.lost}回` : ''}` : null,
    p.core === null ? null : `いちばん忙しいコア ${p.core}%`,
    p.vram === null ? null : `ビデオメモリー ${gb(p.vram)}GB`,
    p.temp === null ? null : `${p.temp}度`,
    p.power == null ? null : `電力 ${p.power}W`,
    p.slow ? `GPU が速さを落とした(${SLOW.filter(([c]) => p.slow.includes(c)).map(([, name]) => name).join('・')})` : null,
    BARS.filter(([c]) => p.flags.includes(c)).map(([, name]) => name).join('・') || null,
  ].filter(Boolean).join(' ／ ');
}

const HINT = 'グラフを指やマウスでなぞると、その時刻の値が出ます';

function draw(box, run) {
  const width = Math.max(280, box.clientWidth);
  const right = width - 8;
  const rows = run.points.some(hasNet) ? [...ROWS, NET] : ROWS;
  const bottom = rows.length * (HEAD + STRIP);
  const bars = BARS.filter(([c]) => run.points.some((p) => p.flags.includes(c)));
  const height = bottom + 24 + bars.length * BAR + 4;
  const span = Math.max(run.step, run.to - run.from);
  const x = (t) => LEFT + ((right - LEFT) * Math.min(span, t - run.from)) / span;
  const root = svg('svg', { class: 'load-chart', width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', tabindex: 0, 'aria-label': `${time(run.from)}から${time(run.to)}までの、${rows.map(([, name]) => name).join('・')}の様子。左右の矢印キーで時刻を選べます` });
  const label = (text, px, py, anchor = 'start', cls = '') => svg('text', { x: px, y: py, 'text-anchor': anchor, class: cls }, text);
  rows.forEach(([key, name], i) => {
    const top = i * (HEAD + STRIP) + HEAD;
    const full = key === 'ping' ? Math.max(50, Math.ceil(Math.max(...run.points.map((p) => p.ping[1] ?? 0)) / 50) * 50) : 100;
    const y = (v) => top + STRIP * (1 - v / full);
    root.append(label(name, LEFT, top - 6, 'start', 'name'));
    for (const v of [0, full / 2, full]) root.append(svg('line', { x1: LEFT, x2: right, y1: y(v), y2: y(v), class: 'grid' }), label(v === full ? `${v}${key === 'ping' ? 'ms' : '%'}` : String(v), LEFT - 5, y(v) + 4, 'end'));
    const d = paths(run.points, run.step, key, x, y);
    if (d.avg) root.append(svg('path', { d: d.band, class: 'band' }), svg('path', { d: d.avg, class: 'avg' }));
    else root.append(label('記録がありません', LEFT + 8, y(full / 2) - 6));
    if (key === 'ping') for (const p of run.points.filter((p) => p.lost)) root.append(label('×', x(p.t), top + 10, 'middle', 'lost'));
  });
  const ticks = Math.max(1, Math.min(6, Math.floor((right - LEFT) / 90)));
  for (let i = 0; i <= ticks; i++) root.append(label(time(run.from + (span * i) / ticks), LEFT + ((right - LEFT) * i) / ticks, bottom + 16, i === 0 ? 'start' : i === ticks ? 'end' : 'middle'));
  // 何が動いていたか。左に名前を書く場所がないので、棒の中に書く
  bars.forEach(([c, name], i) => {
    const top = bottom + 24 + i * BAR;
    let start = null;
    run.points.forEach((p, n) => {
      const has = p.flags.includes(c);
      const next = run.points[n + 1];
      if (has && start === null) start = p.t;
      if (start !== null && (!has || !next || next.t - p.t > run.step * 2.5)) {
        const end = has ? p.t + run.step : p.t;
        root.append(svg('rect', { x: x(start), y: top, width: Math.max(2, x(end) - x(start)), height: BAR - 3, rx: 3, class: 'bar' }));
        start = null;
      }
    });
    root.append(label(name, LEFT + 6, top + 10, 'start', 'on-bar'));
  });

  for (const { time: t } of view.lags.filter((l) => l.time >= run.from && l.time <= run.to + run.step)) {
    root.append(svg('line', { x1: x(t), x2: x(t), y1: HEAD - 4, y2: bottom, class: 'lag' }), label('▼ ラグ', Math.max(LEFT + 48, Math.min(right - 20, x(t))), 10, 'middle', 'lag-name'));
  }
  for (const t of view.driverErrors.filter((t) => t >= run.from && t <= run.to + run.step)) {
    root.append(svg('line', { x1: x(t), x2: x(t), y1: HEAD - 4, y2: bottom, class: 'driver' }), label('▲ エラー', Math.max(LEFT + 60, x(t) - 5), bottom - 6, 'end', 'driver-name'));
  }
  const cursor = svg('line', { y1: HEAD, y2: height - 4, class: 'cursor', visibility: 'hidden' });
  root.append(cursor);
  const text = box.nextElementSibling;
  let at = null;
  const show = (i) => {
    at = Math.max(0, Math.min(run.points.length - 1, i));
    const p = run.points[at];
    cursor.setAttribute('x1', x(p.t));
    cursor.setAttribute('x2', x(p.t));
    cursor.setAttribute('visibility', 'visible');
    text.textContent = readout(p);
  };
  const point = (e) => {
    const r = root.getBoundingClientRect();
    const t = run.from + (span * ((e.clientX - r.left) * (width / r.width) - LEFT)) / (right - LEFT);
    let best = 0;
    run.points.forEach((p, i) => Math.abs(p.t - t) < Math.abs(run.points[best].t - t) && (best = i));
    show(best);
  };
  root.addEventListener('pointermove', point);
  root.addEventListener('pointerdown', point);
  root.addEventListener('keydown', (e) => {
    const move = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!move) return;
    e.preventDefault();
    show(at === null ? (move > 0 ? 0 : run.points.length - 1) : at + move);
  });
  box.replaceChildren(root);
  text.textContent = HINT;
}

function runPart(run, newest) {
  const key = `${day}/${run.from}`;
  const box = el('div', { class: 'load-plot' });
  const part = el('details', { class: 'load-run', open: opened.get(key) ?? newest },
    el('summary', { text: `${time(run.from)}〜${time(run.to)}(${Math.max(1, Math.round((run.to - run.from) / 60000))}分)` }),
    box, el('p', { class: 'load-read', 'aria-live': 'polite', text: HINT }));
  part.addEventListener('toggle', () => opened.set(key, part.open));
  // 開いたとき・画面の幅が変わったときに描き直す
  let drawn = 0;
  new ResizeObserver(() => {
    if (!box.clientWidth || box.clientWidth === drawn) return;
    drawn = box.clientWidth;
    draw(box, run);
  }).observe(box);
  return part;
}

async function load() {
  if (!day) return;
  try {
    const next = await api(`/api/load?day=${encodeURIComponent(day)}`);
    if (next.day !== day) return;
    view = { ...next, lags: next.lags ?? [], driverErrors: next.driverErrors ?? [], speeds: next.speeds ?? [] }; // 本体がまだ古い版なら、印はない
    speeds();
    const none = !view.runs.length;
    $('#lagList').replaceChildren(...lagList(day, view.lags, load));
    $('#lagEmpty').hidden = view.lags.length > 0;
    $('#loadEmpty').hidden = !none;
    $('#driverErrors').hidden = !view.driverErrors.length;
    $('#driverTimes').textContent = view.driverErrors.map((t) => time(t, true)).join('、');
    $('#loadBody').hidden = none;
    $('#loadCompare').hidden = !view.groups.length;
    $('#loadNow').textContent = view.running ? '● いま記録しています' : '○ いまは記録していません(ゲーム・配信・録画のどれかが始まると、10秒以内に始まります)';
    if (none) return;
    table();
    $('#loadRuns').replaceChildren(...view.runs.toReversed().map((r, i) => runPart(r, i === 0)));
  } catch (err) {
    toast(err.message, 'error');
  }
}

export function initLoad() {
  $('#btnLag').addEventListener('click', async (e) => {
    await act(e.currentTarget, () => api('/api/lag', {}), { ok: lagSaved });
    load();
  });
  $('#btnSpeed').addEventListener('click', async (e) => {
    const b = e.currentTarget;
    b.textContent = '測っています…(5〜15秒)';
    await act(b, () => api('/api/speed', {}), { ok: (r) => `測りました: 下り ${r.down ?? '—'} Mbps・上り ${r.up ?? '—'} Mbps` });
    b.textContent = '回線の速さを測る';
    load();
  });
  on('reviewDay', (next) => {
    day = next;
    load();
  });
}
