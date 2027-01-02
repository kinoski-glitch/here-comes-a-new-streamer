// 配信の画面(シーン「配信者現る」と「配信者現る 離席中」)を Streamlabs に作る。
// 今あるシーンは書きかえない・消さない。横(Twitch)と縦(X)の項目は、必ず1組にして作る。
import { AFK_SCENE_NAME, SCENE_NAME } from '../names.js';
import { createLogger } from '../util/log.js';

const log = createLogger('配信の画面');

export { AFK_SCENE_NAME, SCENE_NAME };

// 位置を決めるときの画面の大きさ。本物の大きさには、割合で合わせる
export const DESIGN = { horizontal: { w: 1920, h: 1080 }, vertical: { w: 1080, h: 1920 } };

// 大きさがまだわからないとき(アプリが動いていないなど)の仮の大きさ
const GUESS = { w: 1920, h: 1080 };

const CSS = 'body { background-color: rgba(0, 0, 0, 0); margin: 0px auto; overflow: hidden; }';

// 奥にあるものから順に。h: 横画面、v: 縦画面 の [左, 上, 幅, 高さ](ないほうは隠す)
// have: 使う人が前から使っているソースの名前。live: 映ってからでないと大きさがわからないもの
export const LAYOUT = [
  { name: '背景', page: 'background.html', size: [1920, 1080], h: [0, 0, 1920, 1080] },
  { name: '背景(縦)', page: 'background.html?layout=vertical', size: [1080, 1920], v: [0, 0, 1080, 1920] },
  { name: 'ゲーム画面', game: true, what: 'ゲーム画面(SF6)', live: true, h: [24, 24, 1440, 810], v: [0, 348, 1080, 608] },
  { name: '題名(縦)', page: 'title.html', size: [1032, 70], v: [24, 130, 1032, 70] },
  { name: '入力表示', page: 'input.html', size: [1440, 198], fps: 60, h: [24, 858, 1440, 198] },
  { name: '入力表示(縦)', page: 'input.html', size: [1032, 198], fps: 60, v: [24, 972, 1032, 198] },
  { name: '時計', page: 'clock.html', size: [408, 100], h: [1488, 24, 408, 100], v: [24, 212, 510, 125] },
  { name: 'MR', page: 'mr.html', size: [408, 84], h: [1488, 132, 408, 84], v: [546, 222, 510, 105] },
  { name: '視聴者数(Twitch)', page: 'viewers.html', size: [244, 68], h: [1488, 222, 244, 68], v: [24, 1186, 280, 78] },
  { have: 'Hyperate', what: '心拍(Hyperate)', h: [1738, 226, 154, 60], v: [316, 1190, 200, 66] },
  // 見出し(label=1)は、出どころを示すために消さない
  { name: 'チャット(Twitch)', page: 'chat.html?platforms=twitch&label=1', size: [408, 336], h: [1488, 304, 408, 336] },
  { name: 'チャット(Twitch・縦)', page: 'chat.html?platforms=twitch&label=1', size: [500, 440], v: [24, 1272, 500, 440] },
  { have: 'VSeeFace', what: 'アバター(VSeeFace)', avatar: true, live: true, cover: true, h: [1488, 652, 408, 404], v: [540, 1380, 530, 540] },
  // 2つ作ると音が二重に鳴るので、1つを両方に置く
  { name: 'アラート', page: 'alerts.html', size: [1920, 1080], fps: 60, h: [0, 0, 1920, 1080], v: [0, 348, 1080, 608] },
  { name: '状態表示', page: 'status.html', size: [1920, 1080], h: [0, 0, 1920, 1080] },
  { name: '状態表示(縦)', page: 'status.html', size: [1080, 1920], v: [0, 0, 1080, 1920] },
  // 離席中のシーンでも読み上げが続くように、これだけは動かしたままにする
  { name: '読み上げ音声', page: 'tts.html', size: [320, 60], keep: true, h: [0, 0, 320, 60], v: [0, 0, 320, 60] },
];

// 離席中の画面。時計などは、ふだんの画面と同じ場所に、同じソースを置く(切りかわっても動かないように)
const same = (name) => LAYOUT.find((x) => x.name === name);
export const AFK_LAYOUT = [
  { name: '離席', page: 'afk.html', size: [1920, 1080], h: [0, 0, 1920, 1080] },
  { name: '離席(縦)', page: 'afk.html?layout=vertical', size: [1080, 1920], v: [0, 0, 1080, 1920] },
  same('題名(縦)'),
  same('時計'),
  same('MR'),
  same('視聴者数(Twitch)'),
  { name: '離席のチャット(Twitch)', page: 'chat.html?platforms=twitch&label=1', size: [408, 752], h: [1488, 304, 408, 752] },
  { name: '離席のチャット(Twitch・縦)', page: 'chat.html?platforms=twitch&label=1', size: [1032, 440], v: [24, 1272, 1032, 440] },
  same('アラート'),
];

