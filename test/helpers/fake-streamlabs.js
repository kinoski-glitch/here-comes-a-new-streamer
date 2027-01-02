// テスト用の「にせの Streamlabs」。本物と同じ形(1行に1つの JSON-RPC)で受け答えする。
// 本物のパイプ(slobs)とはちがう名前で待ち受けるので、本物が動いていても混ざらない。
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

const side = () => ({ streaming: 'offline', streamingTime: null, recording: 'offline', recordingTime: null });

export class FakeStreamlabs {
  constructor() {
    const name = `hub-test-slobs-${process.pid}-${randomBytes(4).toString('hex')}`;
    this.path = process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : path.join(os.tmpdir(), name);
    this.busy = false; // 起動の途中・シーンコレクションの切りかえ中
    this.silent = false; // 返事をしない
    this.noRecordingPath = false; // 録画の場所の知らせがなくなった版
    this.limited = 0; // あと何回、回数の上限で断るか
    this.failMute = null; // この id のミュートを断る
    this.log = []; // 受けとった命令 'resource.method'
    this.status = { horizontal: side(), vertical: side() };
    this.scenes = [{ id: 's1', name: 'シーン' }, { id: 's2', name: 'シーン (1)' }, { id: 's3', name: 'VTuber' }];
    this.active = 's1';
    this.sources = [
      { sourceId: 'wasapi_output_capture_1', name: 'Desktop Audio', muted: false },
      { sourceId: 'wasapi_input_capture_1', name: 'Mic/Aux', muted: false },
      { sourceId: 'wasapi_process_output_capture_1', name: '通話: Discord', muted: true },
    ];
    // シーン作り
    this.videoSources = [
      { sourceId: 'monitor_capture_1', name: '画面キャプチャ', type: 'monitor_capture', width: 2560, height: 1440 },
      { sourceId: 'browser_source_1', name: 'Hyperate', type: 'browser_source', width: 210, height: 60 },
      { sourceId: 'game_capture_1', name: 'VSeeFace', type: 'game_capture', width: 0, height: 0 }, // 映るまで大きさは 0
    ];
    this.gameSize = { width: 2560, height: 1440 }; // シーンが出たときのゲームの大きさ(null なら動いていない)
    this.avatarSize = { width: 1280, height: 720 }; // シーンが出たときの VSeeFace の大きさ(null なら動いていない)
    this.items = new Map(); // シーンの id -> 項目(手前が先)
    this.nodeMaps = { s1: { a: 'b' } };
    this.filters = new Map(); // ソースの id -> フィルター
    this.failOn = null; // この命令を断る 'method'
    // 覚えている題名
    this.platforms = { twitch: { enabled: true }, twitter: { enabled: true }, youtube: { enabled: false } };
    this.titles = {
      TwitchService: { isPrepopulated: true, settings: { tags: ['a'], title: '前の題名', game: '前のゲーム', gameName: '前のゲーム', gameId: '1' } },
      TwitterPlatformService: { isPrepopulated: false, settings: { title: '', chatType: 1 } },
      YoutubeService: { isPrepopulated: false, settings: { title: '前の題名' } },
    };
    this.sockets = new Map(); // socket -> 受け取りたい知らせ
  }

  get mic() {
    return this.sources[1];
  }

  get call() {
    return this.sources[2];
  }

  // 配信ハブに渡すつなぎ方
  options(timing = {}) {
    return { connect: () => net.connect(this.path), timing: { helloMs: 200, retryMinMs: 10, retryMaxMs: 20, limitMs: 10, ...timing } };
  }

  async start() {
    this.server = net.createServer((socket) => {
      this.sockets.set(socket, new Set());
      let buffer = '';
      socket.setEncoding('utf8');
      socket.on('data', (chunk) => {
        buffer += chunk;
        const lines = buffer.split('\n');
        buffer = lines.pop();
        for (const line of lines) this.handle(socket, JSON.parse(line));
      });
      socket.on('error', () => {});
      socket.on('close', () => this.sockets.delete(socket));
    });
    await new Promise((resolve) => this.server.listen(this.path, resolve));
    return this;
  }

  // Streamlabs が終わった
  async stop() {
    for (const s of this.sockets.keys()) s.destroy();
    await new Promise((resolve) => this.server.close(resolve));
  }

  send(socket, msg) {
    // わざと2つに割って送り、行の途中で切れても読めることを確かめる
    const text = `${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`;
    const cut = Math.floor(text.length / 2);
    socket.write(text.slice(0, cut));
    socket.write(text.slice(cut));
  }

  emit(resourceId, data) {
    for (const [socket, wants] of this.sockets) {
      if (wants.has(resourceId)) this.send(socket, { id: null, result: { _type: 'EVENT', emitter: 'STREAM', resourceId, data } });
    }
  }

