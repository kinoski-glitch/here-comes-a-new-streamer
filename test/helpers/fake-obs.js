// テスト用の「にせの OBS」。obs-websocket 第5版の決まりで受け答えする。
// 本物の OBS がなくても、セットアップや配信開始の流れを確かめられる。
import { createHash } from 'node:crypto';

const OK = { result: true, code: 100 };
const fail = (code, comment) => ({ result: false, code, comment });

function auth(password, salt, challenge) {
  const secret = createHash('sha256').update(password + salt).digest('base64');
  return createHash('sha256').update(secret + challenge).digest('base64');
}

function newProfileData() {
  // OBS が新しいプロファイルに入れる最初の値
  return { params: {}, video: { baseWidth: 1920, baseHeight: 1080, outputWidth: 1280, outputHeight: 720, fpsNumerator: 30, fpsDenominator: 1 } };
}

export class FakeObs {
  constructor({ password = '', version = '31.0.2', kinds = null, windows = null } = {}) {
    this.password = password;
    this.version = version;
    this.sockets = new Set();
    this.log = []; // 受けとった操作 [type, data]
    this.inputKinds = kinds || ['browser_source', 'game_capture', 'monitor_capture', 'wasapi_process_output_capture', 'wasapi_input_capture', 'wasapi_output_capture', 'image_source', 'color_source_v3'];
    this.windows = windows || [
      { itemName: '[StreetFighter6.exe]: Street Fighter 6', itemValue: 'Street Fighter 6:UnrealWindow:StreetFighter6.exe' },
      { itemName: '[Discord.exe]: Discord', itemValue: 'Discord:Chrome_WidgetWin_1:Discord.exe' },
    ];
    this.profiles = ['無題'];
    this.currentProfile = '無題';
    this.profileData = new Map([['無題', newProfileData()]]); // 出力・映像の設定はプロファイルごと
    this.profileCreateDelayMs = 40; // OBS 33 と同じく、CreateProfile は返事のあとで作り終わる
    this.silentProfileEvents = false; // true: 切りかわりの知らせを出さない
    this.ignoreVideo = false; // true: 映像の設定を受けつけたふりをして変えない
    this.collections = ['無題'];
    this.currentCollection = '無題';
    this.scenes = new Map([['シーン', []]]);
    this.programScene = 'シーン';
    this.inputs = new Map([
      ['デスクトップ音声', { kind: 'wasapi_output_capture', settings: {}, muted: false }],
      ['マイク/AUX', { kind: 'wasapi_input_capture', settings: {}, muted: false }],
    ]);
    this.special = { desktop1: 'デスクトップ音声', desktop2: null, mic1: 'マイク/AUX', mic2: null };
    this.nextItemId = 1;
    this.streaming = false;
    this.streamMs = 0; // 始まってからの長さ
    this.recording = false;
    this.streamService = null;
    this.recordStaleUntil = 0;
    this.recordDir = 'C:/Users/test/Videos';
    this.recordCount = 0;
    this.startDelayMs = 30;
    this.refuseStart = false;
  }

  // 今のプロファイルの出力の設定と映像の設定
  get profileParams() {
    return this.profileData.get(this.currentProfile).params;
  }

  get video() {
    return this.profileData.get(this.currentProfile).video;
  }

  switchProfile(name) {
    if (!this.profileData.has(name)) this.profileData.set(name, newProfileData());
    if (!this.profiles.includes(name)) this.profiles.push(name);
    this.currentProfile = name;
    if (!this.silentProfileEvents) this.emitEvent('CurrentProfileChanged', { profileName: name });
  }

  // ObsClient に渡す WebSocket の代わり
  WebSocketImpl() {
    const fake = this;
    return class FakeSocket {
      constructor(url) {
        this.url = url;
        this.listeners = { message: [], close: [], error: [], open: [] };
        this.closed = false;
        this.identified = false;
        fake.sockets.add(this);
        this.challenge = 'challenge123';
        this.salt = 'salt456';
        if (fake.down) {
          // OBS が起動していない: つながらずに切れる
          setTimeout(() => this.close(1006), 1);
          return;
        }
        setTimeout(() => {
          const d = { obsWebSocketVersion: '5.5.4', rpcVersion: 1 };
          if (fake.password) d.authentication = { challenge: this.challenge, salt: this.salt };
          this.deliver(0, d);
        }, 1);
      }

      addEventListener(type, fn) {
        this.listeners[type]?.push(fn);
      }

      deliver(op, d) {
        if (this.closed) return;
        const data = JSON.stringify({ op, d });
        for (const fn of this.listeners.message) fn({ data });
      }

      send(raw) {
        if (this.closed) throw new Error('closed');
        const { op, d } = JSON.parse(raw);
        setTimeout(() => fake.handle(this, op, d), 1);
      }

      close(code = 1000) {
        if (this.closed) return;
        this.closed = true;
        fake.sockets.delete(this);
        setTimeout(() => {
          for (const fn of this.listeners.close) fn({ code, reason: '' });
        }, 1);
      }
    };
  }

