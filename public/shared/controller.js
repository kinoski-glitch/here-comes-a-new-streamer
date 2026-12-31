// コントローラーの読み取りと、入力表示の並び(オーバーレイ・パネル・録画の読み取りで共通)。
// かんたん配信では、このツールが Windows から読んで渡す(fromXinput)。ほかの配信ソフトとパネルでは、ブラウザの Gamepad API を使う
// (Streamlabs のブラウザソースでも動く。ページを開いたあと、ボタンを1回押すと見えるようになる)。

// 技。keys は、ゲームの中で押したことになるボタン
const act = (key, label, name, keys = [key]) => ({ key, label, name, keys });
const UP = act('UP', '↑', '↑(ジャンプ)');
const TAUNT = act('TAUNT', 'アピ', 'アピール');
const SOUND = act('SOUND', '♪', 'アシストサウンド');
// 項目と並びは、スト6 の「コントローラー設定」と同じ(↑ だけは、レバーレス用に足したもの)
export const SCHEMES = {
  classic: {
    label: 'クラシック',
    actions: [
      act('LP', 'LP', '弱P'), act('MP', 'MP', '中P'), act('HP', 'HP', '強P'), act('LK', 'LK', '弱K'), act('MK', 'MK', '中K'), act('HK', 'HK', '強K'),
      act('TH', '弱PK', '弱P+弱K', ['LP', 'LK']), act('DP', 'DP', '中P+中K パリィ'), act('DI', 'DI', '強P+強K インパクト'),
      act('LMP', '弱中P', '弱P+中P', ['LP', 'MP']), act('LHP', '弱強P', '弱P+強P', ['LP', 'HP']), act('MHP', '中強P', '中P+強P', ['MP', 'HP']), act('PPP', 'PPP', '弱P+中P+強P', ['LP', 'MP', 'HP']),
      act('LMK', '弱中K', '弱K+中K', ['LK', 'MK']), act('LHK', '弱強K', '弱K+強K', ['LK', 'HK']), act('MHK', '中強K', '中K+強K', ['MK', 'HK']), act('KKK', 'KKK', '弱K+中K+強K', ['LK', 'MK', 'HK']),
      TAUNT, act('MULTI', '3x', '同時押しアシスト'), SOUND, UP,
    ],
    // 本体の位置 → 技。スト6 の初期設定と同じ(下のモダンも。2026年12月31日にゲームの設定画面で確かめた)
    defaults: { X: 'LP', Y: 'MP', RB: 'HP', LB: 'DI', A: 'LK', B: 'MK', RT: 'HK', LT: 'DP' },
  },
  modern: {
    label: 'モダン',
    actions: [
      act('L', '弱', '弱攻撃'), act('M', '中', '中攻撃'), act('H', '強', '強攻撃'), act('SP', 'SP', '必殺技'),
      act('DP', 'DP', 'ドライブパリィ'), act('DI', 'DI', 'ドライブインパクト'), act('AUTO', 'AT', 'アシスト'), act('TH', '投', '通常投げ'),
      act('LM', '弱+中', '弱+中', ['L', 'M']), act('LH', '弱+強', '弱+強', ['L', 'H']), act('MH', '中+強', '中+強', ['M', 'H']), act('LMH', '弱中強', '弱+中+強', ['L', 'M', 'H']),
      act('HSP', '強SP', '強+必殺技', ['H', 'SP']), TAUNT, SOUND, UP,
    ],
    defaults: { X: 'L', A: 'M', B: 'H', Y: 'SP', LB: 'DI', RB: 'DP', LT: 'TH', RT: 'AUTO' },
  },
};

// 本体のボタンの位置と、ブラウザから見た番号(XInput の並び)
const INDEX = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, L3: 10, R3: 11 };
export const DIRS = { left: '←', down: '↓', right: '→', up: '↑' };

