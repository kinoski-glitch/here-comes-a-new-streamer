// このツールの入り口。start.bat(Windows)か「npm start」で動かす。
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { Config, APP_ROOT } from './config.js';
import { Bus } from './bus.js';
import { createServer } from './server.js';
import { registerApi } from './api.js';
import { StreamlabsClient } from './streamlabs/client.js';
import { backupScenes } from './streamlabs/files.js';
import { SceneBuilder } from './streamlabs/scene.js';
import { ObsClient } from './obs/client.js';
import { backupObsScenes } from './obs/files.js';
import { ObsSceneBuilder } from './obs/scene.js';
import { TrialScene, studioLayout } from './broadcast/trial.js';
import { SceneExport } from './broadcast/export.js';
import { detectGame, recentProcesses } from './game/detect.js';
import { Games } from './game/games.js';
import { Software } from './broadcast/software.js';
import { StreamlabsSoftware } from './broadcast/streamlabs.js';
import { ObsSoftware } from './broadcast/obs.js';
import { StudioSoftware, oldRecordDir, studioScene } from './studio/studio.js';
import { Twitch } from './platforms/twitch.js';
import { YouTube } from './platforms/youtube.js';
import { X } from './platforms/x.js';
import { Discord } from './platforms/discord.js';
import { TtsReader } from './tts/reader.js';
import { Alerts } from './stream/alerts.js';
import { StreamControl } from './stream/control.js';
import { Sessions } from './stream/sessions.js';
import { Viewers } from './stream/viewers.js';
import { YouTubeLive } from './stream/youtube-live.js';
import { onAirSites } from './stream/sites.js';
import { MrReader } from './game/mr/reader.js';
import { MatchLog } from './game/matches.js';
import { SceneBook } from './game/scenes/book.js';
import { Timelines } from './game/scenes/timeline.js';
import { ControllerLog } from './game/controller-log.js';
import { LoadLog } from './pc/load.js';
import { LagLog } from './pc/lag.js';
import { SpeedTest } from './pc/speed.js';
import { driverErrors } from './pc/driver.js';
import { Analyzer } from './analysis/analyze.js';
import { aiOf, isFree } from './analysis/ai.js';
import { createLogger, logEvents } from './util/log.js';
import { guard, LogFile } from './util/logfile.js';
import { Reporter } from './report.js';
import { VideoStore } from './videos/store.js';
import { Uploader } from './videos/uploader.js';
import { Editor } from './videos/editor.js';
import { Shelf } from './videos/shelf.js';
import { VoiceLog } from './pc/voice.js';
import { Layouts, layoutWant, studioView } from './layouts/layouts.js';
import { useFfmpeg } from './ffmpeg.js';
import { Guide } from './guide.js';
import { OLD_BASE, setBase } from './names.js';
import { qrMatrix } from '../public/panel/qr.js';
import { Launcher } from './launch/launcher.js';
import { homeView } from './home.js';
import { startDemo, demoHome, demoLaunchOptions, demoDriverErrors, demoNet, demoSpeed, demoVideos } from './demo.js';

const log = createLogger('本体');

function checkNode() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 4)) {
    console.error(`Node.js ${process.versions.node} は古すぎます。https://nodejs.org/ja から LTS 版(22 以降)を入れてください`);
    process.exit(1);
  }
}

function parseArgs(argv) {
  const args = { tray: false, demo: false, prepare: false, open: true, port: null, dataDir: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--demo') args.demo = true;
    else if (a === '--prepare') args.prepare = true;
    else if (a === '--tray') args.tray = true; // 起動役(installer/launcher.cs)から動いている
    else if (a === '--no-open') args.open = false;
    else if (a === '--port') args.port = Number(argv[++i]);
    else if (a === '--data') args.dataDir = argv[++i];
  }
  return args;
}

