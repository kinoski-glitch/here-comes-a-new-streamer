// コントローラーの入力表示と、入力の履歴(トレーニングモードのような表示)
import { el, listen, watchConfig, params } from './common.js';
import { ARROWS, LAYOUTS, drawing, drawDevice, readPad, activeGamepad, fromXinput } from '../shared/controller.js';

const root = document.getElementById('root');
const device = document.getElementById('device');
const history = document.getElementById('history');
const hint = document.getElementById('hint');

let cfg = { layout: 'leverless', scheme: 'classic', buttons: null, wiring: null, history: true, historyLength: 14, deadzone: 0.5 };
let art = drawing(cfg);
let show = () => {};
let last = { dir: 5, keys: '' };
let current = null; // 履歴のいちばん新しい行
const prefer = params.get('pad') !== null ? Number(params.get('pad')) : null;

// このツールが読んだ入力(かんたん配信のとき)。約2秒おきに必ず届くので、途切れたらブラウザの読み方にもどす
let fed = null;
let fedAt = -Infinity;
const FED_MS = 6000;
const currentPad = () => (prefer === null && fed && performance.now() - fedAt < FED_MS ? fed : activeGamepad(prefer));

function buildDevice() {
  if (LAYOUTS[params.get('device')]) cfg.layout = params.get('device');
  art = drawing(cfg);
  show = drawDevice(device, art);
}

function pushHistory(dir, keys, newKeys) {
  const limit = Math.max(4, Number(cfg.historyLength) || 14);
  const dirNode = el('div', { class: `dir${dir === 5 ? ' n' : ''}`, text: ARROWS[dir] });
  const frames = el('div', { class: 'frames', text: '1' });
  const keyBox = el('div', { class: 'keys' }, ...keys.map((k) => el('span', { class: `key ${k.tone}${newKeys.has(k.label) ? ' new' : ''}`, text: k.label })));
  const li = el('li', { class: 'entry' }, frames, dirNode, keyBox);
  history.prepend(li);
  while (history.children.length > limit) history.lastElementChild.remove();
  current = { frames, count: 1 };
}

function frame() {
  const gp = currentPad();
  if (gp) hint.hidden = true;
  const { dir, on, tilt, history: keys } = readPad(gp, cfg, art);
  show({ dir, on, tilt });
  // 履歴: 方向かボタンが変わったら新しい行。変わらなければフレーム数を数える
  const names = keys.map((k) => k.label);
  const keyStr = names.join(',');
  if (cfg.history && gp) {
    if (dir !== last.dir || keyStr !== last.keys) {
      const prev = new Set(last.keys ? last.keys.split(',') : []);
      const newKeys = new Set(names.filter((k) => !prev.has(k)));
      pushHistory(dir, keys, newKeys);
    } else if (current) {
      current.count = Math.min(current.count + 1, 99);
      current.frames.textContent = current.count >= 99 ? '99+' : String(current.count);
    }
  }
  last = { dir, keys: keyStr };
  requestAnimationFrame(frame);
}

watchConfig((c) => {
  cfg = { ...cfg, ...(c.controller || {}) };
  root.classList.toggle('no-history', !cfg.history || params.get('history') === '0');
  buildDevice();
});
listen(['pad'], {
  pad: (v) => {
    fed = fromXinput(v);
    fedAt = performance.now();
  },
});
window.addEventListener('gamepadconnected', () => {
  hint.hidden = true;
});
buildDevice();
requestAnimationFrame(frame);
