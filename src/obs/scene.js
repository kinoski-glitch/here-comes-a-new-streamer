// 配信の画面(シーン「配信者現る」と「配信者現る 離席中」)を OBS に作る。
// 並び方は Streamlabs と同じもの(streamlabs/scene.js の LAYOUT)の、横画面だけを使う。
// 今あるシーン・プロファイル・画質・配信キーは変えない。
import { AFK_LAYOUT, AFK_SCENE_NAME, BLUR, DESIGN, GAME_CAPTURE, LAYOUT, SCENE_NAME, browserSettings, coverOf, sourceName, withAvatar } from '../streamlabs/scene.js';
import { createLogger } from '../util/log.js';

const log = createLogger('配信の画面');
const TOP_LEFT = 5; // 位置の基準: 左上
const TOP = 4; // 枠の中では、上に寄せる(頭を切らない)

// OBS の「枠に合わせる」で置く。中身の大きさがあとで変わっても、枠に合ったままになる
export function boundsOf(box, scale, cover = false) {
  const [x, y, w, h] = box.map((n) => n * scale);
  return {
    positionX: x, positionY: y, alignment: TOP_LEFT, rotation: 0, scaleX: 1, scaleY: 1,
    boundsType: cover ? 'OBS_BOUNDS_SCALE_OUTER' : 'OBS_BOUNDS_SCALE_INNER',
    boundsAlignment: cover === true ? TOP : 0,
    boundsWidth: w, boundsHeight: h, cropToBounds: Boolean(cover),
  };
}

const samePlace = (now, to) => Boolean(now) && Object.entries(to).every(([k, v]) => (typeof v === 'number' ? Math.abs(now[k] - v) < 0.01 : now[k] === v || now[k] === undefined));

export class ObsSceneBuilder {
  // backup: シーンの保存ファイルを写す関数 / onScenes: 作ったあとに、いつものシーンと離席中のシーンの名前で呼ぶ / avatar: 使うアバターのソフト(launch.avatar)を返す関数
  constructor({ obs, bus, port, backup, avatar = () => 'vseeface', onScenes = () => {} }) {
    Object.assign(this, { obs, bus, port, backup, avatar, onScenes });
    this.running = false;
  }

  async exclusive(fn) {
    if (!this.obs.connected) throw new Error('OBS につながっていません。OBS を起動してください');
    if (this.running) throw new Error('いま作っているところです。少し待ってください');
    this.running = true;
    try {
      const [stream, record] = await Promise.all([this.obs.call('GetStreamStatus'), this.obs.call('GetRecordStatus')]);
      if (this.bus.state.streaming || this.bus.state.recording || stream.outputActive || record.outputActive) {
        throw new Error('配信中・録画中は、画面が切りかわってしまうのでできません。終わってから押してください');
      }
      return await fn();
    } finally {
      this.running = false;
    }
  }

  async scale() {
    const { baseWidth: w, baseHeight: h } = await this.obs.call('GetVideoSettings');
    if (!(w > 0 && h > 0)) throw new Error('OBS の画面の大きさを読めませんでした');
    return Math.min(w / DESIGN.horizontal.w, h / DESIGN.horizontal.h);
  }

  async sceneNames() {
    return (await this.obs.call('GetSceneList')).scenes.map((s) => s.sceneName);
  }

  build() {
    return this.exclusive(async () => {
      const names = await this.sceneNames();
      const todo = [[SCENE_NAME, withAvatar(LAYOUT, this.avatar())], [AFK_SCENE_NAME, AFK_LAYOUT]].filter(([name]) => !names.includes(name));
      if (!todo.length) throw new Error(`「${SCENE_NAME}」と「${AFK_SCENE_NAME}」というシーンが、もうあります。作り直すときは、OBS でそのシーンを消してから押してください`);
      const { made, backup, missing } = await this.make(todo);
      if (made.includes(SCENE_NAME)) await this.obs.call('SetCurrentProgramScene', { sceneName: SCENE_NAME });
      this.onScenes({ sceneMain: SCENE_NAME, sceneAfk: AFK_SCENE_NAME });
      log.info(`OBS にシーン${made.map((n) => `「${n}」`).join('と')}を作りました`);
      return { made, backup, missing, unseen: [] };
    });
  }

  // シーンを足す。todo: [シーンの名前, 並び] の一覧
  async make(todo) {
    const scale = await this.scale();
    const backup = await this.backup();
    log.info(`今のシーンを写しました: ${backup}`);
    const undo = [];
    const missing = [];
    try {
      for (const [name, layout] of todo) {
        await this.obs.call('CreateScene', { sceneName: name });
        undo.push(() => this.obs.call('RemoveScene', { sceneName: name }));
        missing.push(...(await this.fill(name, layout, scale, undo)));
      }
    } catch (err) {
      for (const fn of undo) await fn().catch(() => {}); // 足したものだけを消す
      throw err;
    }
    return { made: todo.map(([name]) => name), backup, missing };
  }

  // 名前と並びを渡して、シーンを1つ足す(試し用のシーン)
  addScene(name, layout) {
    return this.addScenes([[name, layout]]);
  }

  // いくつかをまとめて足す。途中で失敗したら、全部を取りやめる。画面に出すのは、最後のもの
  addScenes(todo) {
    return this.exclusive(async () => {
      const names = await this.sceneNames();
      const have = todo.find(([name]) => names.includes(name));
      if (have) throw new Error(`「${have[0]}」というシーンが、もうあります`);
      const { made, backup, missing } = await this.make(todo);
      await this.obs.call('SetCurrentProgramScene', { sceneName: made.at(-1) });
      log.info(`OBS にシーン${made.map((n) => `「${n}」`).join('と')}を作りました`);
      return { made, backup, missing, unseen: [] };
    });
  }