export async function startHub(options = {}) {
  const dataDir = options.dataDir || process.env.HUB_DATA_DIR || path.join(APP_ROOT, 'data');
  const config = new Config(dataDir).load();
  setBase(config.settings.broadcast.sceneBase);
  if (options.demo) {
    config.settings.guide.done = true;
    config.settings.broadcast.software = 'streamlabs'; // お試しでは、偽物の Streamlabs につなぐ
    config.saveSettings = () => {}; // お試しで変えたものを、本物の設定に残さない
    config.saveSecrets = () => {};
  }
  const logFile = options.demo ? null : new LogFile({ dir: path.join(dataDir, 'logs'), secrets: () => Object.values(config.secrets) }).start();
  const port = options.port || config.settings.server.port;
  const bus = new Bus();
  const sessions = new Sessions(dataDir);
  const streamlabs = new StreamlabsClient(options.streamlabs || {});
  const obs = new ObsClient(options.obs || {});
  const games = new Games({ config, userDir: options.demo ? null : path.join(dataDir, 'games') });
  const layouts = new Layouts({ userDir: options.demo ? null : path.join(dataDir, 'layouts'), genreOf: (c) => games.genreOf(c) });
  const studio = new StudioSoftware({
    config, bus, port, dataDir,
    twitchKey: () => twitch.streamKey(),
    twitchTitle: async () => {
      if (!twitch.isLoggedIn()) return; // 鍵を手で入れて使っている
      const game = await control.resolveGame();
      await twitch.updateChannel({ title: control.titleFor('twitch', game), category: game?.category });
    },
    youtubeReady: () => youtubeLive.ready(),
    layout: () => studioLayout(studioView(layouts.resolve(layoutWant(bus.state)), config.settings)),
    ...(options.studio || {}),
  });
  const software = new Software({
    list: [
      new StreamlabsSoftware({ client: streamlabs }),
      new ObsSoftware({ client: obs, options: () => ({ port: config.settings.obs.port, password: config.getSecret('obsPassword') }) }),
      studio,
    ],
    choose: () => config.settings.broadcast.software,
  });
  const twitch = new Twitch({ config, bus, ...(options.twitch || {}) });
  const youtube = new YouTube({ config, bus, port, ...(options.youtube || {}) });
  const x = new X({ config, bus, port, ...(options.x || {}) });
  const discord = new Discord({ config, ...(options.discord || {}) });
  const tts = new TtsReader({ config, bus, ...(options.tts || {}) });
  const alerts = new Alerts({ config, bus, tts });
  const twitchTitle = (want) => (twitch.isLoggedIn() ? twitch.updateChannel(want) : null);
  const control = new StreamControl({ config, bus, software, discord, sessions, twitchTitle, gameDetector: () => detectGame(games.own()), ...(options.control || {}) });
  if (!options.demo) new Viewers({ bus, twitch, ...(options.viewers || {}) });
  const youtubeLive = new YouTubeLive({ config, bus, youtube, off: options.demo, file: options.demo ? null : path.join(dataDir, 'youtube-use.json'), onAlert: (a) => alerts.handle(a), refused: () => studio.outs.some((o) => o.target.id === 'youtube' && o.state === 'failed'), renew: () => studio.renewYoutube(), ...(options.youtubeLive || {}) });
  const matches = new MatchLog({ dir: options.demo ? null : path.join(dataDir, 'matches'), bus });
  const mrReader = new MrReader({ config, bus, matches, ...(options.mrReader || {}) });
  const sceneBuilders = {
    streamlabs: new SceneBuilder({ streamlabs, bus, port, backup: () => backupScenes(dataDir), avatar: () => config.settings.launch.avatar, onAfkScene: (name) => config.update({ streamlabs: { sceneAfk: name } }), ...(options.scene || {}) }),
    obs: new ObsSceneBuilder({ obs, bus, port, backup: () => backupObsScenes(dataDir), avatar: () => config.settings.launch.avatar, onScenes: (names) => config.update({ obs: names }), ...(options.obsScene || {}) }),
    studio: studioScene(studio),
  };
  const trial = new TrialScene({
    config, software, bus, layouts, port, builders: sceneBuilders,
    findGame: () => detectGame(games.own(), recentProcesses),
    refreshGame: () => control.resolveGame(),
    onSpoiler: () => tts.clear(),
    ...(options.trial || {}),
  });
  const sceneExport = new SceneExport({
    software, bus, layouts, port, builders: sceneBuilders, off: options.demo,
    exe: () => trial.exe,
    exeFor: (categories) => {
      const g = games.all().find((x) => x.exe && categories.some((c) => c.toLowerCase() === String(x.category || x.name).toLowerCase()));
      return g?.exe || null;
    },
    ...(options.sceneExport || {}),
  });
  const launcher = new Launcher({ config, bus, onEngineReady: () => tts.checkEngine(), softwareReady: () => software.connected, ...(options.demo ? demoLaunchOptions() : {}), ...(options.launcher || {}) });
  const controllers = new ControllerLog(options.demo ? null : path.join(dataDir, 'controller-log.json'));
  controllers.note(config.settings.controller);
  const timelines = new Timelines({ config, matches, controllers, dir: options.demo ? null : path.join(dataDir, 'timelines'), backupDir: path.join(dataDir, 'backups'), ...(options.timelines || {}) });
  // 録画のあるフォルダ: 配信ソフトの録画の場所と、「はじめの案内」で選んだ場所。前から使っている人は、前の名前のフォルダも
  const recordDirs = async () => [...new Set([await software.recordDir().catch(() => null), config.settings.analysis.recordDir, config.settings.broadcast.sceneBase === OLD_BASE && oldRecordDir()].filter(Boolean).map((d) => path.normalize(d)))];
  const analyzer = new Analyzer({
    config,
    bus,
    sessions,
    timelines,
    dataDir,
    recordDirs,
    ...(options.analyzer || {}),
  });

  const scenes = new SceneBook({ config, bus, matches, timelines, dir: options.demo ? null : path.join(dataDir, 'scenes'), resolveFile: (file) => analyzer.resolveFile(file), ...(options.scenes || {}) });
  const load = new LoadLog({ config, bus, dir: options.demo ? null : path.join(dataDir, 'load'), finding: () => Boolean(scenes.job), findGame: () => detectGame(games.own(), recentProcesses), ...(options.demo ? { net: demoNet } : {}), ...(options.load || {}) });
  const lag = new LagLog({ dir: options.demo ? null : path.join(dataDir, 'lag'), load, timelines });
  const speed = new SpeedTest({ file: options.demo ? null : path.join(dataDir, 'speed.json'), streaming: () => bus.state.streaming && !options.demo, ...(options.demo ? { measure: demoSpeed } : {}), ...(options.speed || {}) });
  const store = new VideoStore(options.demo ? null : path.join(dataDir, 'videos.json'));
  const uploader = new Uploader({ config, bus, youtube, store, tmpDir: path.join(dataDir, 'tmp'), ...(options.uploader || {}) });
  const editor = new Editor({ config, bus, store, busy: () => uploader.busy(), ...(options.editor || {}) });
  const voice = new VoiceLog({ config, bus, dir: options.demo ? null : path.join(dataDir, 'voice'), ...(options.voice || {}) });
  const videos = options.demo ? demoVideos(bus) : new Shelf({ config, bus, sessions, timelines, scenes, analyzer, youtube, store, uploader, editor, voice, recordDirs, recordingNow: () => studio.writer?.file || null, ...(options.videos || {}) });
  control.onRecorded = (file) => {
    scenes.onRecorded(file);
    if (!options.demo) videos.onRecorded(file);
  };

  // 出来事のつなぎ
  bus.on('chat', (msg) => tts.onChat(msg));
  twitch.on('alert', (a) => alerts.handle(a));
  let obsPort = config.settings.obs.port;
  const looks = () => [config.settings.studio.face, config.settings.studio.recordView, config.settings.guide.use].join();
  let look = looks(); // かんたん配信の並びを決めるもの
  let ttsEngine = config.settings.tts.engine;
  let sites = onAirSites(config.settings).join();
  config.on('change', (keys) => {
    if (keys.includes('controller')) controllers.note(config.settings.controller);
    const nowSites = onAirSites(config.settings).join(); // 送り先を変えると、画面に出すサイトも変わる
    if (nowSites !== sites || keys.some((k) => ['stream', 'chat', 'clock', 'mr', 'controller', 'afk', 'alerts', 'tts'].includes(k))) {
      sites = nowSites;
      bus.publish('overlay-config', config.overlayView());
    }
    if (keys.includes('tts')) {
      if (config.settings.tts.engine !== ttsEngine) {
        ttsEngine = config.settings.tts.engine;
        tts.changed();
      }
      tts.publishState();
    }
    if (keys.includes('server')) srv.setLan(config.settings.server.lan).catch((err) => log.warn(err.message));
    if (keys.includes('broadcast')) software.refresh();
    if (['studio', 'broadcast', 'guide'].some((k) => keys.includes(k))) {
      if (looks() !== look) bus.publish('layout', {});
      look = looks();
      studio.show();
    }
    if (keys.includes('obs') && config.settings.obs.port !== obsPort) {
      obsPort = config.settings.obs.port;
      software.reconnect('obs');
    }
    if (['launch', 'broadcast', 'tts'].some((k) => keys.includes(k))) launcher.refresh();
    if (keys.includes('mr')) mrReader.settingsChanged();
    if (keys.includes('twitch')) twitch.settingsChanged();
    if (keys.includes('streamlabs') || keys.includes('obs') || keys.includes('calls')) control.settingsChanged();
    bus.publish('settings', config.publicView());
  });
  config.on('secret', (key) => {
    if (key === 'obsPassword') software.reconnect('obs');
    bus.publish('settings', config.publicView());
  });
  logEvents.on('log', (entry) => bus.publish('log', entry));
  control.onStreamEnded = (session) => {
    if (!config.settings.analysis.autoAfterStream) return;
    const file = session.recordings?.[session.recordings.length - 1];
    if (!file || !config.getSecret(aiOf(config.settings.analysis).secret)) return;
    try {
      const { autoMaxYen } = config.settings.analysis;
      analyzer.start({ file, sessionId: session.id, limitYen: isFree(config.settings.analysis) ? null : autoMaxYen });
      log.info('配信が終わったので、自動で分析を始めました');
    } catch (err) {
      log.warn('自動の分析を始められませんでした', err.message);
    }
  };

  const guide = new Guide({ config, recordDirs, ...(options.guide || {}) });
  const reporter = new Reporter({ config, bus, studio, software, guide, installed: options.tray === true, ...(options.report || {}) });
  const srv = createServer({ config, bus, port, onPhone: () => options.onPhone?.() });
  registerApi({ srv, config, bus, control, scene: () => sceneBuilders[software.id], trial, sceneExport, studio, twitch, youtube, youtubeLive, x, discord, tts, alerts, analyzer, sessions, matches, scenes, videos, load, lag, speed, driverErrors: options.driverErrors || (options.demo ? demoDriverErrors(load) : driverErrors), launcher, layouts, games, guide, reporter, home: () => (options.demo ? demoHome() : homeView({ sessions, matches, videos: store, scenes })), port });
  await srv.listen();

  tts.publishState();
  if (options.demo) {
    startDemo({ bus, alerts, config, matches, scenes, load, lag, twitch });
  } else {
    software.start();
    trial.start();
    twitch.startIfReady();
    youtube.startIfReady();
    uploader.resumeSaved();
    editor.cleanUp();
    scenes.restore();
    x.startIfReady();
    tts.checkEngine();
    control.resolveGame().catch(() => {});
    // テストでは mrReader: false を渡して、本物の画面を撮らないようにする
    if (process.platform === 'win32' && options.mrReader !== false) mrReader.start();
    if (options.load !== false) load.start();
    if (process.platform === 'win32' && options.voice !== false) voice.start();
  }

  if (options.prepare) launcher.run().catch((err) => log.error('まとめて起動できませんでした', err.message));

  const url = `http://127.0.0.1:${port}/panel/`;
  return {
    url,
    port,
    config,
    bus,
    streamlabs,
    software,
    control,
    twitch,
    youtube,
    x,
    tts,
    alerts,
    analyzer,
    sessions,
    matches,
    scenes,
    videos,
    uploader,
    editor,
    voice,
    load,
    launcher,
    trial,
    studio,
    mrReader,
    srv,
    async close() {
      mrReader.stop();
      scenes.close();
      load.close();
      voice.close();
      await launcher.close();
      tts.close();
      await trial.close();
      software.stop();
      twitch.disconnect();
      youtubeLive.close();
      await uploader.close();
      await editor.close();
      bus.close();
      await srv.close();
      logFile?.close();
    },
  };
}