  emitEvent(eventType, eventData) {
    for (const s of this.sockets) if (s.identified) s.deliver(5, { eventType, eventIntent: 0, eventData });
  }

  handle(socket, op, d) {
    if (op === 1) {
      if (this.password && d.authentication !== auth(this.password, socket.salt, socket.challenge)) {
        socket.close(4009);
        return;
      }
      socket.identified = true;
      socket.deliver(2, { negotiatedRpcVersion: 1 });
      return;
    }
    if (this.silent) return;
    if (op === 6) {
      const { requestType, requestId, requestData } = d;
      const [requestStatus, responseData] = this.answer(requestType, requestData);
      socket.deliver(7, { requestType, requestId, requestStatus, ...(responseData ? { responseData } : {}) });
    } else if (op === 8) {
      const results = d.requests.map(({ requestType, requestData }) => {
        const [requestStatus, responseData] = this.answer(requestType, requestData);
        return { requestType, requestStatus, ...(responseData ? { responseData } : {}) };
      });
      socket.deliver(9, { requestId: d.requestId, results });
    }
  }

  answer(type, data) {
    this.log.push([type, data]);
    if (this.failOn?.(type, data || {})) return [fail(702, 'わざと失敗')];
    try {
      const r = this.request(type, data || {});
      return r?.__fail ? [r.__fail] : [OK, r];
    } catch (err) {
      return [fail(500, err.message)];
    }
  }

  scene(name) {
    const s = this.scenes.get(name);
    if (!s) throw Object.assign(new Error(`no scene ${name}`), {});
    return s;
  }

  calls(type) {
    return this.log.filter(([t]) => t === type).map(([, d]) => d);
  }