const PAGES = [...new Set([...LAYOUT, ...AFK_LAYOUT])];

// SF6 の窓だけを映す。窓の「題名:種類:実行ファイル」で、合わせるのは実行ファイルの名前(priority 2)
export const GAME_CAPTURE = {
  capture_mode: 'window',
  window: 'Street Fighter 6:via:StreetFighter6.exe',
  priority: 2,
  capture_cursor: false,
  capture_overlays: false,
  allow_transparency: false,
};

// アバターのソフト。シーンに同じ名前のソースがなければ、この窓だけを映すものを作る。シルエットは、ソフトの代わりに置く「NO IMAGE」の絵
const AVATARS = {
  vseeface: { have: 'VSeeFace', what: 'アバター(VSeeFace)', capture: { ...GAME_CAPTURE, window: 'VSeeFace:UnityWndClass:VSeeFace.exe', allow_transparency: true } },
  vts: { have: 'VTube Studio', what: 'アバター(VTube Studio)', capture: { ...GAME_CAPTURE, window: 'VTube Studio:UnityWndClass:VTube Studio.exe', allow_transparency: true } },
  silhouette: { have: null, name: 'シルエット', host: 'face', page: 'silhouette.html', size: [400, 400], live: false, cover: false },
};

// 並びの中のアバターを、選んだソフト(launch.avatar)のものにする。選んでいなければ VSeeFace
export const withAvatar = (layout, kind) => layout.map((x) => (x.avatar ? { ...x, ...(AVATARS[kind] || AVATARS.vseeface) } : x));

export const sourceName = (item) => item.have || `${SCENE_NAME} ${item.name}`;

// オーバーレイごとに名前を変える。同じ名前だと、つなぎっぱなしにできるのが全部で 6 本までになる
export function browserSettings(item, port) {
  return {
    url: `http://ov-${item.host || PAGES.indexOf(item) + 1}.localhost:${port}/overlay/${item.page}`,
    width: item.size[0],
    height: item.size[1],
    fps_custom: Boolean(item.fps),
    fps: item.fps || 30,
    css: CSS,
    shutdown: !item.keep,
    restart_when_active: false,
    // 音は PC の音として鳴らす(使う人にも聞こえ、Desktop Audio が拾って配信に乗る)
    reroute_audio: false,
  };
}

// ソースの大きさ(px)を、枠に合わせた位置・倍率・切りぬきにする。
// ふつうは枠の中におさめて中央に。cover は枠いっぱいに広げ、はみ出す左右と下を切りぬく(頭を切らない)。
// cover が 'middle' なら、上下も同じだけ切る(ゲーム用)
export function placeIn(box, size, scale, cover = false) {
  const [x, y, w, h] = box.map((n) => n * scale);
  const s = cover ? Math.max(w / size.w, h / size.h) : Math.min(w / size.w, h / size.h);
  const crop = { top: 0, bottom: 0, left: 0, right: 0 };
  let position;
  if (cover) {
    crop.left = crop.right = Math.max(0, Math.round((size.w - w / s) / 2));
    const over = Math.max(0, size.h - h / s);
    crop.top = cover === 'middle' ? Math.round(over / 2) : 0;
    crop.bottom = Math.round(over) - crop.top;
    position = { x, y };
  } else {
    position = { x: x + (w - size.w * s) / 2, y: y + (h - size.h * s) / 2 };
  }
  return { position, scale: { x: s, y: s }, crop, rotation: 0 };
}

// 項目ごとの切り方。横と縦でちがうときは crop に書く
export const coverOf = (item, key) => item.crop?.[key] ?? item.cover ?? false;

const near = (a, b) => Math.abs((Number(a) || 0) - (Number(b) || 0)) < 0.01;
const samePlace = (a, b) =>
  Boolean(a?.position && a.scale && a.crop) &&
  near(a.position.x, b.position.x) && near(a.position.y, b.position.y) && near(a.scale.x * 1000, b.scale.x * 1000) && near(a.scale.y * 1000, b.scale.y * 1000) &&
  ['top', 'bottom', 'left', 'right'].every((k) => near(a.crop[k], b.crop[k])) && near(a.rotation, b.rotation);

