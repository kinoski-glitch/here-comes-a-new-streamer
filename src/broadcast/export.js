// 選んだ並びを、Streamlabs・OBS のシーンとして書き出す。
// 使う配信ソフトに選んでいなくても、作るあいだだけつなぐ。今あるシーンと、このツールの設定は変えない。
import { SCENE_NAME } from '../names.js';
import { GAME_CAPTURE, browserSettings, sourceName, withAvatar } from '../streamlabs/scene.js';
import { FULL, cutsSides, gameCapture, shared } from './trial.js';
import { createLogger } from '../util/log.js';

const log = createLogger('レイアウト');
const TIMING = { connectMs: 6000, seeMs: 5000, stepMs: 500 };
const SCREEN = /^screen(-|$)/; // 画面の共有の並び

// 横にも縦にも出さないものは外す。null の向きは、書かない
const placed = (items) => items
  .map(({ h, v, ...x }) => ({ ...x, ...(h && { h }), ...(v && { v }) }))
  .filter((x) => x.h || x.v);

// 並びを、シーンを作る部分が使う形にする。奥にあるものから順に。
// label: 並びの名前 / q: ページに渡す並びの指定 / exe: 映すゲーム(null なら、窓は空のまま) / screen: 画面をまるごと映す
export function exportItems({ horizontal: h, vertical: v }, { label, q, exe, screen, avatar }) {
  const game = { what: screen ? 'パソコンの画面' : 'ゲーム画面', h: h.game, v: v.game, crop: { h: cutsSides(h.game), v: cutsSides(v.game) } };
  return withAvatar(placed([
    { name: `${label} 下地`, host: 'e1', page: `stage.html?layer=back&${q}`, size: [1920, 1080], h: FULL.h },
    { name: `${label} 下地(縦)`, host: 'e2', page: `stage.html?layer=back&display=vertical&${q}`, size: [1080, 1920], v: FULL.v },
    screen
      ? { ...game, name: `${label} 映す画面`, monitor: { capture_cursor: true } }
      : { ...game, name: `${label} ゲーム画面`, game: true, capture: exe ? gameCapture(exe) : { ...GAME_CAPTURE, window: '' } },
    { ...shared('VSeeFace'), h: h.avatar, v: v.avatar },
    { ...shared('Hyperate'), h: h.heart, v: v.heart },
    { name: `${label} 部品`, host: 'e3', page: `stage.html?layer=front&${q}`, size: [1920, 1080], fps: 60, h: FULL.h },
    // アラートの音が二重にならないよう、縦は鳴らさない
    { name: `${label} 部品(縦)`, host: 'e4', page: `stage.html?layer=front&display=vertical&quiet=1&${q}`, size: [1080, 1920], v: FULL.v },
    shared('読み上げ音声'),
  ]), avatar);
}

export const afkItems = (label, q) => [
  { name: `${label} 離席`, host: 'e5', page: `stage.html?scene=afk&${q}`, size: [1920, 1080], h: FULL.h },
  { name: `${label} 離席(縦)`, host: 'e6', page: `stage.html?scene=afk&display=vertical&quiet=1&${q}`, size: [1080, 1920], v: FULL.v },
];

export class SceneExport {
  // builders: 配信ソフトの id → シーンを作る部分 / exe: いま遊んでいるゲーム / exeFor: カテゴリーの名前から、そのゲーム / off: お試し
  constructor({ software, bus, layouts, builders, port, exe, exeFor, off = false, timing = {} }) {
    Object.assign(this, { software, bus, layouts, builders, port, exe, exeFor, off });
    this.timing = { ...TIMING, ...timing };
    this.running = false;
  }

  async run({ software: id, kind, id: layoutId, afk = false }) {
    const app = ['streamlabs', 'obs'].includes(id) && this.software.list.find((s) => s.id === id);
    if (!app) throw new Error('書き出す先を選んでください');
    if (!['title', 'genre'].includes(kind) || !this.layouts.ids(kind).includes(layoutId)) throw new Error('その並びは見つかりません');
    if (this.off) throw new Error('お試しの画面では、シーンを作れません');
    if (this.running) throw new Error('いま作っているところです。少し待ってください');
    this.running = true;
    try {
      await this.connect(app);
      return await this.make(this.builders[id], kind, layoutId, afk);
    } finally {
      this.running = false;
      if (this.software.current !== app) app.stop();
    }
  }

  // 使う配信ソフトに選んでいないものは、ここでつなぐ
  async connect(app) {
    if (app.connected) return;
    let reason = null;
    const failed = (r) => (reason = r);
    app.on('failed', failed);
    try {
      if (this.software.current !== app) app.start();
      const end = Date.now() + this.timing.connectMs;
      while (!app.connected && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
    } finally {
      app.off('failed', failed);
    }
    if (!app.connected) throw new Error(reason || `${app.name} につながりませんでした。${app.name} を起動してから、もう一度押してください`);
  }

  // 映すゲーム。わからなければ null
  gameFor(kind, id, view) {
    const category = this.bus.state.game?.current?.category;
    if (kind === 'title') {
      const own = this.layouts.read('title', id, true) || this.layouts.read('title', id);
      return own.categories.includes(category) ? this.exe() : this.exeFor(own.categories);
    }
    return category && this.layouts.resolve({ category }).genre === view.genre ? this.exe() : null;
  }

  async make(builder, kind, id, afk) {
    const view = this.layouts.resolve({ [kind]: id });
    const label = view.names.at(-1);
    const q = `${kind}=${id}`;
    const screen = SCREEN.test(view.genre || '');
    const exe = screen ? null : this.gameFor(kind, id, view);
    const items = exportItems(view, { label, q, exe, screen, avatar: builder.avatar?.() });
    const todo = [[`${SCENE_NAME} ${label}`, items]];
    if (afk) todo.unshift([`${SCENE_NAME} ${label} 離席中`, afkItems(label, q)]); // 最後に作ったほうが、配信ソフトの画面に出る
    const out = { made: [], fitted: [], missing: [], unseen: [], pick: null, source: null };
    const fresh = [];
    for (const [name, list] of todo) {
      if (await builder.arrange(name, list)) out.fitted.push(name);
      else fresh.push([name, list]);
    }
    if (fresh.length) {
      const r = await builder.addScenes(fresh);
      out.made = r.made;
      out.missing = [...new Set(r.missing)];
    }
    // 前に作ったソースが残っていても、今の番号のページを出す。窓は、自分で選びなおしているかもしれないので変えない
    for (const item of todo.flatMap(([, list]) => list)) if (item.host) await builder.setSource(sourceName(item), browserSettings(item, this.port));
    // ゲームとアバターの大きさは、映ってからわかる。窓がまだ決まっていないものは待たない
    const main = todo.at(-1)[0];
    const waiting = async () => (await builder.arrange(main, items)).unseen.filter((w) => exe || !['ゲーム画面', 'パソコンの画面'].includes(w));
    const end = Date.now() + this.timing.seeMs;
    out.unseen = await waiting();
    while (out.unseen.length && out.made.includes(main) && Date.now() < end) {
      await new Promise((r) => setTimeout(r, this.timing.stepMs));
      out.unseen = await waiting();
    }
    const target = items.find((x) => x.game || x.monitor);
    if (target && !exe && out.made.includes(main)) Object.assign(out, { pick: screen ? 'screen' : 'game', source: sourceName(target) });
    log.info(`並び「${label}」を書き出しました: ${[...out.made, ...out.fitted].join('、')}`);
    return out;
  }
}
