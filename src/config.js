// 設定の読み書き。
// ふつうの設定は data/settings.json、鍵やトークンは data/secrets.json に分けて置く。
// どちらもあなたの PC の中だけに置き、リポジトリには入れない(.gitignore 済み)。
import { OLD_BASE, STUDIO_SCENES } from './names.js';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { randomId } from './util/text.js';
import { voiceCredit } from './tts/voices.js';
import { onAirSites } from './stream/sites.js';

export const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const PACKAGE = JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8'));
export const VERSION = PACKAGE.version;
export const HOMEPAGE = PACKAGE.homepage || ''; // 公開している場所。決まるまでは空

// 勝敗の数の名前(settings.mr と、配信の記録)
export const MATCH_COUNTS = ['wins', 'losses', 'casualWins', 'casualLosses', 'hubWins', 'hubLosses', 'roomWins', 'roomLosses', 'otherWins', 'otherLosses'];

export const DEFAULTS = {
  appVersion: '', // この設定を最後に使った版
  server: { port: 8910, lan: false },
  // はじめの案内。use: stream(配信する)か record(録画だけ)か watch(録画を見て分析するだけ)。sf6: ストリートファイター6の画面を出すか。all: 使わない画面も出す
  guide: { done: false, use: 'stream', sf6: true, all: false },
  broadcast: { software: 'studio', sceneBase: '配信者現る' }, // 配信ソフト。studio(かんたん配信)か streamlabs か obs
  // かんたん配信。鍵は secrets.json。sceneMain・sceneAfk・micSource は、ほかの配信ソフトと形をそろえるため
  studio: {
    ...STUDIO_SCENES, micSource: '',
    toTwitch: true, toYoutube: false, toSecond: false, secondName: 'X', secondUrl: '',
    openYoutube: true, openX: true, // 配信を始めるときに、YouTube のライブ配信の画面と、X のライブスタジオを開く
    quality: '1080p60', // studio/studio.js の QUALITY
    micDevice: '', // 空なら Windows の決まり。none なら使わない
    micVolume: 1, micClean: true, gameVolume: 0.7,
    face: 'none', // 顔の所に映すもの。none・camera・silhouette
    camera: '', cameraKey: 'none', // カメラの名前と、透明にする色(none・auto・green・blue)
    record: true, recordDir: '', // 配信と一緒に録画するか。場所が空なら「ビデオ」の中の「配信者現る」
    recordView: 'game', // 使い方が「録画だけ」のときに録るもの。game(ゲームだけを画面いっぱい)か parts(配信と同じ並び)
    audioDelayMs: 0,
  },
  // Streamlabs のシーンとマイクの名前。micSource は空なら自動で選ぶ
  streamlabs: { sceneMain: 'シーン', sceneAfk: 'シーン (1)', micSource: '' },
  // OBS のシーンとマイクの名前と、WebSocket サーバーの番号。パスワードは secrets.json の obsPassword
  obs: { port: 4455, sceneMain: '配信者現る', sceneAfk: '配信者現る 離席中', micSource: '' },
  // まとめて起動するソフト。voicevoxPath は空なら自動で探す
  launch: {
    voicevox: true,
    voicevoxGpu: true,
    voicevoxPath: '',
    avatar: 'none', // vseeface・vts・silhouette(絵だけ)・none
    vseefacePath: '',
    vtsPath: 'C:\\Program Files (x86)\\Steam\\steamapps\\common\\VTube Studio\\VTube Studio.exe',
    streamlabs: true, // 配信ソフト(Streamlabs か OBS)を起動するか
    streamlabsPath: 'C:\\Program Files\\Streamlabs OBS\\Streamlabs OBS.exe',
    obsPath: '', // 空なら自動で探す
  },
  stream: {
    title: 'ゲーム配信',
  },
  // userId などはログインしたときに自動で入る(手で入れなくてよい)
  twitch: {
    enabled: true, clientId: '', titleTemplate: '【{game}】{title}', chat: true, alerts: true,
    userId: '', login: '', displayName: '', tokenExpiresAt: 0,
  },
  // 動画の投稿と、配信中のチャット・視聴者数(4章)に使う。channelId などはログインしたときに自動で入る
  youtube: { chat: true, alerts: true, clientId: '', titleTemplate: '【{game}】{title}', channelId: '', channelTitle: '', tokenExpiresAt: 0 },
  x: {
    api: false, // X の API での投稿。公開する版では使わない(画面に選ぶ所はない)
    enabled: true, clientId: '', titleTemplate: '【{game}】{title}', allowLong: false, postMode: 'quote',
    userId: '', username: '', tokenExpiresAt: 0,
  },
  discord: { notifyOnLive: false, liveMessage: '配信を始めました！ {game}「{title}」\n{links}' },
  game: { mode: 'auto', manual: '', mappings: [] },
  // from: 配信に乗せるチャット・視聴者数・アラート・読み上げのサイト。auto・twitch・youtube・both(stream/sites.js)
  chat: { from: 'auto', fontSize: 26, maxMessages: 12, fadeSec: 0, showPlatform: true },
  tts: {
    enabled: false,
    engine: 'windows', // 声の種類(tts/voices.js の VOICES)
    windowsVoice: '', // 空なら、はじめに見つかった日本語の声
    engineUrl: 'http://127.0.0.1:50021', // ここから下の3つは VOICEVOX
    speaker: 3,
    speakerName: 'ずんだもん',
    speed: 1.15,
    pitch: 0,
    intonation: 1,
    volume: 1,
    readName: true,
    nameSuffix: 'さん',
    maxLength: 60,
    platforms: { twitch: true, youtube: true },
    skipPrefix: '!',
    ignoreUsers: ['nightbot', 'streamelements', 'moobot', 'streamlabs', 'fossabot', 'wizebot', 'sery_bot'],
    ngWords: [],
    dictionary: [
      ['草', 'くさ'],
      ['8888', 'パチパチパチ'],
      ['gg', 'グッドゲーム'],
      ['GG', 'グッドゲーム'],
      ['MR', 'エムアール'],
      ['SF6', 'スト6'],
    ],
    readAlerts: true,
    maxQueue: 10,
  },
  alerts: {
    sound: true,
    volume: 0.6,
    durationSec: 6,
    types: {
      follow: { enabled: true, template: '{user} さん、フォローありがとう！' },
      sub: { enabled: true, template: '{user} さん、サブスクありがとう！' },
      gift: { enabled: true, template: '{user} さん、サブギフト {count} 個ありがとう！' },
      cheer: { enabled: true, template: '{user} さん、{amount} ビッツありがとう！' },
      raid: { enabled: true, template: '{user} さんから {count} 人のレイド、ありがとう！' },
      redeem: { enabled: true, template: '{user} さんが「{reward}」を使いました' },
      superchat: { enabled: true, template: '{user} さん、スーパーチャット {amount} ありがとう！' },
      member: { enabled: true, template: '{user} さん、メンバーシップありがとう！' },
      membergift: { enabled: true, template: '{user} さん、メンバーシップギフト {count} 件ありがとう！' },
    },
  },
  calls: [
    { id: 'discord', name: 'Discord', exe: 'Discord.exe', onStream: false },
    { id: 'line', name: 'LINE', exe: 'LINE.exe', onStream: false },
  ],
  afk: { message: 'ただいま離席中', sub: 'すぐに戻ります', muteMic: true, muteCalls: true, minutes: 5 },
  clock: { showDate: true, showSeconds: true, showUptime: true },
  // auto: SF6 の画面から自動で読む / capture: 撮り方。window(ゲームの窓だけ)か screen(モニター全体)
  // wins・losses はランクマッチ、casual はカジュアル、hub はバトルハブ、room はカスタムルーム、other は種類のわからない人との対戦
  // lastKind は、最後に決着がついた種類(ranked・casual・hub・room・other)
  mr: { visible: true, character: '', current: null, start: null, wins: 0, losses: 0, casualWins: 0, casualLosses: 0, hubWins: 0, hubLosses: 0, roomWins: 0, roomLosses: 0, otherWins: 0, otherLosses: 0, lastKind: '', auto: true, capture: 'window' },
  // 待ち時間を切った動画で、相手の何を隠すか(name 名前 / comment コメント・称号 / club クラブ名)と、隠し方。mosaic か blur か black
  edit: { hide: { name: true, comment: true, club: true }, hideStyle: 'mosaic' },
  coach: { auto: true }, // 録画が終わったら、負けた場面を自動で探す(料金なし。)
  load: { record: true, net: true }, // ゲーム・配信・録画のあいだ、PC の重さと(net)回線の様子を残す
  // buttons: 絵の位置ごとの技({ 'leverless.classic': { X: 'LP', … } })。wiring: 押したときの番号({ leverless: { X: 2, up: 12, … } })。null は、はじめの形
  controller: { layout: 'leverless', scheme: 'classic', buttons: null, wiring: null, history: true, historyLength: 14, deadzone: 0.5 },
  analysis: {
    ai: 'gemini', // 使う AI(analysis/ai.js の AIS)
    claudeModel: 'claude-opus-5-6',
    openaiModel: 'gpt-6.1-terra',
    model: 'gemini-3.8-flash', // 値段がわかっているものを初期値にする
    detail: 'standard', // standard か high(analysis/clip.js の DETAILS)
    scope: 'all', // AI に見せる試合。all(全部)か lost(負けた試合だけ)
    autoAfterStream: false,
    autoMaxYen: 300, // 自動の分析で、1回に使ってよい円
    keyPlan: 'paid', // Gemini のキー。paid(有料枠)か free(無料枠)。見分けられないので、使う人が選ぶ
    ffmpegPath: 'ffmpeg',
    ffprobePath: 'ffprobe',
    recordDir: '', // 配信ソフトの録画の場所のほかに、録画をさがすフォルダ
    hashtags: '#スト6 #SF6',
  },
};