// 絵の並び。[左, 上, 幅, 高さ]。extra は、技を割り当てたときだけ出すボタン
const box = (w, h, list) => Object.fromEntries(Object.entries(list).map(([k, [x, y]]) => [k, [x, y, w, h]]));
const STICK_BUTTONS = box(46, 46, { X: [172, 40], Y: [230, 30], RB: [284, 30], LB: [338, 36], A: [166, 102], B: [224, 92], RT: [278, 92], LT: [332, 98], L3: [394, 36], R3: [394, 98] });
const STICK_NAMES = { X: '上の段 1', Y: '上の段 2', RB: '上の段 3', LB: '上の段 4', A: '下の段 1', B: '下の段 2', RT: '下の段 3', LT: '下の段 4', L3: '追加のボタン 1', R3: '追加のボタン 2' };
export const LAYOUTS = {
  leverless: { label: 'レバーレス(ボタンで方向)', width: 400, extraWidth: 456, dirs: box(40, 40, { left: [18, 46], down: [64, 34], right: [110, 46], up: [128, 108] }), buttons: STICK_BUTTONS, names: STICK_NAMES },
  arcade: { label: 'アケコン(レバー)', width: 400, extraWidth: 456, stick: { x: 22, y: 26, size: 120, ball: 54, move: 30 }, buttons: STICK_BUTTONS, names: STICK_NAMES },
  pad: {
    label: 'パッド',
    width: 360, // 本体の絵は pad.svg
    extraWidth: 360,
    dirs: { ...box(28, 31, { up: [66, 58], down: [66, 117] }), ...box(31, 28, { left: [35, 89], right: [94, 89] }) },
    buttons: {
      ...box(37, 37, { Y: [261.5, 53], X: [230, 84.5], B: [293, 84.5], A: [261.5, 116] }),
      ...box(80, 22, { LT: [48, 1], RT: [232, 1] }),
      ...box(96, 22, { LB: [36, 25], RB: [228, 25] }),
      ...box(38, 38, { L3: [130, 113], R3: [192, 113] }),
    },
    // Switch は、同じ位置でも文字が入れかわる(左が Y、上が X、右が A、下が B)。パネルの説明に書いてある
    names: { X: '左(X・□)', Y: '上(Y・△)', B: '右(B・○)', A: '下(A・×)', LB: 'LB・L1・L', RB: 'RB・R1・R', LT: 'LT・L2・ZL', RT: 'RT・R2・ZR', L3: '左スティック押しこみ', R3: '右スティック押しこみ' },
  },
};
const EXTRA = ['L3', 'R3'];

export const ARROWS = { 1: '↙', 2: '↓', 3: '↘', 4: '←', 5: 'N', 6: '→', 7: '↖', 8: '↑', 9: '↗' };
// テンキーの方向 → 横と縦のずれ
export const OFFSET = { 1: [-1, 1], 2: [0, 1], 3: [1, 1], 4: [-1, 0], 5: [0, 0], 6: [1, 0], 7: [-1, -1], 8: [0, -1], 9: [1, -1] };

const own = (o, k) => (o && typeof o === 'object' && Object.hasOwn(o, k) ? o[k] : undefined);
export const layoutId = (cfg) => (Object.hasOwn(LAYOUTS, cfg?.layout) ? cfg.layout : 'leverless');
export const schemeId = (cfg) => (Object.hasOwn(SCHEMES, cfg?.scheme) ? cfg.scheme : 'classic');
// 技の割り当ては、絵と操作タイプの組ごとに覚える
export const buttonsKey = (cfg) => `${layoutId(cfg)}.${schemeId(cfg)}`;

// 本体の位置 → 技の key('' は、なし)
export function actionsOf(cfg) {
  const { actions, defaults } = SCHEMES[schemeId(cfg)];
  const saved = own(cfg?.buttons, buttonsKey(cfg));
  return Object.fromEntries(Object.keys(LAYOUTS[layoutId(cfg)].buttons).map((place) => {
    const key = own(saved, place) ?? defaults[place] ?? '';
    return [place, actions.some((a) => a.key === key) ? key : ''];
  }));
}

// 本体の位置と方向 → ブラウザから見たボタンの番号(null は、なし。方向は null なら自動)
export function wiringOf(cfg) {
  const saved = own(cfg?.wiring, layoutId(cfg));
  const names = [...Object.keys(LAYOUTS[layoutId(cfg)].buttons), ...Object.keys(DIRS)];
  return Object.fromEntries(names.map((name) => {
    const n = own(saved, name);
    return [name, n === undefined ? INDEX[name] ?? null : Number.isInteger(n) && n >= 0 && n < 64 ? n : null];
  }));
}

// 入力表示の絵。録画を読むときにも、この形のまま使う(controller-log.json に残す)
// { layout, scheme, width, stick, parts: [{ id, dir か keys, label, name, x, y, w, h }] }
export function drawing(cfg) {
  const layout = LAYOUTS[layoutId(cfg)];
  const { actions } = SCHEMES[schemeId(cfg)];
  const chosen = actionsOf(cfg);
  const at = ([x, y, w, h]) => ({ x, y, w, h });
  const dirs = Object.entries(layout.dirs || {}).map(([dir, b]) => ({ id: dir, dir, label: DIRS[dir], name: DIRS[dir], ...at(b) }));
  const buttons = Object.entries(layout.buttons).filter(([place]) => chosen[place] || !EXTRA.includes(place)).map(([place, b]) => {
    const a = actions.find((x) => x.key === chosen[place]);
    return { id: place, keys: a?.keys || [], label: a?.label || '', name: a?.name || 'なし', ...at(b) };
  });
  return { layout: layoutId(cfg), scheme: schemeId(cfg), width: EXTRA.some((p) => chosen[p]) ? layout.extraWidth : layout.width, stick: layout.stick || null, parts: [...dirs, ...buttons] };
}