  handle(socket, { id, method, params }) {
    this.log.push(`${params.resource}.${method}`);
    if (this.silent) return;
    if (this.busy) return this.send(socket, { id: null, error: { code: -32603, message: 'API server is busy. Try again later' } });
    const r = this.answer(params.resource, method, params.args || []);
    if (r?.error) return this.send(socket, { id, error: { code: -32603, message: `${r.error}\n    at Secret (C:\\Users\\someone\\bundle.js:1:1)` } });
    if (r?.stream) {
      this.sockets.get(socket)?.add(r.stream);
      return this.send(socket, { id, result: { _type: 'SUBSCRIPTION', resourceId: r.stream, emitter: 'STREAM' } });
    }
    if (r?.promise) {
      const resourceId = randomBytes(6).toString('hex');
      this.send(socket, { id, result: { _type: 'SUBSCRIPTION', resourceId, emitter: 'PROMISE' } });
      return this.send(socket, { id: null, result: { _type: 'EVENT', emitter: 'PROMISE', resourceId, data: r.promise.data, isRejected: Boolean(r.promise.rejected) } });
    }
    this.send(socket, { id, result: r?.value ?? null });
  }

  // シーンとソースを作る命令。本物と同じく、足した項目はいちばん手前に入る
  answerScene(resource, method, args) {
    if (this.failOn === method) return { error: 'こわれています' };
    if (resource === 'VideoSettingsService' && method === 'baseResolutions') return { value: { horizontal: { baseWidth: 2560, baseHeight: 1440 }, vertical: { baseWidth: 1080, baseHeight: 1920 } } };
    if (resource === 'ScenesService' && method === 'createScene') {
      const scene = { id: `scene_${this.scenes.length + 1}`, name: args[0] };
      this.scenes.push(scene);
      this.items.set(scene.id, []);
      this.emit('ScenesService.sceneAdded', scene);
      return { value: scene };
    }
    if (resource === 'ScenesService' && method === 'removeScene') {
      this.scenes = this.scenes.filter((s) => s.id !== args[0]);
      this.items.delete(args[0]);
      return { value: null };
    }
    if (resource === 'SceneCollectionsService') {
      if (method === 'sceneNodeMaps') return { value: this.nodeMaps };
      if (method === 'createNodeMapEntry') {
        this.nodeMaps[args[0]] = { ...this.nodeMaps[args[0]], [args[1]]: args[2] };
        return { value: null };
      }
      if (method === 'removeNodeMap') {
        delete this.nodeMaps[args[0]];
        return { value: null };
      }
    }
    if (resource === 'SourcesService') {
      if (method === 'getSources') return { value: this.videoSources };
      if (method === 'createSource') {
        const src = { sourceId: `${args[1]}_${randomBytes(4).toString('hex')}`, name: args[0], type: args[1], settings: args[2], width: args[2].width || 0, height: args[2].height || 0 };
        this.videoSources.push(src);
        return { value: src };
      }
      if (method === 'removeSource') {
        this.videoSources = this.videoSources.filter((s) => s.sourceId !== args[0]);
        return { value: null };
      }
    }
    if (resource === 'SourceFiltersService') {
      const [sourceId, a, b, c] = args;
      const list = this.filters.get(sourceId) || [];
      if (method === 'getFilters') return { value: list };
      if (method === 'add') {
        this.filters.set(sourceId, [...list, { type: a, name: b, settings: c, visible: true }]);
        return { value: null };
      }
      const f = list.find((x) => x.name === a);
      if (!f) return { error: 'フィルターがありません' };
      if (method === 'setSettings') f.settings = b;
      else if (method === 'setVisibility') f.visible = b;
      else return null;
      return { value: null };
    }
    const source = /^Source\[(.+)\]$/.exec(resource);
    if (source && method === 'updateSettings') {
      const src = this.videoSources.find((s) => s.sourceId === JSON.parse(source[1]));
      src.settings = { ...src.settings, ...args[0] };
      return { value: null };
    }
    const sceneId = /^Scene\[(.+)\]$/.exec(resource);
    if (sceneId) {
      const items = this.items.get(JSON.parse(sceneId[1]));
      if (method === 'getItems') return { value: items };
      if (method === 'addSource') {
        const id = randomBytes(6).toString('hex');
        const item = { id, sceneItemId: id, sourceId: args[0], display: args[1].display, transform: args[1].initialTransform, visible: true };
        items.unshift(item);
        return { value: item };
      }
      if (method === 'setNodesOrder') {
        items.splice(0, items.length, ...args[0].map((id) => items.find((i) => i.id === id)));
        return { value: null };
      }
    }
    if (resource.startsWith('SceneItem[')) {
      const [scene, id] = JSON.parse(resource.slice('SceneItem'.length));
      const item = this.items.get(scene).find((i) => i.id === id);
      if (method === 'setVisibility') item.visible = args[0];
      else if (method === 'setTransform') item.transform = args[0];
      else return null;
      return { value: null };
    }
    return null;
  }

