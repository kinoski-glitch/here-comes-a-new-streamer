// 試し用のシーン「配信者現る 試し」。レイアウトの設定どおりに、ゲームとアバターを配信ソフトの中で動かす。
// 今あるシーンは変えない。動かすのは、このシーンの中のものだけ。
import { TRIAL_NAME } from '../names.js';
import { GAME_CAPTURE, LAYOUT, SCENE_NAME, browserSettings, sourceName, withAvatar } from '../streamlabs/scene.js';
import { layoutWant } from '../layouts/layouts.js';
import { createLogger } from '../util/log.js';

const log = createLogger('レイアウト');

export { TRIAL_NAME };
const TIMING = {
  seeMs: [500, 1000, 2000, 5000], // まだ大きさのわからないものを見直す間。最後のものをくり返す
  gameMs: 10000, // 動いているゲームを見る間
};

export const FULL = { h: [0, 0, 1920, 1080], v: [0, 0, 1080, 1920] };
export const shared = (key) => LAYOUT.find((x) => x.have === key || x.name === key);

// 4:3 と 9:16 の枠は、16:9 の窓の両わき(黒い帯)を切って、枠いっぱいに出す
const SIDE_CUT = [4 / 3, 9 / 16];
export const cutsSides = (box) => (box && SIDE_CUT.some((r) => Math.abs(box[2] / box[3] / r - 1) < 0.02) ? 'middle' : false);

// 窓は、実行ファイルの名前だけで合わせる(題名と種類は、ゲームの更新で変わるため)
export function gameCapture(exe) {
  if (!exe || exe.toLowerCase() === 'streetfighter6.exe') return GAME_CAPTURE;
  return { ...GAME_CAPTURE, window: `::${exe.replaceAll('#', '#22').replaceAll(':', '#3A')}` };
}

// かんたん配信の画面が使う形
export const studioLayout = ({ horizontal: h }) => ({ game: h.game, avatar: h.avatar, cut: cutsSides(h.game) === 'middle' });

// 並び(layouts.resolve の答え)を、シーンを作る部分が使う形にする。奥にあるものから順に
export function trialItems({ horizontal: h, vertical: v }, exe, avatar) {
  return withAvatar([
    { name: '試し 下地', host: 't1', page: 'stage.html?layer=back', size: [1920, 1080], h: FULL.h },
    { name: '試し 下地(縦)', host: 't2', page: 'stage.html?layer=back&display=vertical', size: [1080, 1920], v: FULL.v },
    { name: '試し ゲーム画面', game: true, capture: gameCapture(exe), what: 'ゲーム画面', h: h.game, v: v.game, crop: { h: cutsSides(h.game), v: cutsSides(v.game) } },
    { ...shared('VSeeFace'), h: h.avatar, v: v.avatar },
    { ...shared('Hyperate'), h: h.heart, v: v.heart },
    { name: '試し 部品', host: 't3', page: 'stage.html?layer=front', size: [1920, 1080], fps: 60, h: FULL.h },
    // アラートの音が二重にならないよう、縦は鳴らさない
    { name: '試し 部品(縦)', host: 't4', page: 'stage.html?layer=front&display=vertical&quiet=1', size: [1080, 1920], v: FULL.v },
    shared('読み上げ音声'),
  ], avatar);
}

export class TrialScene {
  // builders: 配信ソフトの id → シーンを作る部分 / findGame: いま動いているゲーム / refreshGame: 遊んでいるゲームを選びなおす
  // onSpoiler: ネタバレ隠しを始めたときに呼ぶ
  constructor({ config, software, bus, layouts, builders, port, findGame, refreshGame, onSpoiler = () => {}, timing = {} }) {
    Object.assign(this, { config, software, bus, layouts, builders, port, findGame, refreshGame, onSpoiler });
    this.timing = { ...TIMING, ...timing };
    this.key = null;
    this.running = null;
    this.again = false;
    this.window = null; // ゲームのソースに、最後に入れた窓
    this.onState = () => this.check();
    this.onLayout = () => this.follow();
    bus.on('state', this.onState);
    bus.on('layout', this.onLayout);
  }

  get builder() {
    return this.builders[this.software.id];
  }

  // かんたん配信は、ふつうのシーンがそのままレイアウトどおりに出る
  get sceneName() {
    return this.builder.sceneName || TRIAL_NAME;
  }

  get exists() {
    return this.software.connected && this.bus.state.software.connected && this.bus.state.software.scenes.includes(this.sceneName);
  }

  // いま、このシーンが出ているか
  get here() {
    return this.exists && this.bus.state.scene === this.sceneName;
  }

  get exe() {
    const { current, detected } = this.bus.state.game;
    if (!current) return null;
    return current.process || (detected?.exe === current.exe && detected?.process) || current.exe || null;
  }

  items() {
    return trialItems(this.layouts.resolve(layoutWant(this.bus.state)), this.exe, this.builder.avatar?.());
  }

