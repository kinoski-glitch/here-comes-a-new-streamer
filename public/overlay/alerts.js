// アラート表示。1つずつ順番に出し、効果音を鳴らす(効果音はその場で合成するので、音のファイルは使わない)
import { params, el, listen, watchConfig, PLATFORM } from './common.js';

const stage = document.getElementById('stage');
const queue = [];
let busy = false;
let cfg = { sound: true, volume: 0.6, durationSec: 6 };
let audioCtx = null;

// 種類ごとの形(色だけに頼らず、形でも見分けられるように)
const ICONS = {
  follow: 'M12 21s-7.5-4.6-9.6-9.2C.9 8.2 3 4.5 6.6 4.5c2 0 3.4 1.1 4.4 2.5 1-1.4 2.4-2.5 4.4-2.5 3.6 0 5.7 3.7 4.2 7.3C19.5 16.4 12 21 12 21z',
  sub: 'M12 2l2.9 6.6 7.1.6-5.4 4.7 1.6 7.1L12 17.3 5.8 21l1.6-7.1L2 9.2l7.1-.6z',
  gift: 'M3 10h18v4H3zM5 14h14v8H5zM11 10h2v12h-2zM12 10S9 3 6.5 5 9 10 12 10zm0 0s3-7 5.5-5S15 10 12 10z',
  cheer: 'M12 2l7 7-7 13L5 9z',
  raid: 'M2 12l8-8v5h12v6H10v5z',
  redeem: 'M12 3a9 9 0 100 18 9 9 0 000-18zm0 4l2 4h4l-3 3 1 4-4-2-4 2 1-4-3-3h4z',
  superchat: 'M4 4h16v12H8l-4 4zM8 8v2h8V8zm0 4v2h5v-2z',
  member: 'M12 2l9 5v6c0 5-4 8-9 9-5-1-9-4-9-9V7z',
  membergift: 'M3 10h18v4H3zM5 14h14v8H5zM11 10h2v12h-2zM12 2l3 4H9z',
};

function icon(type) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', ICONS[type] || ICONS.follow);
  svg.append(p);
  return svg;
}

// 短い効果音。種類で音の並びを変える
const MELODY = {
  follow: [659, 880],
  sub: [523, 659, 784, 1047],
  gift: [784, 988, 1175, 1568],
  cheer: [880, 1319],
  raid: [392, 523, 659, 784, 1047],
  redeem: [740, 988],
  superchat: [587, 740, 880, 1175],
  member: [523, 784, 1047],
  membergift: [784, 1047, 1319, 1568],
};

function sharedAudio() {
  try {
    return window.top.studioAudio || null;
  } catch {
    return null; // 配信ソフトの中
  }
}

function chime(type) {
  if (!cfg.sound || params.get('quiet') === '1') return; // 横と縦の2枚に出るとき、音は1枚だけで鳴らす
  try {
    // かんたん配信の画面の中では、配信に乗せる音の出口を借りる。重ねた2枚(ふだん・離席中)は、見えているほうだけが鳴らす
    const shared = sharedAudio();
    if (shared && window.parent.frameElement?.id !== shared.stage) return;
    audioCtx = audioCtx || shared?.ctx || new AudioContext();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const notes = MELODY[type] || MELODY.follow;
    const t0 = audioCtx.currentTime + 0.02;
    const master = audioCtx.createGain();
    master.gain.value = Math.min(1, Math.max(0, Number(cfg.volume) || 0.6)) * 0.5;
    master.connect(shared?.out || audioCtx.destination);
    notes.forEach((f, i) => {
      const o = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      o.type = i % 2 ? 'triangle' : 'sine';
      o.frequency.value = f;
      const t = t0 + i * 0.11;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.9, t + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.55);
      o.connect(g).connect(master);
      o.start(t);
      o.stop(t + 0.6);
    });
  } catch {
    // 音が出せない環境では、表示だけにする
  }
}

function card(a) {
  const amount = a.amount ? el('span', { class: 'amount', text: a.amount }) : a.count ? el('span', { class: 'amount', text: `×${a.count}` }) : null;
  return el('div', { class: `alert ${a.type}` },
    el('div', { class: 'icon' }, icon(a.type)),
    el('div', { class: 'kind' }, el('span', { class: `pf ${a.platform}`, text: PLATFORM[a.platform]?.label || a.platform }), el('span', { text: a.title })),
    el('div', { class: 'user' }, el('span', { text: a.user || '' }), amount),
    el('div', { class: 'text', text: a.text || '' }),
    a.message ? el('div', { class: 'message', text: a.message }) : null,
  );
}

function next() {
  if (busy || !queue.length) return;
  busy = true;
  const a = queue.shift();
  const node = card(a);
  stage.append(node);
  chime(a.type);
  const ms = Math.max(2, Number(cfg.durationSec) || 6) * 1000;
  setTimeout(() => {
    node.classList.add('out');
    setTimeout(() => {
      node.remove();
      busy = false;
      next();
    }, 540);
  }, ms);
}

watchConfig((c) => {
  cfg = { ...cfg, ...(c.alerts || {}) };
});

listen(['alert'], {
  alert: (a) => {
    if (a.onAir === false) return; // 配信に乗せないサイトのもの(パネルとスマホにだけ出す)
    queue.push(a);
    if (queue.length > 20) queue.shift();
    next();
  },
});