// 起動役からの合図。「stop」で終わる(配信中・録画中なら、終わらずに知らせる)。「stop!」と、起動役がいなくなったときは、いつでも終わる
function listenTray(hub, stop) {
  let rest = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (s) => {
    const lines = (rest + s).split(/\r?\n/);
    rest = lines.pop().slice(-100);
    for (const line of lines) {
      const { streaming, recording } = hub.bus.state;
      if (line === 'stop!' || (line === 'stop' && !streaming && !recording)) stop();
      else if (line === 'stop') console.log('@busy');
      else if (line === 'phone' || line === 'phone on') tellPhone(hub, line === 'phone on').catch(() => console.log('@phone none'));
    }
  });
  process.stdin.on('end', stop);
  process.stdin.on('error', stop);
}

// 右下のアイコンから出す、スマホ用の QR コード。合言葉が入っているので、記録には残さない
async function tellPhone({ config, srv, port, bus }, on) {
  if (on && !config.settings.server.lan) config.update({ server: { lan: true } });
  if (!config.settings.server.lan) return console.log('@phone off');
  await srv.setLan(true);
  const address = await srv.phoneAddress();
  if (!address) return console.log('@phone none');
  const rows = qrMatrix(`http://${address}:${port}/panel/phone.html?k=${encodeURIComponent(config.getSecret('panelToken'))}`).map((r) => r.map(Number).join(''));
  console.log(`@phone qr ${bus.state.streaming ? 1 : 0} ${rows.join('/')}`);
}

