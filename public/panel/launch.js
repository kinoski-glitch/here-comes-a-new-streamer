// 「まとめて起動」の欄: 配信に使うソフトを順番に起動し、進みぐあいを出す
import { on, api, act, el, $, toast } from './core.js';
import { current, go, markPage } from './nav.js';

const STEP = {
  pending: ['info', '○', 'まだ'],
  starting: ['info', '◇', '起動中'],
  ok: ['ok', '●', '用意できました'],
  warn: ['warn', '▲', '注意'],
  error: ['ng', '×', 'できませんでした'],
};

function summaryOf(s) {
  if (s.running) return ['waiting', '起動しています…'];
  if (s.result === 'ok') return ['ok', '全部用意できました'];
  if (s.result === 'warn') return ['waiting', '用意できました(注意があります)'];
  if (s.result === 'error') return ['error', '途中で止まりました。下を見てください'];
  if (s.steps.some((x) => x.status === 'ok')) return ['waiting', 'まだ起動していないものがあります'];
  return ['off', 'まだ押していません'];
}

let wasRunning = false;
let moved = false; // 起動が始まったので、こちらで画面を切りかえたか
function render(s) {
  if (!s) return;
  const [cls, text] = summaryOf(s);
  const state = $('#launchState');
  state.className = `state-text ${cls}`;
  state.textContent = text;
  const trouble = s.result === 'warn' || s.result === 'error';
  markPage('live/launch', s.running ? '◇' : trouble ? '▲' : '');
  // 「配信中の操作」を見ていれば、起動が始まったら進みぐあいを出し、全部うまくいったら元へ戻る
  const at = current();
  if (s.running && !wasRunning && at.tab === 'live' && at.page === 'main') {
    moved = true;
    go('live', 'launch');
  } else if (wasRunning && !s.running) {
    if (moved && !trouble && at.tab === 'live' && at.page === 'launch') go('live', 'main');
    moved = false;
  }
  wasRunning = s.running;
  const btn = $('#btnLaunch');
  btn.disabled = s.running;
  btn.textContent = s.result === 'error' || (!s.running && !s.result && s.steps.some((x) => x.status === 'ok')) ? '続きから起動' : 'まとめて起動';
  const ol = $('#launchSteps');
  ol.textContent = '';
  for (const step of s.steps) {
    const [kind, mark, word] = STEP[step.status] || STEP.pending;
    ol.append(el('li', { class: kind },
      el('span', { class: 'm', 'aria-hidden': 'true', text: mark }),
      el('span', { text: `${step.label}: ${step.detail || word}` }),
    ));
  }
}

export function initLaunch(first) {
  on('started', () => render(first)); // メニューができてから
  on('ev:launch', (s) => {
    render(s);
    if (s.error) toast(s.error, 'error');
  });
  $('#btnLaunch').addEventListener('click', async (e) => {
    await act(e.currentTarget, () => api('/api/launch/start', {}));
    // act が終わるとボタンがまた押せるようになるので、進んでいるあいだは止めておく
    const r = await api('/api/state').catch(() => null);
    if (r) render(r.launch);
  });
}