  start() {
    this.gameTimer = setInterval(() => this.lookGame().catch(() => {}), this.timing.gameMs);
    this.gameTimer.unref?.();
    this.check();
  }

  async close() {
    clearInterval(this.gameTimer);
    clearTimeout(this.seeTimer);
    this.bus.off('state', this.onState);
    this.bus.off('layout', this.onLayout);
    this.closed = true;
    await this.running;
  }

  // 並びに関わることが変わったときだけ、合わせ直す
  check() {
    const { exists, here } = this;
    const key = JSON.stringify([this.software.id, exists, here, this.bus.state.game.current?.category, this.exe]);
    if (key === this.key) return;
    const [, was] = JSON.parse(this.key || '[]');
    this.key = key;
    if (exists && !was) {
      this.window = null;
      this.findBlur().catch((err) => log.warn('ネタバレ隠しの状態を読めませんでした', err.message));
    }
    if (this.bus.state.spoiler.ready !== here) this.bus.setState({ spoiler: { ready: here } });
    if (exists) this.follow();
  }

  // 続けて変わっても、合わせ直しは1つずつ。動かしているあいだに変わったら、もう1回だけ
  follow() {
    if (this.closed || !this.exists) return this.running;
    clearTimeout(this.seeTimer);
    this.seen = 0;
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.again = false;
        await this.apply().catch((err) => log.warn('レイアウトに合わせられませんでした', err.message));
      } while (this.again && !this.closed);
      this.running = null;
    })();
    return this.running;
  }

  async apply() {
    const items = this.items();
    const game = items.find((x) => x.game);
    if (this.exe && this.window !== game.capture.window) {
      await this.builder.setSource(sourceName(game), game.capture);
      this.window = game.capture.window;
    }
    const r = await this.builder.arrange(this.sceneName, items);
    if (!r) return null;
    if (r.unseen.length && this.here && !this.closed) {
      const { seeMs } = this.timing;
      this.seeTimer = setTimeout(() => this.see(), seeMs[Math.min(this.seen, seeMs.length - 1)]);
      this.seeTimer.unref?.();
    }
    return r;
  }

  // 大きさのわからなかったものを、もう一度見る
  see() {
    if (!this.here || this.running) return;
    const n = this.seen + 1;
    this.follow();
    this.seen = n;
  }

  // 閉じただけでは変えない。ちがうゲームが見つかったときだけ
  async lookGame() {
    if (!this.here || this.config.settings.game.mode === 'manual') return;
    const found = await this.findGame();
    if (found && found.exe !== this.bus.state.game.current?.exe) await this.refreshGame();
  }

  // ボタンを押したとき。なければ作り、あれば中身を今の設定に合わせ直す
  async build() {
    if (!this.software.connected) throw new Error(`${this.software.name} につながっていません。${this.software.name} を起動してください`);
    if (!this.exists) {
      const items = this.items();
      const made = await this.builder.addScene(TRIAL_NAME, items);
      await this.refresh(items);
      return made;
    }
    await this.refresh(this.items());
    this.window = null;
    await this.follow();
    return { scene: TRIAL_NAME, missing: [], unseen: [] };
  }

  // 前に作ったソースが残っていても、今の番号のページと、今のゲームを映すようにする
  async refresh(items) {
    for (const item of items) {
      if (item.host) await this.builder.setSource(sourceName(item), browserSettings(item, this.port));
      else if (item.game) await this.builder.setSource(sourceName(item), item.capture);
    }
  }

  // ---- ネタバレ隠し ----
  get gameName() {
    return sourceName(this.items().find((x) => x.game));
  }

  // このツールを開き直したときに、ぼけたままなら「隠している」にもどす
  async findBlur() {
    if (await this.builder.isBlurred(this.gameName)) this.bus.setState({ spoiler: { on: true, blurred: true } });
  }

  async toggleSpoiler() {
    return this.setSpoiler(!this.bus.state.spoiler.on);
  }

  async setSpoiler(on) {
    if (this.switching) throw new Error('いま切りかえているところです');
    if (on && !this.here) throw new Error(`ネタバレ隠しは、「${this.sceneName}」のシーンを出しているときだけ使えます`);
    this.switching = true;
    try {
      if (on) {
        // 先に板で隠し、ぼかせたら板を外す
        this.bus.setState({ spoiler: { on: true, blurred: false } });
        this.onSpoiler();
        const blurred = await this.builder.setBlur(this.gameName, true).catch((err) => {
          log.warn('ぼかせなかったので、板で隠しています', err.message);
          return false;
        });
        this.bus.setState({ spoiler: { blurred } });
      } else {
        await this.builder.setBlur(this.gameName, false).catch((err) => {
          throw new Error(`ぼかしを外せませんでした。${this.software.name} で「${this.gameName}」のフィルターを切ってください(${err.message})`);
        });
        this.bus.setState({ spoiler: { on: false, blurred: false } });
      }
    } finally {
      this.switching = false;
    }
    return this.bus.state.spoiler;
  }
}
