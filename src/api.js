// 操作パネルから呼ばれる窓口(API)の一覧
import fs from 'node:fs';
import path from 'node:path';
import { sendFile } from './util/sendfile.js';
import { APP } from './names.js';
import { HOMEPAGE } from './config.js';
import { HttpApiError } from './server.js';
import { builtinGames } from './game/games.js';
import { recentLogs } from './util/log.js';
import { isDiscordWebhook } from './platforms/discord.js';
import { X } from './platforms/x.js';
import { randomId } from './util/text.js';
import { KINDS, STEPS } from './analysis/patterns.js';
import { CHARACTERS } from './game/mr/vs.js';
import { QUALITY } from './studio/studio.js';
import { layoutWant, studioView } from './layouts/layouts.js';
import { VOICES } from './tts/voices.js';
import { AIS, aiId, noKey } from './analysis/ai.js';
import { PRICES } from './analysis/price.js';
import { parseRtmp } from './studio/rtmp.js';

const bad = (msg) => new HttpApiError(400, msg);

function str(v, max = 500) {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw bad('文字で送ってください');
  return v.slice(0, max);
}

function pngFromBase64(b64) {
  if (!b64) return null;
  const s = String(b64).replace(/^data:image\/png;base64,/, '');
  const buf = Buffer.from(s, 'base64');
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) throw bad('PNG の画像ではありません');
  return buf;
}

function htmlPage(title, message) {
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  return `<!doctype html><html lang="ja"><meta charset="utf-8"><title>${esc(title)}</title><link rel="stylesheet" href="/panel/panel.css"><body class="callback"><main><h1>${esc(title)}</h1><p>${esc(message)}</p><p>このタブは閉じてかまいません。</p></main></body></html>`;
}

