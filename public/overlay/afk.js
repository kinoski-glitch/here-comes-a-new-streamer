// 離席画面。文言はパネルで変えられる。戻る時間を決めておくと、残り時間を出す
import { params, listen, watchConfig, formatDuration } from './common.js';

const msg = document.getElementById('msg');
const sub = document.getElementById('sub');
const count = document.getElementById('count');
const countVal = document.getElementById('countVal');
const titleEl = document.getElementById('title');
let until = null;
let title = '';
let game = '';

// まとめた画面(stage.html)の部品のときは、背景と枠を出さない。foot=0 は、題名をほかの場所に出しているとき
if (params.get('part')) document.getElementById('bg').classList.add('only');
if (params.get('foot') === '0') titleEl.hidden = true;
if (params.get('layout') === 'vertical') document.getElementById('bg').classList.add('vertical');

function tick() {
  count.hidden = !until;
  if (!until) return;
  const left = Date.parse(until) - Date.now();
  countVal.textContent = left > 0 ? formatDuration(left) : 'まもなく';
}

function showTitle() {
  titleEl.textContent = [game, title].filter(Boolean).join(' ');
}

watchConfig((c) => {
  msg.textContent = c.afk?.message || 'ただいま離席中';
  sub.textContent = c.afk?.sub || '';
  title = c.title || '';
  showTitle();
});
listen(['state'], {
  state: (s) => {
    until = s.afkUntil;
    const g = s.game?.current;
    game = g?.category || g?.name || '';
    tick();
    showTitle();
  },
});
setInterval(tick, 500);