  // 1つのシーンの中だけを、並びに合わせて動かす。ちがう所だけを変えるので、配信中でも使う
  async arrange(name, layout) {
    if (!(await this.sceneNames()).includes(name)) return null;
    const scale = await this.scale();
    const { sceneItems } = await this.obs.call('GetSceneItemList', { sceneName: name });
    for (const item of layout) {
      const it = sceneItems.find((i) => i.sourceName === sourceName(item));
      if (!it) continue;
      if (item.h && !samePlace(it.sceneItemTransform, boundsOf(item.h, scale, coverOf(item, 'h')))) await this.place(name, it.sceneItemId, item, scale);
      if (it.sceneItemEnabled !== Boolean(item.h)) await this.obs.call('SetSceneItemEnabled', { sceneName: name, sceneItemId: it.sceneItemId, sceneItemEnabled: Boolean(item.h) });
    }
    return { unseen: [] }; // 枠で合わせるので、大きさはあとでわかってもよい
  }

  async setSource(inputName, inputSettings) {
    const { inputs } = await this.obs.call('GetInputList');
    if (inputs.some((i) => i.inputName === inputName)) await this.obs.call('SetInputSettings', { inputName, inputSettings });
  }

  async blurFilters(sourceName) {
    const { filters = [] } = await this.obs.call('GetSourceFilterList', { sourceName });
    return BLUR.map((b) => filters.find((f) => f.filterName === b.name) || null);
  }

  async isBlurred(sourceName) {
    const { inputs } = await this.obs.call('GetInputList');
    if (!inputs.some((i) => i.inputName === sourceName)) return false;
    return (await this.blurFilters(sourceName)).every((f) => f?.filterEnabled);
  }

  // ぼかせたら true。戻す大きさは、枠で合わせるので決まった数でよい
  async setBlur(sourceName, on) {
    const have = await this.blurFilters(sourceName);
    const order = [...BLUR.entries()];
    if (on && have.every(Boolean)) order.reverse(); // 小さく縮んだ絵が、一瞬でも出ないように
    for (const [i, b] of order) {
      const at = { sourceName, filterName: b.name };
      if (have[i]) await this.obs.call('SetSourceFilterEnabled', { ...at, filterEnabled: on });
      else if (on) await this.obs.call('CreateSourceFilter', { ...at, filterKind: 'scale_filter', filterSettings: b.settings({ w: 1920, h: 1080 }) });
    }
    return on && (await this.isBlurred(sourceName));
  }

  // 奥にあるものから順に足す(OBS では、あとから足したものほど手前になる)
  async fill(sceneName, layout, scale, undo) {
    const have = new Set((await this.obs.call('GetInputList')).inputs.map((i) => i.inputName));
    const missing = [];
    for (const item of layout) {
      if (!('h' in item)) continue; // 縦だけのもの
      const name = sourceName(item);
      let sceneItemId;
      if (have.has(name)) {
        ({ sceneItemId } = await this.obs.call('CreateSceneItem', { sceneName, sourceName: name }));
      } else {
        const make = item.monitor ? ['monitor_capture', item.monitor] : item.game || item.capture ? ['game_capture', item.capture || GAME_CAPTURE] : item.page ? ['browser_source', browserSettings(item, this.port)] : null;
        if (!make) {
          missing.push(item.what);
          continue;
        }
        const [inputKind, inputSettings] = make;
        ({ sceneItemId } = await this.obs.call('CreateInput', { sceneName, inputName: name, inputKind, inputSettings }));
        undo.push(() => this.obs.call('RemoveInput', { inputName: name }));
        have.add(name);
      }
      if (item.h) await this.place(sceneName, sceneItemId, item, scale);
      else await this.obs.call('SetSceneItemEnabled', { sceneName, sceneItemId, sceneItemEnabled: false });
    }
    return missing;
  }

  async place(sceneName, sceneItemId, item, scale) {
    const sceneItemTransform = boundsOf(item.h, scale, coverOf(item, 'h'));
    try {
      await this.obs.call('SetSceneItemTransform', { sceneName, sceneItemId, sceneItemTransform });
    } catch {
      // 古い OBS は「枠で切る」(cropToBounds)を知らない
      const { cropToBounds, ...rest } = sceneItemTransform;
      await this.obs.call('SetSceneItemTransform', { sceneName, sceneItemId, sceneItemTransform: rest });
    }
  }

  // ゲームとアバターを動かしてしまったときに、もとの枠にもどす
  fit() {
    return this.exclusive(async () => {
      if (!(await this.sceneNames()).includes(SCENE_NAME)) throw new Error(`OBS に「${SCENE_NAME}」というシーンがありません。先に「配信の画面を作る」を押してください`);
      const scale = await this.scale();
      const { sceneItems } = await this.obs.call('GetSceneItemList', { sceneName: SCENE_NAME });
      for (const item of withAvatar(LAYOUT, this.avatar()).filter((x) => x.live)) {
        const made = sceneItems.find((i) => i.sourceName === sourceName(item));
        if (made) await this.place(SCENE_NAME, made.sceneItemId, item, scale);
      }
      return { scene: SCENE_NAME, unseen: [] };
    });
  }
}