const aiKey = (v) => {
  if (/[^\x21-\x7e]/.test(v)) throw bad('API キーに、空白や全角の文字がまじっています。貼りつけ直してください');
  return v;
};
const streamKey = (v) => {
  if (/[\s"'<>]/.test(v)) throw bad('鍵(ストリームキー)に、空白や記号がまじっています。貼りつけ直してください');
  return v;
};

const SECRET_INPUTS = {
  obsPassword: (v) => v,
  twitchStreamKey: streamKey,
  youtubeStreamKey: streamKey,
  secondStreamKey: streamKey,
  youtubeClientSecret: (v) => v,
  geminiApiKey: aiKey,
  claudeApiKey: aiKey,
  openaiApiKey: aiKey,
  discordWebhookUrl: (v) => {
    if (v && !isDiscordWebhook(v)) throw bad('Discord の Webhook URL(https://discord.com/api/webhooks/...)を入れてください');
    return v;
  },
};

export function registerApi({ srv, config, bus, control, scene, trial, sceneExport, studio, twitch, youtube, youtubeLive, x, discord, tts, alerts, analyzer, sessions, matches, scenes, videos, load, lag, speed, driverErrors, launcher, layouts, games, guide, reporter, home, port }) {
  const { route, prefixRoute } = srv;
  const s = () => config.settings;

  const gameLists = () => ({ mine: games.mine, known: builtinGames(), genres: layouts.list().genres.map(({ id, name }) => ({ id, name })) });

  // 困ったときの情報。見せるだけで、どこにも送らない
  route('GET', '/api/report', async () => ({ text: await reporter.text() }));

  // ---- 状態と設定 ----
  route('GET', '/api/state', () => ({
    state: bus.state,
    ...config.publicView(),
    logs: recentLogs().slice(-80),
    games: gameLists(),
    ais: Object.fromEntries(Object.entries(AIS).map(([id, { name, maker, secret, sees, setting, priceUrl }]) => [id, { name, maker, secret, sees, setting, priceUrl, models: Object.keys(PRICES).filter((m) => m.startsWith(id === 'openai' ? 'gpt-' : `${id}-`)) }])),
    launch: launcher.status,
    port,
    homepage: HOMEPAGE,
    lan: s().server.lan ? { addresses: srv.lanAddresses(), token: config.getSecret('panelToken') } : null,
    chatHistory: bus.chatHistory.slice(-40),
  }));

  route('GET', '/api/home', () => home());

  // はじめの案内: この PC に入っているものと、録画のありそうなフォルダ
  route('GET', '/api/guide', () => guide.view(), { local: true });
  route('POST', '/api/guide/ffmpeg', () => guide.ffmpeg.start(), { local: true });

  route('POST', '/api/settings', ({ body }) => {
    const patch = body.patch;
    if (!patch || typeof patch !== 'object') throw bad('設定が空です');
    const software = patch.broadcast?.software;
    if (software !== undefined && software !== s().broadcast.software) {
      if (!['studio', 'streamlabs', 'obs'].includes(software)) throw bad('知らない配信ソフトです');
      if (bus.state.streaming || bus.state.recording) throw bad('配信中・録画中は、配信ソフトを変えられません。終わってから選んでください');
    }
    const obsPort = patch.obs?.port;
    if (patch.analysis?.ai !== undefined && !Object.hasOwn(AIS, patch.analysis.ai)) throw bad('知らない AI です');
    const use = patch.guide?.use;
    if (use !== undefined && use !== s().guide.use) {
      if (!['stream', 'record', 'watch'].includes(use)) throw bad('知らない使い方です');
      if (bus.state.streaming) throw bad('配信中は、使い方を変えられません。終わってから選んでください');
    }
    if (patch.studio?.recordView !== undefined && !['game', 'parts'].includes(patch.studio.recordView)) throw bad('知らない録り方です');
    const dir = patch.analysis?.recordDir;
    if (dir && !(typeof dir === 'string' && path.isAbsolute(dir) && fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory())) throw bad('そのフォルダが見つかりません。C:\\ のように、ドライブの名前から入れてください');
    if (patch.tts?.engine !== undefined && !Object.hasOwn(VOICES, patch.tts.engine)) throw bad('知らない声です');
    if (patch.studio?.quality !== undefined && !(patch.studio.quality in QUALITY)) throw bad('知らない画質です');
    if (patch.studio?.secondUrl) parseRtmp(patch.studio.secondUrl);
    if (patch.studio && 'quality' in patch.studio && (bus.state.streaming || bus.state.recording)) throw bad('配信中・録画中は、画質を変えられません');
    if (obsPort !== undefined && !(Number.isInteger(obsPort) && obsPort >= 1 && obsPort <= 65535)) throw bad('OBS の番号(ポート)は 1〜65535 の数で入れてください');
    config.update(patch);
    return config.publicView();
  });

  route('POST', '/api/secret', ({ body }) => {
    const key = str(body.key, 50);
    if (!(key in SECRET_INPUTS)) throw bad('その鍵はここでは入れられません');
    const value = SECRET_INPUTS[key](str(body.value, 2000).trim());
    config.setSecret(key, value);
    return { ok: true, secrets: config.publicView().secrets };
  });

  // オーバーレイ用(合言葉なし。中身は秘密ではない)
  route('GET', '/api/overlay-config', () => config.overlayView(), { auth: false });
  // いまのゲームのレイアウト。title・genre をつけると、その見本
  route('GET', '/api/overlay-layout', ({ query }) => {
    const want = { title: str(query.title, 40), genre: str(query.genre, 40), type: str(query.type, 40) };
    const sample = Object.values(want).some(Boolean);
    const view = layouts.resolve(sample ? { ...want, category: bus.state.game?.current?.category } : layoutWant(bus.state));
    return !sample && s().broadcast.software === 'studio' ? studioView(view, s()) : view;
  }, { auth: false });

  // ---- レイアウトを直す----
  const layoutKey = (v) => ({ kind: str(v.kind, 10), id: str(v.id, 40), category: str(v.category, 140).trim(), up: str(v.up, 40) });
  route('GET', '/api/layouts', () => {
    const now = bus.state.game?.current;
    return { ...layouts.list([...games.all(), ...(now?.category ? [now] : [])]), current: now?.category || null };
  });
  route('GET', '/api/layouts/one', ({ query }) => layouts.one(layoutKey(query)));
  // 配信したまま、並びを選ぶ。何も選ばなければ、遊んでいるゲームに合わせる
  route('POST', '/api/layouts/pick', ({ body }) => {
    const [kind, id] = [str(body.kind, 10), str(body.id, 40)];
    if (kind && !(['title', 'genre'].includes(kind) && layouts.ids(kind).includes(id))) throw bad('その並びは見つかりません');
    bus.state.layoutPick = null; // setState は、前の値に足すため
    bus.setState({ layoutPick: kind ? { kind, id, category: bus.state.game?.current?.category || '' } : null });
    bus.publish('layout', {});
    studio?.show();
  });
  route('POST', '/api/layouts/save', ({ body }) => {
    const saved = layouts.save({ ...layoutKey(body), horizontal: body.horizontal, vertical: body.vertical });
    bus.publish('layout', {});
    return saved;
  });
  route('POST', '/api/layouts/reset', ({ body }) => {
    layouts.reset(layoutKey(body));
    bus.publish('layout', {});
  });

  // ---- ゲームをファイルで足す----
  const gamesChanged = () => {
    bus.publish('layout', {});
    control.resolveGame().catch(() => {});
    return gameLists();
  };
  route('POST', '/api/games/add', ({ body }) => {
    let added;
    try {
      added = games.add(str(body.text, 5000), layouts.ids('genre'));
    } catch (err) {
      throw bad(err.message);
    }
    return { added, ...gamesChanged() };
  });
  route('POST', '/api/games/remove', ({ body }) => {
    try {
      games.remove(str(body.id, 60));
    } catch (err) {
      throw bad(err.message);
    }
    return gamesChanged();
  });

  // ---- まとめて起動 ----
  // 終わるまで時間がかかるので待たずに返し、進みぐあいは「launch」の知らせで伝える
  route('POST', '/api/launch/start', ({ body }) => {
    if (launcher.status.running) throw bad('いま起動しているところです');
    launcher.run({ only: body?.only === 'voicevox' ? 'voicevox' : null }).catch((err) => bus.publish('launch', { ...launcher.status, error: err.message }));
    return { ok: true };
  });

  // ---- 配信 ----
  route('GET', '/api/stream/titles', ({ query }) => control.previewTitles(str(query.title, 120).trim()));
  // いまの題名を、送り先のサイトに入れる
  route('POST', '/api/stream/title', async ({ body }) => {
    const title = str(body.title, 120).trim();
    if (!title) throw bad('配信タイトルを入れてください');
    return { titles: await control.sendTitle(title) };
  });
  route('POST', '/api/scene/set', ({ body }) => control.setScene(str(body.name, 100)));
  const needScene = () => {
    if (!scene().build) throw bad('かんたん配信では、シーンを作らなくて大丈夫です');
    return scene();
  };
  route('POST', '/api/scene/build', () => needScene().build());
  route('POST', '/api/scene/fit', () => needScene().fit());
  route('POST', '/api/scene/trial', () => needScene() && trial.build());
  route('POST', '/api/scene/export', ({ body }) => sceneExport.run({ software: str(body.software, 20), kind: str(body.kind, 10), id: str(body.id, 40), afk: body.afk === true }));

  // ---- 配信・録画を始める・止める(どの配信ソフトでも。)----
  for (const kind of ['stream', 'record']) {
    route('POST', `/api/broadcast/${kind}`, ({ body }) => {
      if (typeof body.on !== 'boolean') throw bad('始めるか止めるかを選んでください');
      return control.output(kind, body.on, { title: str(body.title, 120).trim() });
    });
  }

  // ---- かんたん配信----
  const needStudio = () => {
    if (s().broadcast.software !== 'studio') throw bad('「配信ソフト・送り先」で、かんたん配信を選んでください');
    return studio;
  };
  route('GET', '/api/studio/state', () => studio.state());
  route('GET', '/api/studio/windows', () => studio.windows(), { local: true });
  route('GET', '/api/studio/screens', () => studio.screens(), { local: true });
  // 画面をまるごと映す。見えてはいけないものも映るので、この PC からだけ
  route('POST', '/api/studio/screen', async ({ body }) => {
    if (!Number.isInteger(body.id)) throw bad('画面を選んでください');
    await control.resolveGame();
    return needStudio().reopen({ screen: body.id });
  }, { local: true });
  route('POST', '/api/studio/open', async ({ body }) => {
    needStudio();
    if (!body.pid) await control.resolveGame();
    return studio.reopen({ pid: Number.isInteger(body.pid) ? body.pid : undefined });
  });
  route('POST', '/api/studio/stream', ({ body }) => (body.on ? needStudio().startStream() : needStudio().stopStream()));
  route('POST', '/api/studio/out', ({ body }) => needStudio().retryOut(str(body.id, 20)));
  route('POST', '/api/studio/record', ({ body }) => (body.on ? needStudio().startRecord() : needStudio().stopRecord()));
  // パネルの小窓。after(前にもらった番号)より新しい絵を少し待つ。なければ中身なし
  route('GET', '/api/studio/preview', async ({ query, res }) => {
    const p = await needStudio().nextPreview(Number(query.after) || 0);
    res.writeHead(p ? 200 : 204, p ? { 'Content-Type': 'image/jpeg', 'X-Preview': String(p.n) } : {});
    res.end(p?.data);
  });
  // ここから下は、配信の画面だけが使う
  route('POST', '/api/studio/hello', ({ body }) => needStudio().hello(body), { local: true });
  route('POST', '/api/studio/head', ({ body }) => needStudio().setHead(body), { local: true });
  route('POST', '/api/studio/push', ({ body }) => needStudio().push(body), { local: true, raw: true });
  route('POST', '/api/studio/preview', ({ body }) => needStudio().setPreview(body), { local: true, raw: true });
  route('GET', '/api/studio/game-audio', ({ res }) => {
    res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
    res.flushHeaders();
    needStudio().listen(res);
  }, { local: true });
  route('POST', '/api/spoiler/toggle', () => trial.toggleSpoiler());
  route('POST', '/api/mic/toggle', () => control.toggleMic());
  route('POST', '/api/mic/set', ({ body }) => control.setMic(Boolean(body.muted)));
  route('POST', '/api/afk/toggle', ({ body }) => control.toggleAfk(body.minutes));
  route('POST', '/api/calls/set', ({ body }) => control.setCall(str(body.id, 40), Boolean(body.onStream)));
  route('POST', '/api/calls/save', ({ body }) => {
    const list = Array.isArray(body.calls) ? body.calls : [];
    const calls = list.slice(0, 8).map((c) => {
      const exe = str(c.exe, 100).trim();
      if (!/^[\w .()+-]+\.exe$/i.test(exe)) throw bad(`exe の名前が正しくありません: ${exe}`);
      return { id: str(c.id, 40) || randomId(4), name: str(c.name, 30).trim() || exe, exe, onStream: Boolean(c.onStream) };
    });
    config.update({ calls });
    return { calls, note: '保存しました。配信ソフトに「通話: 名前」という名前の「アプリケーション オーディオ キャプチャ」があると、パネルで切りかえられます' };
  });
  route('POST', '/api/game/detect', () => control.resolveGame());
  route('POST', '/api/mr', ({ body }) => {
    const action = str(body.action, 20);
    const had = { 'undo-win': s().mr.wins, 'undo-lose': s().mr.losses }[action];
    const mr = control.updateMr(action, body.value);
    if (action === 'win' || action === 'lose') matches.add({ outcome: action, me: mr.character || null, from: 'manual' });
    if (had) matches.undo(action.slice(5));
    return mr;
  });

  // ---- 試合の記録・ふりかえり ----
  route('GET', '/api/matches', ({ query }) => {
    const review = matches.review(query.day || undefined, { hashtags: s().analysis.hashtags });
    return { ...review, days: [...new Set([...review.days, ...scenes.days(), ...load.days(), ...lag.days()])], characters: CHARACTERS };
  });
  route('POST', '/api/matches/edit', ({ body }) => matches.edit(str(body.day, 10), str(body.id, 40), body.patch));
  route('POST', '/api/matches/delete', ({ body }) => matches.remove(str(body.day, 10), str(body.id, 40)));

  route('GET', '/api/load', async ({ query }) => {
    const day = query.day || matches.today();
    return { ...load.view(day), lags: lag.view(day), driverErrors: await driverErrors(day), speeds: speed.list() };
  });
  route('POST', '/api/lag', () => ({ ...lag.mark(), net: load.netNow() }));
  route('POST', '/api/speed', () => speed.start());
  route('POST', '/api/lag/delete', ({ body }) => lag.remove(str(body.day, 10), Number(body.time)));

  // ---- 負けた場面 ----
  route('GET', '/api/scenes', ({ query }) => scenes.view(query.day || matches.today()));
  route('POST', '/api/scenes/find', ({ body }) => scenes.start(str(body.file, 1000)));
  route('POST', '/api/scenes/cancel', () => scenes.cancel());
  route('POST', '/api/scenes/ask', ({ body }) => scenes.ask(str(body.run, 60), str(body.scene, 20), { model: body.model ? str(body.model, 80) : null }));
  route('POST', '/api/scenes/delete', ({ body }) => scenes.remove(str(body.run, 60)));
  // 動画と画像も合言葉が要る。パネルは中身を受け取ってから出す(URL に合言葉を入れないため)
  route('GET', '/api/scenes/media', async ({ res, query }) => {
    const type = query.type === 'image' ? 'image' : 'video';
    const data = await fs.promises.readFile(scenes.media(str(query.run, 60), str(query.scene, 20), type)).catch((err) => {
      throw err.code === 'ENOENT' ? new HttpApiError(404, 'この場面の動画が見つかりません') : err;
    });
    res.setHeader('Content-Type', type === 'image' ? 'image/jpeg' : 'video/mp4');
    res.end(data);
  });

  // ---- 読み上げ・アラート ----
  route('POST', '/api/tts/toggle', () => {
    config.update({ tts: { enabled: !s().tts.enabled } });
    if (!s().tts.enabled) tts.clear();
    tts.publishState();
    return { enabled: s().tts.enabled };
  });
  route('POST', '/api/tts/skip', () => {
    tts.skip();
    return { ok: true };
  });
  route('POST', '/api/tts/test', async ({ body }) => {
    const check = await tts.checkEngine();
    if (!check.ok) throw bad(check.error);
    const text = str(body.text, 200) || 'テストです。読み上げは、こんな感じになります。';
    tts.enqueue(text, 'alert');
    return { ok: true };
  });
  route('GET', '/api/tts/speakers', async () => {
    try {
      return { speakers: await tts.engine().speakers() };
    } catch (err) {
      throw bad(tts.problem(err));
    }
  });
  route('POST', '/api/alerts/test', ({ body }) => alerts.test(str(body.type, 20)));

  prefixRoute('GET', '/tts/audio/', ({ res, pathname }) => {
    const id = pathname.slice('/tts/audio/'.length).replace(/\.wav$/, '');
    const buf = tts.getAudio(id);
    if (!buf) {
      res.statusCode = 404;
      return res.end();
    }
    res.setHeader('Content-Type', 'audio/wav');
    res.end(buf);
  });

  // ---- Twitch ----
  route('POST', '/api/twitch/login', () => twitch.startDeviceLogin());
  route('POST', '/api/twitch/logout', () => twitch.logout());

  route('POST', '/api/twitch/chat', ({ body }) => twitch.sendChat(str(body.text, 2000))); // 長すぎる文は、切らずに断る

  // ---- YouTube ----
  route('POST', '/api/youtube/login', () => youtube.beginLogin());
  route('POST', '/api/youtube/live', () => youtubeLive.links()); // チャットを打つ所。限定公開の配信の番号が入るので、合言葉を確かめて渡す
  route('POST', '/api/youtube/logout', () => youtube.logout());
  prefixRoute('GET', '/auth/youtube/callback', async ({ res, query }) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    try {
      await youtube.finishLogin(query);
      res.end(htmlPage('YouTube にログインしました', 'パネルに戻ってください。'));
    } catch (err) {
      res.statusCode = 400;
      res.end(htmlPage('ログインできませんでした', err.message));
    }
  });

  // ---- YouTube への投稿と、動画の整理 ----
  route('GET', '/api/videos', () => videos.view());
  route('GET', '/api/videos/draft', ({ query }) => videos.draft(str(query.file, 1000), { results: query.results !== '0' }));
  route('POST', '/api/videos/upload', ({ body }) => videos.upload({ file: str(body.file, 1000), title: str(body.title, 500), description: str(body.description, 10000), privacy: str(body.privacy, 20), promotion: body.promotion === true, again: body.again === true }));
  route('GET', '/api/videos/cut', ({ query }) => videos.preview(str(query.file, 1000), query.noVoice === '1'));
  route('POST', '/api/videos/edit', ({ body }) => videos.edit(str(body.file, 1000), body.noVoice === true));
  route('POST', '/api/videos/edit/cancel', () => videos.editor.cancel());
  route('POST', '/api/videos/watch', ({ body }) => videos.watch({ kind: str(body.kind, 20), id: str(body.id, 1000), index: Number.isInteger(body.index) ? body.index : 0 }));
  // <video> は合言葉のヘッダーを付けられないので、合言葉の代わりに、1本だけに効く札で確かめる
  route('GET', '/api/videos/play', ({ req, res, query }) => {
    const file = videos.watching(str(query.t, 100));
    if (!file) throw new HttpApiError(403, 'もう一度「中身を見る」を押してください');
    return sendFile(req, res, file);
  }, { auth: false });
  route('POST', '/api/videos/open', ({ body }) => videos.openFolder(str(body.file, 1000)));
  route('GET', '/api/videos/edit/check', async ({ res, query }) => {
    const data = await fs.promises.readFile(videos.checkImage(str(query.file, 1000)));
    res.setHeader('Content-Type', 'image/jpeg');
    res.end(data);
  });
  route('POST', '/api/videos/stop', () => videos.uploader.stop());
  route('POST', '/api/videos/resume', () => videos.uploader.resume());
  route('POST', '/api/videos/cancel', () => videos.uploader.cancel());
  route('POST', '/api/videos/keep', ({ body }) => videos.keep(str(body.file, 1000), body.on === true));
  route('POST', '/api/videos/posted', ({ body }) => videos.posted(str(body.file, 1000), body.on === true));
  route('POST', '/api/videos/inspect', ({ body }) => videos.inspect(body.items));
  route('POST', '/api/videos/remove', ({ body }) => videos.remove(body.items, Array.isArray(body.forever) ? body.forever : []));

  // ---- X ----
  const needXApi = () => {
    if (!config.settings.x.api) throw bad('X への自動の投稿は使えません。「画像をコピーして X を開く」で投稿してください');
  };
  route('POST', '/api/x/login', () => {
    needXApi();
    return x.beginLogin();
  });
  route('POST', '/api/x/logout', () => {
    x.logout();
    return { ok: true };
  });
  route('POST', '/api/x/check', ({ body }) => {
    const mode = ['quote', 'reply', 'plain'].includes(body.mode) ? body.mode : 'plain';
    const target = body.targetUrl ? { url: str(body.targetUrl, 300), id: X.postIdFrom(body.targetUrl) } : null;
    // 引用でまだ URL が入っていなくても、入れたあとの重さと料金で数える(URL はどれも 23 と数える)
    const forCount = mode === 'quote' && !target?.id ? { url: 'https://x.com/i/status/1' } : target;
    return { ...x.check(x.composeText(str(body.text, 2000), { mode, target: forCount })), needsTarget: mode !== 'plain' && !target?.id };
  });
  route('POST', '/api/x/find-archive', async ({ body }) => {
    needXApi();
    const session = body.sessionId ? sessions.get(str(body.sessionId, 40)) : sessions.recent(1)[0];
    const found = await x.findLiveArchivePost({ since: session?.startedAt });
    if (!found) throw bad('最近の投稿に X ライブの投稿が見つかりませんでした。アーカイブの投稿の URL を貼り付けてください');
    return found;
  });
  route('POST', '/api/x/post', async ({ body }) => {
    needXApi();
    const mode = ['quote', 'reply', 'plain'].includes(body.mode) ? body.mode : 'plain';
    let target = null;
    if (mode !== 'plain') {
      const url = str(body.targetUrl, 300).trim();
      const id = X.postIdFrom(url);
      if (!id) throw bad('アーカイブの投稿の URL(https://x.com/ユーザー名/status/数字)を入れてください');
      target = { id, url: /^https:\/\/(x|twitter)\.com\//.test(url) ? url.split('?')[0] : `https://x.com/i/status/${id}` };
    }
    const result = await x.post({ text: str(body.text, 2000), imagePng: pngFromBase64(body.imageBase64), mode, target });
    if (body.analysisId) analyzer.recordPosted(str(body.analysisId, 60), { to: 'x', mode, id: result.id, url: result.url, archiveUrl: target?.url || null });
    return result;
  });
  prefixRoute('GET', '/auth/x/callback', async ({ res, query }) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    try {
      await x.finishLogin(query);
      res.end(htmlPage('X にログインしました', 'パネルに戻ってください。'));
    } catch (err) {
      res.statusCode = 400;
      res.end(htmlPage('ログインできませんでした', err.message));
    }
  });

  // ---- Discord ----
  route('POST', '/api/discord/test', () => discord.post({ content: `${APP}からのテストです。` }));
  route('POST', '/api/discord/post', async ({ body }) => {
    const r = await discord.post({ content: str(body.text, 2000), imagePng: pngFromBase64(body.imageBase64) });
    if (body.analysisId) analyzer.recordPosted(str(body.analysisId, 60), { to: 'discord' });
    return r;
  });

  // ---- 分析 ----
  route('GET', '/api/analysis/recordings', async () => ({ recordings: await analyzer.listRecordings(), stopped: analyzer.stopped, job: analyzer.job ? { id: analyzer.job.id, phase: analyzer.job.phase, ratio: analyzer.job.ratio, message: analyzer.job.message } : null }));
  route('POST', '/api/analysis/estimate', ({ body }) => analyzer.estimate(str(body.file, 1000)));
  route('POST', '/api/analysis/start', ({ body }) => analyzer.start({ file: str(body.file, 1000), sessionId: body.sessionId ? str(body.sessionId, 40) : null, maxYen: Number.isFinite(body.maxYen) ? body.maxYen : null, readOnly: body.readOnly === true }));
  route('POST', '/api/analysis/cancel', () => analyzer.cancel());
  route('GET', '/api/analysis/patterns', ({ query }) => analyzer.patterns({ id: query.id ? str(query.id, 60) : null, days: [7, 30].find((n) => String(n) === query.days) ?? null, by: query.by === 'round' ? 'round' : 'match', kind: Object.keys(KINDS).find((k) => k === query.kind) ?? 'ranked', step: STEPS.find((s) => s === query.step) }));
  route('GET', '/api/analysis/results', () => ({ results: analyzer.listResults() }));
  route('GET', '/api/analysis/result', ({ query }) => analyzer.getResult(query.id));
  route('POST', '/api/analysis/edit', ({ body }) => analyzer.saveEdits(str(body.id, 60), { xPost: body.xPost, discordPost: body.discordPost }));
  route('GET', '/api/ai/models', async () => {
    const id = aiId(s().analysis);
    const ai = AIS[id];
    const key = config.getSecret(ai.secret);
    if (!key) throw bad(noKey(ai));
    try {
      const models = await analyzer.makeAi(id, key).listModels();
      bus.setPlatform('ai', 'ok', `${ai.name}: ${models.length} 個のモデルが使えます`);
      return { models };
    } catch (err) {
      bus.setPlatform('ai', 'error', err.message);
      throw bad(`${ai.name} につながりません: ${err.message}`);
    }
  });

  // ---- 配信の記録 ----
  route('GET', '/api/sessions', () => ({ sessions: sessions.recent(20) }));
}