// ぼかしは「小さく縮める」と「元の大きさに戻す」の2つ
export const BLUR = [
  { name: 'ネタバレ隠し 1', settings: () => ({ resolution: '32x18', sampling: 'area', undistort: false }) },
  { name: 'ネタバレ隠し 2', settings: ({ w, h }) => ({ resolution: `${w}x${h}`, sampling: 'bicubic', undistort: false }) },
];

export class SceneBuilder {
  // backup: シーンの保存ファイルを写す関数。写した場所を返す
  // onAfkScene: 離席中のシーンを作ったあとに、その名前で呼ぶ / avatar: 使うアバターのソフト(launch.avatar)を返す関数
  constructor({ streamlabs, bus, port, backup, avatar = () => 'vseeface', onAfkScene = () => {}, sizeWaitMs = 5000, stepMs = 500 }) {
    this.streamlabs = streamlabs;
    this.bus = bus;
    this.port = port;
    this.backup = backup;
    this.avatar = avatar;
    this.onAfkScene = onAfkScene;
    this.sizeWaitMs = sizeWaitMs;
    this.stepMs = stepMs;
    this.running = false;
  }

  call(...args) {
    return this.streamlabs.call(...args);
  }

  // 同時に2つ動かさない。配信中は画面が切りかわるので動かさない
  async exclusive(fn) {
    if (!this.streamlabs.connected) throw new Error('Streamlabs につながっていません。Streamlabs を起動してください');
    if (this.running) throw new Error('いま作っているところです。少し待ってください');
    this.running = true;
    try {
      const model = await this.call('StreamingService', 'getModel');
      const sides = [model?.status?.horizontal, model?.status?.vertical, { streaming: model?.streamingStatus, recording: model?.recordingStatus }];
      const busy = (v) => v && v !== 'offline';
      if (this.bus.state.streaming || this.bus.state.recording || sides.some((x) => busy(x?.streaming) || busy(x?.recording))) {
        throw new Error('配信中・録画中は、画面が切りかわってしまうのでできません。終わってから押してください');
      }
      return await fn();
    } finally {
      this.running = false;
    }
  }

  async scales() {
    const r = await this.call('VideoSettingsService', 'baseResolutions');
    const out = {};
    for (const [d, design] of Object.entries(DESIGN)) {
      const w = Number(r?.[d]?.baseWidth);
      const h = Number(r?.[d]?.baseHeight);
      if (!(w > 0 && h > 0)) throw new Error('Streamlabs の画面の大きさを読めませんでした');
      out[d] = Math.min(w / design.w, h / design.h);
    }
    return out;
  }

  build() {
    return this.exclusive(async () => {
      const scenes = await this.call('ScenesService', 'getScenes');
      const todo = [[SCENE_NAME, withAvatar(LAYOUT, this.avatar())], [AFK_SCENE_NAME, AFK_LAYOUT]].filter(([name]) => !scenes.some((s) => s.name === name));
      if (!todo.length) {
        throw new Error(`「${SCENE_NAME}」と「${AFK_SCENE_NAME}」というシーンが、もうあります。作り直すときは、Streamlabs でそのシーンを消してから押してください`);
      }
      const { made, backup, missing, scales } = await this.make(todo);
      let unseen = [];
      if (made[SCENE_NAME]) {
        await this.call('ScenesService', 'makeSceneActive', made[SCENE_NAME]);
        unseen = await this.fitLive(made[SCENE_NAME], scales);
      }
      if (made[AFK_SCENE_NAME]) this.onAfkScene(AFK_SCENE_NAME);
      const names = Object.keys(made);
      log.info(`Streamlabs にシーン${names.map((n) => `「${n}」`).join('と')}を作りました`);
      return { made: names, backup, missing, unseen };
    });
  }

  // シーンを足す。todo: [シーンの名前, 並び] の一覧
  async make(todo) {
    const maps = await this.call('SceneCollectionsService', 'sceneNodeMaps');
    if (!maps || !Object.keys(maps).length) throw new Error('Streamlabs の「デュアル出力」(横と縦を同時に出す機能)がオンになっていません。オンにしてから押してください');
    const scales = await this.scales();
    const backup = await this.backup();
    log.info(`今のシーンを写しました: ${backup}`);

    const undo = [];
    const missing = [];
    const made = {};
    try {
      for (const [name, layout] of todo) {
        const { id } = await this.call('ScenesService', 'createScene', name);
        made[name] = id;
        undo.push(() => this.call('ScenesService', 'removeScene', id));
        undo.push(() => this.call('SceneCollectionsService', 'removeNodeMap', id));
        missing.push(...(await this.fill(id, layout, scales, undo)));
      }
    } catch (err) {
      // 足しかけたものだけを消す(シーン → 使われなくなったソースの順)
      for (const fn of undo) await fn().catch(() => {});
      throw err;
    }
    return { made, backup, missing, scales };
  }