// 鍵やトークンの名前。これらは settings.json には書かない
export const SECRET_KEYS = [
  'panelToken',
  'obsPassword',
  'twitchStreamKey', // 手で入れたときだけ。ふつうは配信のたびに Twitch から受け取る
  'youtubeStreamKey',
  'secondStreamKey',
  'twitchAccessToken',
  'twitchRefreshToken',
  'youtubeClientSecret',
  'youtubeAccessToken',
  'youtubeRefreshToken',
  'youtubeUploadUrl', // 送りかけの動画の送り先
  'xAccessToken',
  'xRefreshToken',
  'geminiApiKey',
  'claudeApiKey',
  'openaiApiKey',
  'discordWebhookUrl',
];

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

// 既定値に、保存されていた値をかぶせる(配列はまるごと置きかえる)
export function deepMerge(base, patch) {
  if (!isPlainObject(base)) return patch === undefined ? base : patch;
  const out = { ...base };
  if (!isPlainObject(patch)) return out;
  for (const [k, v] of Object.entries(patch)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (isPlainObject(v) && isPlainObject(base[k])) out[k] = deepMerge(base[k], v);
    else out[k] = v;
  }
  return out;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw new Error(`${path.basename(file)} が読めません(壊れているかもしれません): ${err.message}`);
  }
}

