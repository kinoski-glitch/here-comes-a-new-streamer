// 配信ソフトとのつなぎ目: OBS。
// OBS ではシーンもソースも名前で呼ぶので、id には名前をそのまま使う。
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { obsRecordDir } from '../obs/files.js';

const MIC = /^wasapi_input_capture/;
// 始まった・終わった知らせのあと、もう一度状態を見るまで。
// OBS 33 は、録画が終わった知らせのすぐあとに聞くと、まだ「録画中」と答える(2026年12月30日に本物で確かめた)
const AGAIN_MS = [250, 1500];
const LIST_MS = 150; // シーンやソースが続けて増えたとき、一覧の読み直しを1回にまとめる

export class ObsSoftware extends EventEmitter {
  id = 'obs';
  name = 'OBS';

  // options: () => { port, password }
  constructor({ client, options, savedRecordDir = obsRecordDir }) {
    super();
    this.client = client;
    this.options = options;
    this.savedRecordDir = savedRecordDir;
    this.handlers = null;
    this.timers = {};
    client.on('connected', () => this.emit('connected'));
    client.on('disconnected', (reason) => {
      this.handlers = null;
      this.emit('disconnected', reason);
    });
    client.on('connect-failed', (reason) => this.emit('failed', reason));
    client.on('event', (type, data) => this.onEvent(type, data));
  }

  get connected() {
    return this.client.connected;
  }

  // つなぐ先は、この PC の中だけ
  start() {
    const { port, password } = this.options();
    this.client.start(`ws://127.0.0.1:${port}`, password);
  }

  stop() {
    this.client.stop();
  }

  async watch(handlers) {
    this.handlers = handlers;
  }

  onEvent(type, d) {
    const h = this.handlers;
    if (!h) return;
    if (type === 'StreamStateChanged' || type === 'RecordStateChanged') for (const ms of AGAIN_MS) this.later(`again${ms}`, ms, h.onStatus);
    if (type === 'StreamStateChanged') h.onStatus();
    else if (type === 'RecordStateChanged') {
      h.onStatus();
      if (d.outputState === 'OBS_WEBSOCKET_OUTPUT_STOPPED' && d.outputPath) h.onRecorded(d.outputPath);
    } else if (type === 'CurrentProgramSceneChanged') h.onScene(d.sceneName);
    else if (['SceneListChanged', 'SceneCreated', 'SceneRemoved', 'SceneNameChanged', 'CurrentSceneCollectionChanged'].includes(type)) this.later('scenes', LIST_MS, h.onScenes);
    else if (type === 'InputMuteStateChanged') h.onAudio({ id: d.inputName, name: d.inputName, muted: Boolean(d.inputMuted) }, true);
    else if (['InputCreated', 'InputRemoved', 'InputNameChanged'].includes(type)) this.later('list', LIST_MS, h.onAudioList);
  }

  later(name, ms, fn) {
    const h = this.handlers;
    clearTimeout(this.timers[name]);
    this.timers[name] = setTimeout(() => h === this.handlers && fn(), ms);
    this.timers[name].unref?.();
  }

  async getScenes() {
    const { scenes = [] } = await this.client.call('GetSceneList');
    // OBS は、下にあるシーンから順に返す
    return scenes.map((x) => ({ id: x.sceneName, name: x.sceneName })).reverse();
  }

  async activeScene() {
    const r = await this.client.call('GetCurrentProgramScene');
    return r.sceneName || r.currentProgramSceneName;
  }

  setScene(id) {
    return this.client.call('SetCurrentProgramScene', { sceneName: id });
  }

  // つながっていれば OBS に聞き、いなければ設定ファイルを見る
  async recordDir() {
    if (this.connected) {
      const r = await this.client.call('GetRecordDirectory').catch(() => null);
      if (r?.recordDirectory) return path.win32.normalize(r.recordDirectory);
    }
    return this.savedRecordDir();
  }

  // 音のないソースは、ミュートを聞くと断られるので、それで見分ける
  async getAudio() {
    const [list, special] = await Promise.all([this.client.call('GetInputList'), this.client.call('GetSpecialInputs')]);
    // オーバーレイ(ブラウザ)は、マイクや通話にはならないので出さない
    const inputs = (list.inputs || []).filter((x) => x.unversionedInputKind !== 'browser_source');
    if (!inputs.length) return [];
    const muted = await this.client.batch(inputs.map((x) => ({ type: 'GetInputMute', data: { inputName: x.inputName } })));
    // OBS の「マイク音声」に決めてあるものを、いちばん先にする
    const first = [special.mic1, special.mic2, special.mic3, special.mic4].filter(Boolean);
    const rank = (x) => (first.includes(x.name) ? first.indexOf(x.name) : first.length);
    return inputs
      .map((x, i) => ({ id: x.inputName, name: x.inputName, mic: MIC.test(x.unversionedInputKind || x.inputKind), result: muted[i] }))
      .filter((x) => x.result?.requestStatus?.result)
      .map(({ result, ...x }) => ({ ...x, muted: Boolean(result.responseData.inputMuted) }))
      .sort((a, b) => rank(a) - rank(b));
  }

  setMuted(id, muted) {
    return this.client.call('SetInputMute', { inputName: id, inputMuted: muted });
  }

  output(kind, on) {
    return this.client.call(`${on ? 'Start' : 'Stop'}${kind === 'stream' ? 'Stream' : 'Record'}`);
  }

  // 題名は OBS にはない。送り先が Twitch なら、Twitch のほうを変える(鍵も返ってくるので、名前だけを見る)
  async titleSites() {
    const { streamServiceType, streamServiceSettings } = await this.client.call('GetStreamServiceSettings');
    return streamServiceType === 'rtmp_common' && /^Twitch\b/.test(streamServiceSettings?.service || '') ? ['twitch'] : [];
  }

  async status() {
    const [stream, record] = await Promise.all([this.client.call('GetStreamStatus'), this.client.call('GetRecordStatus')]);
    return {
      streaming: Boolean(stream.outputActive),
      recording: Boolean(record.outputActive),
      since: stream.outputActive ? new Date(Date.now() - (Number(stream.outputDuration) || 0)).toISOString() : null,
    };
  }
}