  // 名前と並びを渡して、シーンを1つ足す(試し用のシーン)
  addScene(name, layout) {
    return this.addScenes([[name, layout]]);
  }

  // いくつかをまとめて足す。途中で失敗したら、全部を取りやめる。画面に出すのは、最後のもの
  addScenes(todo) {
    return this.exclusive(async () => {
      const scenes = await this.call('ScenesService', 'getScenes');
      const have = todo.find(([name]) => scenes.some((s) => s.name === name));
      if (have) throw new Error(`「${have[0]}」というシーンが、もうあります`);
      const { made, backup, missing } = await this.make(todo);
      const names = todo.map(([name]) => name);
      await this.call('ScenesService', 'makeSceneActive', made[names.at(-1)]);
      log.info(`Streamlabs にシーン${names.map((n) => `「${n}」`).join('と')}を作りました`);
      return { made: names, backup, missing, unseen: [] };
    });
  }

  // 1つのシーンの中だけを、並びに合わせて動かす。ちがう所だけを変えるので、配信中でも使う
  async arrange(name, layout) {
    const scene = (await this.call('ScenesService', 'getScenes')).find((s) => s.name === name);
    if (!scene) return null;
    const scales = await this.scales();
    const sources = await this.call('SourcesService', 'getSources');
    const items = await this.call(`Scene[${JSON.stringify(scene.id)}]`, 'getItems');
    const unseen = new Set();
    for (const item of layout) {
      const src = sources.find((s) => s.name === sourceName(item));
      if (!src) continue;
      const size = item.size ? { w: item.size[0], h: item.size[1] } : src.width > 0 && src.height > 0 ? { w: src.width, h: src.height } : null;
      for (const it of items.filter((i) => i.sourceId === src.sourceId)) {
        const [display, key] = it.display === 'vertical' ? ['vertical', 'v'] : ['horizontal', 'h'];
        const box = item[key];
        const res = this.itemRes(scene.id, it.sceneItemId, src.sourceId);
        if (box && !size) unseen.add(item.what);
        else if (box) {
          const to = placeIn(box, size, scales[display], coverOf(item, key));
          if (!samePlace(it.transform, to)) await this.call(res, 'setTransform', to);
        }
        if (Boolean(it.visible) !== Boolean(box)) await this.call(res, 'setVisibility', Boolean(box));
      }
    }
    return { unseen: [...unseen] };
  }

  async findSource(name) {
    return (await this.call('SourcesService', 'getSources')).find((s) => s.name === name) || null;
  }

  async setSource(name, settings) {
    const src = await this.findSource(name);
    if (src) await this.call(`Source[${JSON.stringify(src.sourceId)}]`, 'updateSettings', settings);
  }

  async blurFilters(sourceId) {
    const list = (await this.call('SourceFiltersService', 'getFilters', sourceId)) || [];
    return BLUR.map((b) => list.find((f) => f.name === b.name) || null);
  }

  async isBlurred(name) {
    const src = await this.findSource(name);
    return Boolean(src) && (await this.blurFilters(src.sourceId)).every((f) => f?.visible);
  }

  // ぼかせたら true。映っていないとき(大きさがわからないとき)は、ぼかさずに false
  async setBlur(name, on) {
    const src = await this.findSource(name);
    if (!src) return false;
    const have = await this.blurFilters(src.sourceId);
    if (on && !(src.width > 0 && src.height > 0)) return false;
    // もう両方あるときは、戻すほうから入れる(小さく縮んだ絵が、一瞬でも出ないように)
    const order = [...BLUR.entries()];
    if (on && have.every(Boolean)) order.reverse();
    for (const [i, b] of order) {
      if (on && have[i]?.visible) continue;
      if (on && !have[i]) await this.call('SourceFiltersService', 'add', src.sourceId, 'scale_filter', b.name, b.settings({ w: src.width, h: src.height }));
      else if (on) await this.call('SourceFiltersService', 'setSettings', src.sourceId, b.name, b.settings({ w: src.width, h: src.height }));
      if (have[i] && have[i].visible !== on) await this.call('SourceFiltersService', 'setVisibility', src.sourceId, b.name, on);
    }
    return on && (await this.isBlurred(name));
  }