// 書きかけで電源が切れても壊れないよう、別名で書いてから置きかえる
function writeJsonAtomic(file, value, mode) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { encoding: 'utf8', mode });
  fs.renameSync(tmp, file);
}

// 送られてきた設定を、はじめの値と同じ形(数・はい/いいえ・文字・一覧)かどうか確かめる。
// はじめの値が null のもの(MR の値、ボタンの設定など)は形を決めていないので、そのまま受け取る
export function sanitizeSetting(def, value, where) {
  const fail = () => {
    throw new Error(`設定「${where}」の値の形が正しくありません`);
  };
  if (def === null || def === undefined) return value;
  if (Array.isArray(def)) {
    if (!Array.isArray(value) || value.length > 500) fail();
    return value;
  }
  if (isPlainObject(def)) {
    if (!isPlainObject(value)) fail();
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (Object.prototype.hasOwnProperty.call(def, k)) out[k] = sanitizeSetting(def[k], v, `${where}.${k}`);
    }
    return out;
  }
  if (typeof def === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) fail();
    return value;
  }
  if (typeof def === 'boolean') {
    if (typeof value !== 'boolean') fail();
    return value;
  }
  if (typeof def === 'string') {
    if (typeof value !== 'string') fail();
    return value.slice(0, 2000);
  }
  return value;
}