function openBrowser(url) {
  if (process.platform === 'win32') execFile('explorer.exe', [url], () => {});
  else if (process.platform === 'darwin') execFile('open', [url], () => {});
}

// フォルダが別の場所へのつなぎ(ジャンクション)でも動くよう、本当の場所でくらべる
const isMain = Boolean(process.argv[1]) && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(path.resolve(APP_ROOT, 'src', 'main.js'));
if (isMain) {
  checkNode();
  useFfmpeg();
  const args = parseArgs(process.argv.slice(2));
  let give = () => process.exit(1); // 起動しきる前は、片づけるものがない
  const caught = guard({ log, give: () => give() });
  process.on('uncaughtException', caught);
  process.on('unhandledRejection', caught);
  // 起動役や黒い画面がなくなると、書きこみが失敗する。そのエラーでは騒がない
  for (const s of [process.stdout, process.stderr]) s.on('error', () => {});
  startHub({ tray: args.tray, demo: args.demo, prepare: args.prepare, port: args.port, dataDir: args.dataDir, onPhone: () => args.tray && console.log('@phone opened') })
    .then((hub) => {
      log.info(`操作パネル: ${hub.url}${args.demo ? '(お試しモード: 本物の配信には つながりません)' : ''}`);
      if (args.tray) console.log(`@ready ${hub.url}`);
      else log.info('この黒い画面は、配信が終わるまで閉じないでください');
      if (args.open) openBrowser(hub.url);
      let stopping = false;
      const stop = (code = 0) => {
        if (stopping) return;
        stopping = true;
        log.info('終了します');
        hub.close().finally(() => process.exit(code));
      };
      give = () => {
        setTimeout(() => process.exit(1), 10000).unref(); // 片づけでつまずいても、終わる
        stop(1);
      };
      process.on('SIGINT', () => stop());
      process.on('SIGTERM', () => stop());
      if (args.tray) listenTray(hub, () => stop());
    })
    .catch((err) => {
      if (args.tray && err.code === 'EADDRINUSE') console.log('@inuse');
      if (err.code === 'EADDRINUSE') console.error('ポートが使われています。このツールはもう起動しているようです。操作パネル(ブラウザ)の「まとめて起動」を押してください');
      else console.error('起動できませんでした:', err.message);
      process.exit(1);
    });
}
