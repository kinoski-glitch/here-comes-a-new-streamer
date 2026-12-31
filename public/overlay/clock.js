// 日付・時刻・配信時間
import { el, listen, watchConfig, pad2, formatDuration, formatDateJa } from './common.js';

const dateEl = document.getElementById('date');
const timeEl = document.getElementById('time');
const upEl = document.getElementById('uptime');
const upVal = document.getElementById('uptimeVal');
let cfg = { showDate: true, showSeconds: true, showUptime: true };
let liveSince = null;

function tick() {
  const d = new Date();
  dateEl.hidden = !cfg.showDate;
  dateEl.textContent = formatDateJa(d);
  timeEl.textContent = '';
  timeEl.append(`${pad2(d.getHours())}:${pad2(d.getMinutes())}`);
  if (cfg.showSeconds) timeEl.append(el('span', { class: 'sec', text: `:${pad2(d.getSeconds())}` }));
  const show = cfg.showUptime && liveSince;
  upEl.hidden = !show;
  if (show) upVal.textContent = formatDuration(Date.now() - Date.parse(liveSince));
}

watchConfig((c) => {
  cfg = { ...cfg, ...(c.clock || {}) };
  tick();
});
listen(['state'], {
  state: (s) => {
    liveSince = s.liveSince;
    tick();
  },
});
tick();
setInterval(tick, 250);
