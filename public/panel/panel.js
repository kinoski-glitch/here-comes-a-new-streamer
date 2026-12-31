// 操作パネルの入り口。最初に今の状態と設定を読み、あとはサーバーからの知らせで画面を更新する
import { store, on, emit, api, toast, $, el, connectEvents, bindSettings, bindSecrets, fillBoundInputs, showSecrets } from './core.js';
import { initHome } from './home.js';
import { initLive } from './live.js';
import { initLaunch } from './launch.js';
import { initSoftware } from './software.js';
import { initStudio } from './studio.js';
import { initOverlays } from './overlays.js';
import { initLayout } from './layout.js';
import { initTts } from './tts.js';
import { initReview } from './review.js';
import { initScenes } from './scenes.js';
import { initLoad } from './load.js';
import { initAnalysis } from './analysis.js';
import { initVideos } from './videos.js';
import { initLinks } from './links.js';
import { initReport } from './report.js';
import { initPaid } from './paid.js';
import { initAi } from './ai.js';
import { firstPage, initGuide } from './guide.js';
import { initNav, startNav } from './nav.js';
import { initPagers } from './pager.js';

async function start() {
  let first;
  try {
    first = await api('/api/state');
  } catch (err) {
    document.body.prepend(Object.assign(document.createElement('p'), { className: 'toast error', textContent: `このツールにつながりません: ${err.message}` }));
    return;
  }
  store.settings = first.settings;
  store.secrets = first.secrets;
  store.state = first.state;
  store.info = { games: first.games, ais: first.ais, lan: first.lan, port: first.port };
  $('#appVersion').append(`版 ${first.state.version}`);
  if (first.homepage) $('#appVersion').append(' ・ ', el('a', { href: `${first.homepage}/releases/latest`, target: '_blank', rel: 'noopener noreferrer', text: '新しい版を見にいく' }));

  initNav();
  initPagers();
  initGuide();
  initAi();
  initPaid();
  initHome();
  initLive();
  initLaunch(first.launch);
  initSoftware();
  initStudio();
  initOverlays();
  initLayout();
  initTts();
  initReview();
  initScenes();
  initLoad();
  initAnalysis();
  initVideos();
  initLinks(first.logs || []);
  initReport(first.homepage);

  on('settings', () => {
    fillBoundInputs();
    showSecrets();
  });
  on('secrets', showSecrets);

  bindSettings();
  bindSecrets();
  emit('info', store.info);
  emit('settings', store.settings);
  emit('state', store.state);
  emit('ev:chat-history', first.chatHistory || []);

  // サーバーからの知らせ
  on('ev:state', (s) => {
    store.state = s;
    emit('state', s);
  });
  on('ev:settings', (v) => {
    store.settings = v.settings;
    store.secrets = v.secrets;
    emit('settings', store.settings);
  });
  let wasDown = false;
  on('connection', (up) => {
    if (!up && !wasDown) {
      wasDown = true;
      toast('このツールとの通信が切れました。つなぎ直しています…', 'error', 4000);
    } else if (up && wasDown) {
      wasDown = false;
      toast('つながりました');
      api('/api/state').then((r) => {
        store.settings = r.settings;
        store.secrets = r.secrets;
        emit('ev:launch', r.launch);
        emit('settings', store.settings);
      }).catch(() => {});
    }
  });
  connectEvents(['state', 'chat', 'alert', 'tts', 'tts-skip', 'launch', 'analysis', 'matches', 'scenes', 'videos', 'log', 'settings', 'studio-state']);

  startNav(firstPage());
  emit('started');
}

start();
