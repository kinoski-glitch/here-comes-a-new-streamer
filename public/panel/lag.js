// 「ラグい！」を押した時刻の一覧
import { api, act, el, toast } from './core.js';

const clock = (t) => new Date(t).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const span = (sec) => [Math.floor(sec / 3600), Math.floor(sec / 60) % 60, Math.floor(sec) % 60].map((n) => String(n).padStart(2, '0')).join(':');

const lost = (n) => (n ? `返事なし ${n}回` : null);
const pingNow = (n) => (n ? ['', n.ping === null ? null : `回線の ping ${n.ping}ms`, lost(n.lost)].filter((x) => x !== null).join('・') : '');
export const lagSaved = (r) => `記録しました ${clock(r.time)}(今日${r.count}回)${pingNow(r.net)}`;

const PLACE = {
  calm: '○ 回線は、ふだんどおり',
  home: '▲ 回線がゆれていました。家の中(Wi-Fi やルーター)かもしれません',
  outside: '▲ 回線がゆれていました。家の外(回線の会社やその先)かもしれません',
  somewhere: '▲ 回線がゆれていました。家の中か外かは、わかりません',
};
function netLines(n) {
  if (!n) return [];
  const one = (name, r) => (r.lost === null ? null : [`${name} ${r.avg === null ? '—' : `${r.avg}ms(最高${r.max}ms${r.usual === null ? '' : `・ふだん${r.usual}ms`})`}`, lost(r.lost)].filter(Boolean).join('・'));
  return [PLACE[n.at], [one('ping', n.ping), one('ルーターまで', n.home)].filter(Boolean).join(' ／ ')];
}

function loadLines(l) {
  if (!l) return ['重さの記録はありません'];
  const parts = [['GPU', l.gpu], ['エンコーダー', l.enc], ['CPU', l.cpu]].filter(([, v]) => v.avg !== null)
    .map(([name, v]) => `${name} ${v.avg}%(最高${v.max}%${v.usual === null ? '' : `・ふだん${v.usual}%`})`);
  if (l.vram !== null) parts.push(`ビデオメモリー ${(l.vram / 1024).toFixed(1)}GB`);
  return [`押す前の2分間${l.game ? `(${l.name})` : ''}`, ...netLines(l.net), ...parts];
}

function placeText(p) {
  if (!p) return null;
  const m = p.match;
  return `録画 ${p.name} の ${span(p.at)}${m ? `(${m.opp ? `${m.opp}との` : ''}試合${m.over ? 'のあと。試合は' : '中。試合は'} ${span(m.from)} から)` : ''}`;
}

export function lagList(day, lags, reload) {
  return lags.toReversed().map((lag) => el('li', {},
    el('div', {},
      el('strong', { text: `▼ ${clock(lag.time)}` }),
      loadLines(lag.load).map((text) => el('p', { text })),
      lag.place && el('p', { text: placeText(lag.place) })),
    el('button', { type: 'button', class: 'small', text: '消す', 'aria-label': `${clock(lag.time)} の印を消す`, on: { click: (e) => act(e.currentTarget, async () => {
      await api('/api/lag/delete', { day, time: lag.time });
      toast('消しました');
      await reload();
    }) } })));
}