  answer(resource, method, args) {
    const made = this.answerScene(resource, method, args);
    if (made) return made;
    const stream = (names) => (names.includes(method) ? { stream: `${resource}.${method}` } : null);
    const unknown = { error: `METHOD_NOT_FOUND ${resource}.${method}` };
    if (resource === 'StreamSettingsService' && method === 'state') return { value: { goLiveSettings: { platforms: this.platforms } } };
    const saved = this.titles[resource];
    if (saved && method === 'state') return { value: saved };
    if (saved && method === 'prepopulateInfo') {
      Object.assign(saved, { isPrepopulated: true, settings: { ...saved.settings, tags: ['a'] } });
      return { value: null };
    }
    if (saved && method === 'UPDATE_STREAM_SETTINGS') {
      if (!this.keepTitles) saved.settings = { ...saved.settings, ...args[0] };
      return { value: null };
    }
    if (resource === 'StreamingService') {
      if (method === 'getModel') return { value: { status: this.status } };
      if (method === 'toggleStreaming' || method === 'toggleRecording') {
        this.toggle(method === 'toggleStreaming' ? 'streaming' : 'recording');
        return { value: null };
      }
      if (method === 'latestRecordingPath' && this.noRecordingPath) return unknown;
      return stream(['streamingStatusChange', 'recordingStatusChange', 'latestRecordingPath']) || unknown;
    }
    if (resource === 'ScenesService') {
      if (method === 'getScenes' && this.limited > 0) {
        this.limited -= 1;
        return { error: 'INVALID_REQUEST Reached the limit of calls for "ScenesService.getScenes"' };
      }
      if (method === 'getScenes') return { value: this.scenes };
      if (method === 'activeSceneId') return { value: this.active };
      if (method === 'makeSceneActive') {
        this.switchScene(args[0]);
        return { value: true };
      }
      return stream(['sceneSwitched', 'sceneAdded', 'sceneRemoved']) || unknown;
    }
    if (resource === 'SceneCollectionsService') return stream(['collectionSwitched']) || unknown;
    if (resource === 'SourcesService') return stream(['sourceUpdated']) || unknown;
    if (resource === 'AudioService' && method === 'getSources') return { value: this.sources };
    if (resource === 'Test' && method === 'later') return { promise: { data: args[0] } };
    if (resource === 'Test' && method === 'refuse') return { promise: { data: 'だめでした\n    at C:\\Users\\someone', rejected: true } };
    const src = this.sources.find((s) => resource === `AudioSource["${s.sourceId}"]`);
    if (src && method === 'setMuted') {
      if (this.failMute === src.sourceId) return { error: 'こわれています' };
      this.setMuted(src, args[0]);
      return { value: null };
    }
    return unknown;
  }

  // 命令は「切りかえ」だけ。止める前に確かめる設定なら、窓で答えるまで変わらない
  toggle(key) {
    const on = this.status.horizontal[key] === 'offline';
    if (!on && this.askStop) return;
    const set = (v) => (key === 'streaming' ? this.setStreaming(v) : this.setRecording(v));
    set(on ? 'starting' : 'ending');
    setTimeout(() => set(on ? (key === 'streaming' ? 'live' : 'recording') : 'offline'), 30);
  }

  // ---- Streamlabs の画面での操作 ----
  switchScene(id) {
    this.active = id;
    for (const [name, size] of [['VSeeFace', this.avatarSize], ['配信者現る ゲーム画面', this.gameSize], ['配信者現る 試し ゲーム画面', this.gameSize], ['配信ハブ ゲーム画面', this.gameSize]]) {
      if (this.items.has(id) && size) Object.assign(this.videoSources.find((s) => s.name === name) || {}, size);
    }
    this.emit('ScenesService.sceneSwitched', this.scenes.find((s) => s.id === id));
  }

  setMuted(src, muted) {
    src.muted = muted;
    this.emit('SourcesService.sourceUpdated', { ...src, audio: true });
  }

  setStreaming(streaming, { display = 'horizontal', time = new Date().toISOString() } = {}) {
    Object.assign(this.status[display], { streaming, streamingTime: time });
    this.emit('StreamingService.streamingStatusChange', streaming);
  }

  setRecording(recording, { display = 'horizontal', file = null } = {}) {
    this.status[display].recording = recording;
    if (file) this.emit('StreamingService.latestRecordingPath', file);
    this.emit('StreamingService.recordingStatusChange', recording);
  }
}