function pressed(b) {
  return Boolean(b && (b.pressed || b.value > 0.5));
}

// 方向を「テンキー表記」(1〜9、5 はニュートラル)で返す。右向き(1P 側)として数える。
// dirs は、覚えさせた方向のボタンの番号と、↑ を割り当てたボタンが押されているか { up, down, left, right, jump }
export function readDirection(gp, deadzone = 0.5, dirs = {}) {
  if (!gp) return 5;
  const b = gp.buttons || [];
  const learned = (k) => Number.isInteger(dirs[k]) && pressed(b[dirs[k]]);
  let up = learned('up') || Boolean(dirs.jump);
  let down = learned('down');
  let left = learned('left');
  let right = learned('right');
  if (b.length > 15) {
    // 十字キーの番号がほかの役に使われていれば、そちらを優先する
    const free = (i) => !(dirs.used || []).includes(i) && pressed(b[i]);
    up = up || free(12);
    down = down || free(13);
    left = left || free(14);
    right = right || free(15);
  }
  const ax = gp.axes || [];
  if (Math.abs(ax[0] || 0) > deadzone) (ax[0] < 0 ? (left = true) : (right = true));
  if (Math.abs(ax[1] || 0) > deadzone) (ax[1] < 0 ? (up = true) : (down = true));
  // 標準でない並びのコントローラーは、十字キーが「ハット」として axes[9] に出ることがある
  if (gp.mapping !== 'standard' && ax.length > 9 && Math.abs(ax[9]) <= 1.0001) {
    const idx = Math.round((ax[9] + 1) / (2 / 7));
    const hat = [[1, 0, 0, 0], [1, 0, 0, 1], [0, 0, 0, 1], [0, 1, 0, 1], [0, 1, 0, 0], [0, 1, 1, 0], [0, 0, 1, 0], [1, 0, 1, 0]][idx];
    if (hat) {
      up = up || Boolean(hat[0]);
      down = down || Boolean(hat[1]);
      left = left || Boolean(hat[2]);
      right = right || Boolean(hat[3]);
    }
  }
  const x = (right ? 1 : 0) - (left ? 1 : 0);
  const y = (up ? 1 : 0) - (down ? 1 : 0);
  return 5 + x + 3 * y;
}

// 入力の履歴では、クラシックの同時押しのボタンを元のボタンに分ける(DI → 強P・強K)。
// モダンは分けない: 投げと弱+中は別のもので、同時押しで何が出るかも、押したボタンだけでは決まらない
const SPLIT = { DI: ['HP', 'HK'], DP: ['MP', 'MK'] };
// 押している絵の部品 → 履歴に出すボタン [{ label, tone }]。並びは actions の順
function historyOf(scheme, down) {
  const { actions } = SCHEMES[scheme];
  const split = (p) => p.keys.flatMap((k) => SPLIT[k] || [k]);
  const whole = (p) => actions.filter((a) => a.label === p.label).map((a) => a.key);
  const keys = new Set(down.flatMap(scheme === 'classic' ? split : whole));
  return actions.filter((a) => keys.has(a.key) && a.key !== 'UP').map((a) => ({ label: a.label, tone: toneOf(scheme, a.keys) }));
}

// いまの入力 { dir, on: 光らせる絵の id(Set), history: 履歴に出すボタン }
export function readPad(gp, cfg, art = drawing(cfg)) {
  const wiring = wiringOf(cfg);
  const down = art.parts.filter((p) => p.keys && Number.isInteger(wiring[p.id]) && pressed(gp?.buttons?.[wiring[p.id]]));
  const jump = down.some((p) => p.keys.includes('UP'));
  const { up, down: low, left, right } = wiring;
  const dir = readDirection(gp, Number(cfg?.deadzone) || 0.5, { up, down: low, left, right, jump, used: Object.values(wiring).filter(Number.isInteger) });
  const [dx, dy] = OFFSET[dir];
  const lit = { left: dx < 0, right: dx > 0, up: dy < 0, down: dy > 0 };
  const on = new Set([...down.map((p) => p.id), ...art.parts.filter((p) => p.dir && lit[p.dir]).map((p) => p.id)]);
  const [ax = 0, ay = 0, bx = 0, by = 0] = gp?.axes || [];
  return { dir, on, tilt: { L3: [ax, ay], R3: [bx, by] }, history: historyOf(art.scheme, down) };
}

