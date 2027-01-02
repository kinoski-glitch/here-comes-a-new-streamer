// 配信ソフトとのつなぎ目: Streamlabs。
// 配信の操作(stream/control.js)が使う決まった形に、Streamlabs の命令と知らせを合わせる。
import { EventEmitter } from 'node:events';
import { streamlabsRecordDir } from '../streamlabs/files.js';
import { createLogger } from '../util/log.js';

const log = createLogger('配信');

// 横と縦のどちらか片方でも配信していれば「配信中」。始める途中・終える途中は、今の状態のまま(null)
export function summarizeStatus(model) {
  const sides = ['horizontal', 'vertical'].map((d) => model?.status?.[d]).filter(Boolean);
  if (!sides.length) sides.push({ streaming: model?.streamingStatus, streamingTime: model?.streamingStatusTime, recording: model?.recordingStatus });
  const live = sides.filter((s) => s.streaming === 'live' || s.streaming === 'reconnecting');
  const judge = (on, key) => (on ? true : sides.every((s) => !s[key] || s[key] === 'offline') ? false : null);
  const since = live.map((s) => Date.parse(s.streamingTime)).filter(Number.isFinite);
  return {
    streaming: judge(live.length > 0, 'streaming'),
    recording: judge(sides.some((s) => s.recording === 'recording' || s.recording === 'start'), 'recording'),
    since: since.length ? new Date(Math.min(...since)).toISOString() : null,
  };
}

const audioOf = (x) => ({ id: x.sourceId, name: x.name, muted: Boolean(x.muted), mic: String(x.sourceId).startsWith('wasapi_input_capture') });

// 題名を覚えている所。x は、Streamlabs の中では twitter
const TITLES = [
  { site: 'twitch', key: 'twitch', service: 'TwitchService' },
  { site: 'x', key: 'twitter', service: 'TwitterPlatformService' },
  { site: 'youtube', key: 'youtube', service: 'YoutubeService' },
];

export class StreamlabsSoftware extends EventEmitter {
  id = 'streamlabs';
  name = 'Streamlabs';

  constructor({ client, recordDir = streamlabsRecordDir }) {
    super();
    this.client = client;
    this.recordDir = recordDir;
    client.on('connected', () => this.emit('connected'));
    client.on('disconnected', () => this.emit('disconnected', 'Streamlabs との接続が切れました(終了したか、起動し直しています)'));
  }

  get connected() {
    return this.client.connected;
  }

  start() {
    this.client.start();
  }

  stop() {
    this.client.stop();
  }

  // 知らせを受け取る。つなぎ直すと消えるので、つながるたびに呼ぶ
  async watch({ onStatus, onScene, onScenes, onAudio, onRecorded }) {
    const sl = this.client;
    await sl.subscribe('StreamingService', 'streamingStatusChange', onStatus);
    await sl.subscribe('StreamingService', 'recordingStatusChange', onStatus);
    await sl.subscribe('ScenesService', 'sceneSwitched', (scene) => onScene(scene?.id));
    await sl.subscribe('ScenesService', 'sceneAdded', onScenes);
    await sl.subscribe('ScenesService', 'sceneRemoved', onScenes);
    await sl.subscribe('SceneCollectionsService', 'collectionSwitched', onScenes);
    await sl.subscribe('SourcesService', 'sourceUpdated', (src) => {
      if (!src?.sourceId) return;
      onAudio(audioOf(src), Boolean(src.audio));
    });
    // 表に出ていない知らせなので、なくなっていても続ける(録画は一覧から選べる)
    await sl.subscribe('StreamingService', 'latestRecordingPath', onRecorded).catch((err) => log.warn('録画のファイルの場所は受け取れません', err.message));
  }

  async getScenes() {
    const list = await this.client.call('ScenesService', 'getScenes');
    return (Array.isArray(list) ? list : []).map((x) => ({ id: x.id, name: x.name }));
  }

  activeScene() {
    return this.client.call('ScenesService', 'activeSceneId');
  }

  setScene(id) {
    return this.client.call('ScenesService', 'makeSceneActive', id);
  }

  async getAudio() {
    const list = await this.client.call('AudioService', 'getSources');
    return (Array.isArray(list) ? list : []).map(audioOf);
  }

  setMuted(id, muted) {
    return this.client.call(`AudioSource[${JSON.stringify(id)}]`, 'setMuted', muted);
  }

  // 命令は「切りかえ」しかない。今の状態は、呼ぶ側(control.js)が先に確かめる
  output(kind) {
    return this.client.call('StreamingService', kind === 'stream' ? 'toggleStreaming' : 'toggleRecording');
  }

  async titleSites() {
    const saved = (await this.client.call('StreamSettingsService', 'state'))?.goLiveSettings?.platforms || {};
    return TITLES.filter((t) => saved[t.key]?.enabled).map((t) => t.site);
  }

  // 始めるときに使う題名を差しかえる。入ったかを、読み直して確かめる
  async setTitle(site, title, category) {
    const { service } = TITLES.find((t) => t.site === site);
    // まだ Twitch から受け取っていないと、空のタグなどで上書きしてしまう
    if (site === 'twitch' && !(await this.client.call(service, 'state'))?.isPrepopulated) await this.client.call(service, 'prepopulateInfo');
    const game = site === 'twitch' && category ? { game: category.name, gameName: category.name, gameId: category.id } : {};
    await this.client.call(service, 'UPDATE_STREAM_SETTINGS', { title, ...game });
    if ((await this.client.call(service, 'state'))?.settings?.title !== title) throw new Error('Streamlabs にタイトルが入りませんでした');
  }

  async status() {
    return summarizeStatus(await this.client.call('StreamingService', 'getModel'));
  }
}