  request(type, d) {
    const notFound = (what) => ({ __fail: fail(600, `${what} が見つかりません`) });
    switch (type) {
      case 'GetVersion':
        return { obsVersion: this.version, obsWebSocketVersion: '5.5.4', rpcVersion: 1, availableRequests: [], supportedImageFormats: ['png'], platform: 'windows', platformDescription: 'Windows 11' };
      case 'GetStreamStatus':
        return { outputActive: this.streaming, outputReconnecting: false, outputTimecode: '00:00:00.000', outputDuration: this.streaming ? this.streamMs : 0, outputCongestion: 0, outputBytes: 0, outputSkippedFrames: 0, outputTotalFrames: 0 };
      case 'GetRecordStatus':
        return { outputActive: this.recording || Date.now() < this.recordStaleUntil, outputPaused: false, outputTimecode: '00:00:00.000', outputDuration: 0, outputBytes: 0 };
      case 'GetInputKindList':
        return { inputKinds: this.inputKinds };
      case 'GetProfileList':
        return { currentProfileName: this.currentProfile, profiles: this.profiles };
      case 'CreateProfile':
        setTimeout(() => this.switchProfile(d.profileName), this.profileCreateDelayMs);
        return {};
      case 'SetCurrentProfile':
        if (!this.profiles.includes(d.profileName)) return notFound('プロファイル');
        this.switchProfile(d.profileName);
        return {};
      case 'SetVideoSettings':
        if (!this.ignoreVideo) Object.assign(this.video, d);
        return {};
      case 'GetVideoSettings':
        return { ...this.video };
      case 'SetProfileParameter':
        this.profileParams[`${d.parameterCategory}.${d.parameterName}`] = d.parameterValue;
        return {};
      case 'GetProfileParameter': {
        const v = this.profileParams[`${d.parameterCategory}.${d.parameterName}`];
        return { parameterValue: v ?? null, defaultParameterValue: null };
      }
      case 'GetStreamServiceSettings':
        return this.streamService || { streamServiceType: 'rtmp_common', streamServiceSettings: { service: 'Twitch', key: 'secret-key' } };
      case 'SetStreamServiceSettings':
        this.streamService = d;
        return {};
      case 'GetSceneCollectionList':
        return { currentSceneCollectionName: this.currentCollection, sceneCollections: this.collections };
      case 'CreateSceneCollection':
        // 本物の OBS は新しいコレクションに「シーン」を1つ作って切りかえる
        this.collections.push(d.sceneCollectionName);
        this.currentCollection = d.sceneCollectionName;
        this.scenes = new Map([['シーン', []]]);
        this.programScene = 'シーン';
        for (const [name, inp] of [...this.inputs]) if (!['wasapi_output_capture', 'wasapi_input_capture'].includes(inp.kind)) this.inputs.delete(name);
        return {};
      case 'SetCurrentSceneCollection':
        this.currentCollection = d.sceneCollectionName;
        return {};
      case 'GetSceneList':
        return { currentProgramSceneName: this.programScene, scenes: [...this.scenes.keys()].map((sceneName, i) => ({ sceneName, sceneIndex: i })) };
      case 'CreateScene':
        if (this.scenes.has(d.sceneName)) return { __fail: fail(601, 'もうあります') };
        this.scenes.set(d.sceneName, []);
        setTimeout(() => this.emitEvent('SceneCreated', { sceneName: d.sceneName, isGroup: false }), 1);
        return { sceneUuid: `uuid-${d.sceneName}` };
      case 'RemoveScene':
        this.scenes.delete(d.sceneName);
        setTimeout(() => this.emitEvent('SceneRemoved', { sceneName: d.sceneName, isGroup: false }), 1);
        return {};
      case 'GetSceneItemList':
        if (!this.scenes.has(d.sceneName)) return notFound('シーン');
        return { sceneItems: this.scene(d.sceneName).map((it) => ({ sceneItemId: it.id, sourceName: it.source, sceneItemEnabled: it.enabled, sceneItemTransform: { ...it.transform } })) };
      case 'GetSpecialInputs':
        return this.special;
      case 'GetInputList':
        return { inputs: [...this.inputs.entries()].map(([inputName, v]) => ({ inputName, inputKind: v.kind, unversionedInputKind: v.kind })) };
      case 'CreateInput': {
        if (this.inputs.has(d.inputName)) return { __fail: fail(601, 'その名前のソースはもうあります') };
        if (!this.scenes.has(d.sceneName)) return notFound('シーン');
        if (!this.inputKinds.includes(d.inputKind)) return { __fail: fail(605, '知らない種類です') };
        this.inputs.set(d.inputName, { kind: d.inputKind, settings: { ...(d.inputSettings || {}) }, muted: false });
        const id = this.nextItemId++;
        this.scene(d.sceneName).push({ id, source: d.inputName, enabled: d.sceneItemEnabled !== false, transform: {} });
        return { inputUuid: `uuid-${d.inputName}`, sceneItemId: id };
      }
      case 'RemoveInput':
        if (!this.inputs.has(d.inputName)) return notFound('ソース');
        this.inputs.delete(d.inputName);
        for (const items of this.scenes.values()) for (let i = items.length - 1; i >= 0; i--) if (items[i].source === d.inputName) items.splice(i, 1);
        return {};
      case 'SetInputSettings': {
        const inp = this.inputs.get(d.inputName);
        if (!inp) return notFound('ソース');
        inp.settings = d.overlay === false ? { ...d.inputSettings } : { ...inp.settings, ...d.inputSettings };
        return {};
      }
      case 'GetSourceFilterList':
        if (!this.inputs.has(d.sourceName)) return notFound('ソース');
        return { filters: this.inputs.get(d.sourceName).filters || [] };
      case 'CreateSourceFilter':
        (this.inputs.get(d.sourceName).filters ??= []).push({ filterName: d.filterName, filterKind: d.filterKind, filterSettings: d.filterSettings, filterEnabled: true });
        return {};
      case 'SetSourceFilterEnabled': {
        const f = this.inputs.get(d.sourceName)?.filters?.find((x) => x.filterName === d.filterName);
        if (!f) return notFound('フィルター');
        f.filterEnabled = d.filterEnabled;
        return {};
      }
      case 'GetSceneItemId': {
        if (!this.scenes.has(d.sceneName)) return notFound('シーン');
        const it = this.scene(d.sceneName).find((x) => x.source === d.sourceName);
        if (!it) return notFound('シーンアイテム');
        return { sceneItemId: it.id };
      }
      case 'CreateSceneItem': {
        if (!this.inputs.has(d.sourceName)) return notFound('ソース');
        const id = this.nextItemId++;
        this.scene(d.sceneName).push({ id, source: d.sourceName, enabled: d.sceneItemEnabled !== false, transform: {} });
        return { sceneItemId: id };
      }
      case 'SetSceneItemTransform': {
        const it = this.scene(d.sceneName).find((x) => x.id === d.sceneItemId);
        if (!it) return notFound('シーンアイテム');
        Object.assign(it.transform, d.sceneItemTransform);
        return {};
      }
      case 'SetSceneItemEnabled': {
        const it = this.scene(d.sceneName).find((x) => x.id === d.sceneItemId);
        if (!it) return notFound('シーンアイテム');
        it.enabled = d.sceneItemEnabled;
        return {};
      }
      case 'SetInputAudioMonitorType': {
        const inp = this.inputs.get(d.inputName);
        if (!inp) return notFound('ソース');
        inp.monitorType = d.monitorType;
        return {};
      }
      case 'GetInputPropertiesListPropertyItems': {
        const inp = this.inputs.get(d.inputName);
        if (!inp) return notFound('ソース');
        if (d.propertyName !== 'window') return { propertyItems: [] };
        return { propertyItems: this.windows.map((w) => ({ ...w, itemEnabled: true })) };
      }
      case 'GetInputMute': {
        const inp = this.inputs.get(d.inputName);
        if (!inp) return notFound('ソース');
        if (['image_source', 'color_source_v3'].includes(inp.kind)) return { __fail: fail(604, 'The specified input does not support audio.') };
        return { inputMuted: inp.muted };
      }
      case 'SetInputMute': {
        const inp = this.inputs.get(d.inputName);
        if (!inp) return notFound('ソース');
        const changed = inp.muted !== d.inputMuted;
        inp.muted = d.inputMuted;
        if (changed) setTimeout(() => this.emitEvent('InputMuteStateChanged', { inputName: d.inputName, inputMuted: inp.muted }), 1);
        return {};
      }
      case 'ToggleInputMute': {
        const inp = this.inputs.get(d.inputName);
        if (!inp) return notFound('ソース');
        inp.muted = !inp.muted;
        setTimeout(() => this.emitEvent('InputMuteStateChanged', { inputName: d.inputName, inputMuted: inp.muted }), 1);
        return { inputMuted: inp.muted };
      }
      case 'GetCurrentProgramScene':
        return { sceneName: this.programScene, currentProgramSceneName: this.programScene };
      case 'SetCurrentProgramScene':
        if (!this.scenes.has(d.sceneName)) return notFound('シーン');
        this.programScene = d.sceneName;
        setTimeout(() => this.emitEvent('CurrentProgramSceneChanged', { sceneName: d.sceneName }), 1);
        return {};
      case 'StartStream':
        if (this.streaming) return { __fail: fail(500, 'もう配信中') };
        if (this.refuseStart) return {};
        setTimeout(() => {
          this.streaming = true;
          this.emitEvent('StreamStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED' });
        }, this.startDelayMs);
        return {};
      case 'StopStream':
        if (!this.streaming) return { __fail: fail(501, '配信していません') };
        setTimeout(() => {
          this.streaming = false;
          this.emitEvent('StreamStateChanged', { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STOPPED' });
        }, 5);
        return {};
      case 'StartRecord':
        if (this.recording) return { __fail: fail(500, 'もう録画中') };
        this.recording = true;
        setTimeout(() => this.emitEvent('RecordStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED', outputPath: null }), 1);
        return {};
      case 'StopRecord': {
        if (!this.recording) return { __fail: fail(501, '録画していません') };
        this.recording = false;
        this.recordStaleUntil = Date.now() + 80; // OBS 33 と同じく、終わった知らせのすぐあとは、まだ「録画中」と答える
        const outputPath = `${this.recordDir}/2026-12-20 20-00-0${this.recordCount++}.mkv`;
        setTimeout(() => this.emitEvent('RecordStateChanged', { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STOPPED', outputPath }), 1);
        return { outputPath };
      }
      case 'GetRecordDirectory':
        return { recordDirectory: this.recordDir };
      default:
        return { __fail: fail(204, `知らない操作: ${type}`) };
    }
  }
}