// ボタンの色の種類。置いた場所ではなく、技で決める(色は device.css)。同時押しは、どの強さでもないので白
const TONES = { L: 'light', M: 'medium', H: 'heavy', SP: 'special', AUTO: 'assist' };
export function toneOf(scheme, keys) {
  if (keys.length !== 1) return 'other';
  if (scheme === 'modern') return TONES[keys[0]] || 'other';
  // クラシックは、パンチとキックではなく強さで分ける
  return (/^[LMH][PK]$/.test(keys[0]) && TONES[keys[0][0]]) || 'other';
}

// 絵を描く。返り値の show({ dir, on }) で光らせる。onPick があれば、ボタンを押して選べる
export function drawDevice(root, art, { onPick } = {}) {
  const node = (cls, { x, y, w, h }, text = '', tag = 'div') => {
    const n = document.createElement(tag);
    n.className = cls;
    n.textContent = text;
    Object.assign(n.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
    root.append(n);
    return n;
  };
  root.textContent = '';
  root.style.width = `${art.width}px`;
  root.classList.toggle('pad', art.layout === 'pad');
  let ball = null;
  if (art.stick) {
    const { x, y, size, ball: b } = art.stick;
    const gate = node('gate', { x, y, w: size, h: size });
    ball = document.createElement('div');
    ball.className = 'ball';
    Object.assign(ball.style, { width: `${b}px`, height: `${b}px`, margin: `${-b / 2}px 0 0 ${-b / 2}px` });
    gate.append(ball);
  }
  // パッドのスティックの頭。技を割り当てた側には、ボタンが出るので置かない
  const thumbs = art.layout !== 'pad' ? [] : EXTRA.filter((id) => !art.parts.some((p) => p.id === id)).map((id) => {
    const [x, y, w, h] = LAYOUTS.pad.buttons[id];
    return [id, node('thumb', { x: x + 5, y: y + 5, w: w - 10, h: h - 10 })];
  });
  const nodes = art.parts.map((p) => {
    const cls = p.dir ? `dirbtn ${p.dir}` : `btn ${toneOf(art.scheme, p.keys)} at-${p.id}${/^[LMH][PK]?$/.test(p.label) || /^[弱中強]$/.test(p.label) ? '' : ' extra'}${p.label.length > 2 && /[弱中強]/.test(p.label) ? ' long' : ''}`;
    const n = node(cls, p, p.label, onPick && !p.dir ? 'button' : 'div');
    n.title = p.name;
    if (onPick && !p.dir) {
      n.type = 'button';
      n.setAttribute('aria-label', `${LAYOUTS[art.layout].names[p.id]}: ${p.name}`);
      n.addEventListener('click', () => onPick(p.id));
    }
    return [p.id, n];
  });
  return ({ dir = 5, on = new Set(), tilt = {} }) => {
    if (ball) {
      const [dx, dy] = OFFSET[dir];
      ball.style.transform = `translate(${dx * art.stick.move}px, ${dy * art.stick.move}px)`;
      ball.classList.toggle('moved', dir !== 5);
    }
    for (const [id, n] of thumbs) n.style.transform = `translate(${(tilt[id] || [0, 0]).map((v) => `${Math.round(Math.max(-1, Math.min(1, v)) * 6)}px`).join()})`;
    for (const [id, n] of nodes) n.classList.toggle('on', on.has(id));
  };
}

// いま押されているボタンの番号(覚えさせるときに使う)
export const pressedIndexes = (gp) => [...(gp?.buttons || [])].flatMap((b, i) => (pressed(b) ? [i] : []));

// このツールが読んだ値([ボタン, LT, RT, 左の横, 左の縦, 右の横, 右の縦])を、ブラウザのコントローラーと同じ形にする
const XBITS = [0x1000, 0x2000, 0x4000, 0x8000, 0x100, 0x200, 'lt', 'rt', 0x20, 0x10, 0x40, 0x80, 1, 2, 4, 8];
export function fromXinput(list) {
  if (!Array.isArray(list)) return null;
  const [bits, lt, rt, ...sticks] = list;
  const pull = { lt, rt };
  const [lx, ly, rx, ry] = sticks.map((v) => Math.max(-1, Math.min(1, v / 32)));
  return {
    id: 'XInput',
    mapping: 'standard',
    buttons: XBITS.map((b) => (typeof b === 'string' ? { pressed: pull[b] > 30, value: pull[b] / 255 } : { pressed: Boolean(bits & b), value: bits & b ? 1 : 0 })),
    axes: [lx, -ly, rx, -ry], // XInput は上がプラス、ブラウザは下がプラス
  };
}

// 一番最近さわられたコントローラー
export function activeGamepad(prefer = null) {
  const pads = [...(navigator.getGamepads?.() || [])].filter(Boolean);
  if (!pads.length) return null;
  if (prefer !== null && pads[prefer]) return pads[prefer];
  return pads.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))[0];
}