  async fill(sceneId, layout, scales, undo) {
    const sources = await this.call('SourcesService', 'getSources');
    const sceneRes = `Scene[${JSON.stringify(sceneId)}]`;
    const missing = [];
    const ids = { horizontal: [], vertical: [] };
    for (const item of layout) {
      // 同じ名前のソースがあれば、それを置く(もう1つのシーンと分けあう)
      let src = sources.find((s) => s.name === sourceName(item));
      if (!src && item.have && !item.capture) {
        missing.push(item.what);
        continue;
      }
      if (!src) {
        const [type, settings] = item.monitor ? ['monitor_capture', item.monitor] : item.game || item.capture ? ['game_capture', item.capture || GAME_CAPTURE] : ['browser_source', browserSettings(item, this.port)];
        src = await this.call('SourcesService', 'createSource', sourceName(item), type, settings);
        const { sourceId: id } = src;
        undo.push(() => this.call('SourcesService', 'removeSource', id));
      }
      const { sourceId } = src;
      let size = GUESS;
      if (item.size) size = { w: item.size[0], h: item.size[1] };
      else if (src.width > 0 && src.height > 0) size = { w: src.width, h: src.height };
      // SF6 はふつう全画面で遊ぶので、あとから起動しても合うよう、横画面と同じ大きさとみなす
      else if (item.game) size = { w: DESIGN.horizontal.w * scales.horizontal, h: DESIGN.horizontal.h * scales.horizontal };
      const pair = {};
      for (const [display, key] of [['horizontal', 'h'], ['vertical', 'v']]) {
        const box = item[key];
        const initialTransform = placeIn(box || [0, 0, size.w, size.h], size, box ? scales[display] : 1, coverOf(item, key));
        const made = await this.call(sceneRes, 'addSource', sourceId, { display, select: false, initialTransform });
        pair[display] = made.sceneItemId;
        ids[display].push(made.sceneItemId);
        if (!box) await this.call(this.itemRes(sceneId, made.sceneItemId, sourceId), 'setVisibility', false);
      }
      await this.call('SceneCollectionsService', 'createNodeMapEntry', sceneId, pair.horizontal, pair.vertical);
    }
    // 手前にあるものほど先。横を全部、縦を全部の順にそろえる
    await this.call(sceneRes, 'setNodesOrder', [...ids.horizontal.reverse(), ...ids.vertical.reverse()]);
    return missing;
  }

  itemRes(sceneId, itemId, sourceId) {
    return `SceneItem${JSON.stringify([sceneId, itemId, sourceId])}`;
  }

  // 映ってから大きさがわかるもの(ゲーム・アバター)の位置を合わせる。大きさがわからなかったものの名前を返す
  async fitLive(sceneId, scales) {
    let waiting = withAvatar(LAYOUT, this.avatar()).filter((x) => x.live);
    const end = Date.now() + this.sizeWaitMs;
    for (;;) {
      const sources = await this.call('SourcesService', 'getSources');
      const items = await this.call(`Scene[${JSON.stringify(sceneId)}]`, 'getItems');
      const left = [];
      for (const item of waiting) {
        const src = sources.find((s) => s.name === sourceName(item));
        if (!src) continue;
        if (!(src.width > 0 && src.height > 0)) {
          left.push(item);
          continue;
        }
        const size = { w: src.width, h: src.height };
        for (const made of items.filter((i) => i.sourceId === src.sourceId)) {
          const display = made.display === 'vertical' ? 'vertical' : 'horizontal';
          const box = item[display === 'vertical' ? 'v' : 'h'];
          await this.call(this.itemRes(sceneId, made.sceneItemId, src.sourceId), 'setTransform', placeIn(box, size, scales[display], item.cover));
        }
      }
      waiting = left;
      if (!waiting.length || Date.now() >= end) return waiting.map((x) => x.what);
      await new Promise((r) => setTimeout(r, this.stepMs));
    }
  }

  // VSeeFace をあとから起動したときなどに、ゲームとアバターの位置だけを合わせ直す
  fit() {
    return this.exclusive(async () => {
      const scenes = await this.call('ScenesService', 'getScenes');
      const scene = scenes.find((s) => s.name === SCENE_NAME);
      if (!scene) throw new Error(`Streamlabs に「${SCENE_NAME}」というシーンがありません。先に「配信の画面を作る」を押してください`);
      const scales = await this.scales();
      await this.call('ScenesService', 'makeSceneActive', scene.id);
      return { scene: SCENE_NAME, unseen: await this.fitLive(scene.id, scales) };
    });
  }
}