export class Config extends EventEmitter {
  constructor(dataDir) {
    super();
    this.dataDir = dataDir;
    this.settingsFile = path.join(dataDir, 'settings.json');
    this.secretsFile = path.join(dataDir, 'secrets.json');
    this.settings = structuredClone(DEFAULTS);
    this.secrets = {};
  }

  load() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const saved = readJson(this.settingsFile);
    if (Object.keys(saved).length && saved.appVersion !== VERSION) this.keepOld(saved.appVersion);
    if (saved.tts && saved.tts.engine === undefined) saved.tts.engine = 'voicevox'; // 声を選べるようになる前から使っている
    if (Object.keys(saved).length) {
      if (saved.guide === undefined) saved.guide = { done: true }; // 案内ができる前から使っている
      if (saved.broadcast?.sceneBase === undefined) { // 名前が決まる前から使っている。配信ソフトに作ったシーンの名前のまま使う
        saved.broadcast = { ...saved.broadcast, sceneBase: OLD_BASE };
        saved.obs = { sceneMain: OLD_BASE, sceneAfk: `${OLD_BASE} 離席中`, ...saved.obs };
      }
    }
    this.settings = deepMerge(structuredClone(DEFAULTS), saved);
    this.settings.appVersion = VERSION;
    Object.assign(this.settings.studio, STUDIO_SCENES); // 前の名前で残っていても、いまの名前にする
    this.secrets = readJson(this.secretsFile);
    if (!this.secrets.panelToken) {
      this.secrets.panelToken = randomId(24);
      this.saveSecrets();
    }
    this.saveSettings();
    return this;
  }

  // 版が変わったら、前の設定を控えておく。控えられなくても、起動は続ける
  keepOld(version) {
    const from = /^\d+\.\d+\.\d+[\w.-]{0,20}$/.test(version) ? version : 'old';
    const time = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
    try {
      fs.mkdirSync(path.join(this.dataDir, 'backups'), { recursive: true });
      fs.copyFileSync(this.settingsFile, path.join(this.dataDir, 'backups', `settings-${from}-${time}.json`));
    } catch { /* 控えがなくても使える */ }
  }

  saveSettings() {
    writeJsonAtomic(this.settingsFile, this.settings, 0o644);
  }

  saveSecrets() {
    writeJsonAtomic(this.secretsFile, this.secrets, 0o600);
  }

  update(patch) {
    if (!isPlainObject(patch)) throw new Error('設定の形が正しくありません');
    const clean = {};
    for (const [k, v] of Object.entries(patch)) {
      if (k in DEFAULTS) clean[k] = sanitizeSetting(DEFAULTS[k], v, k); // 知らない項目は受け付けない
    }
    this.settings = deepMerge(this.settings, clean);
    this.saveSettings();
    this.emit('change', Object.keys(clean));
    return this.settings;
  }

  getSecret(key) {
    return this.secrets[key] || '';
  }

  setSecret(key, value) {
    if (!SECRET_KEYS.includes(key)) throw new Error(`知らない鍵の名前: ${key}`);
    if (value === '' || value === null || value === undefined) delete this.secrets[key];
    else this.secrets[key] = String(value);
    this.saveSecrets();
    this.emit('secret', key);
  }

  // 操作パネルに渡す形。鍵そのものは渡さず「入っているかどうか」だけ伝える
  publicView() {
    const present = {};
    for (const k of SECRET_KEYS) if (k !== 'panelToken') present[k] = Boolean(this.secrets[k]);
    return { settings: this.settings, secrets: present };
  }

  // オーバーレイ(配信ソフトのブラウザソース)が使う設定だけ
  overlayView() {
    const s = this.settings;
    return {
      title: s.stream.title,
      chat: { ...s.chat, sites: onAirSites(s) },
      clock: s.clock,
      mr: s.mr,
      controller: s.controller,
      afk: s.afk,
      alerts: { sound: s.alerts.sound, volume: s.alerts.volume, durationSec: s.alerts.durationSec },
      tts: { enabled: s.tts.enabled, credit: voiceCredit({ ...s.tts, enabled: true }) },
    };
  }
}
