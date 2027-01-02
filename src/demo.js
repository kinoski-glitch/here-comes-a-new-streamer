// お試しモード(npm run demo)。アカウントや Streamlabs がなくても、
// オーバーレイやパネルの見た目を確かめられるよう、にせのチャットとアラートを流す。
import { randomId } from './util/text.js';
import { cleanChat } from './platforms/twitch.js';
import { dayOf } from './game/matches.js';

const NAMES = ['たろう', 'Hanako_77', 'スト6はじめました', 'yoru_game', '対空マスター', 'momo', 'sora88', 'レバーレス見習い'];
const LINES = [
  'こんばんは！',
  'ナイス対空！',
  'いまのドライブインパクト読んでたね',
  'MR いくつ目標ですか？',
  'www',
  'その確定反撃うますぎる',
  'がんばれー',
  'インパクト返せたね！',
  '8888',
  'https://example.com 見てください',
  'gg',
  '今日は何時までですか？',
];
const ALERTS = ['follow', 'sub', 'cheer', 'superchat', 'raid', 'member'];

// お試しモードのホームの数
export const demoHome = () => ({ streams: 12, minutes: 1490, recordings: 15, matches: 184, matchDays: 11, reviews: 9, videos: 3, posted: 2, newest: { file: 'demo-1', at: new Date(Date.now() - 3600000).toISOString(), posted: false }, last: { startedAt: new Date(Date.now() - 23 * 3600000).toISOString(), minutes: 128, game: 'スト6', wins: 9, losses: 6, casualWins: 2, casualLosses: 1 } });

export function startDemo({ bus, alerts, config, matches, scenes, load, lag, twitch }) {
  let i = 0;
  bus.setState({
    software: { connected: false, error: 'お試しモードです' },
    platforms: {
      twitch: { status: 'ok', detail: 'お試しモード' },
      youtube: { status: 'ok', detail: 'お試しモード' },
      x: { status: 'off', detail: 'お試しモード' },
      ai: { status: 'off', detail: 'お試しモード' },
    },
    game: { detected: { name: 'スト6', category: 'Street Fighter 6' }, current: { name: 'スト6', category: 'Street Fighter 6' } },
    liveSince: new Date(Date.now() - 37 * 60 * 1000).toISOString(),
    streaming: true,
    viewers: { twitch: 12, youtube: 5 },
    youtubeLive: { on: true, note: '', hidden: false },
    chatSend: 'ok',
    mrReader: { status: 'ok', detail: '読み取り中', last: { mr: 1612, outcome: 'win', from: 'result', time: new Date(Date.now() - 95000).toISOString() } },
  });
  if (config.settings.mr.current === null) config.update({ mr: { current: 1612, start: 1580, wins: 7, losses: 4, casualWins: 2, casualLosses: 1, hubWins: 1, hubLosses: 0, lastKind: 'casual', character: 'リュウ' } });
  demoMatches(matches);
  demoScenes(scenes);
  demoLoad(load);
  for (const min of [22, 6]) {
    const time = Date.now() - min * 60000;
    const day = dayOf(time);
    lag.save(day, [...lag.load(day), time]);
  }
  const chat = () => {
    const platform = i % 3 === 0 ? 'youtube' : 'twitch';
    const name = NAMES[i % NAMES.length];
    const text = LINES[i % LINES.length];
    const parts = [{ type: 'text', text }];
    bus.publish('chat', {
      id: `demo-${randomId(6)}`,
      platform,
      user: { name, login: name.toLowerCase(), color: platform === 'twitch' ? ['#ff7f50', '#9acd32', '#1e90ff', '#daa520'][i % 4] : null, badges: i % 5 === 0 ? ['moderator'] : [], isOwner: false, isMod: i % 5 === 0, isMember: i % 4 === 0 },
      parts,
      text,
      time: Date.now(),
    });
    i++;
  };
  for (let k = 0; k < 6; k++) chat();
  // 打ったチャットは Twitch に送らず、一覧にだけ出す
  twitch.sendChat = async (input) => {
    const text = cleanChat(input);
    bus.publish('chat', { id: `demo-${randomId(6)}`, platform: 'twitch', user: { name: '自分(お試し)', login: 'me', color: null, badges: [], isOwner: true, isMod: false, isMember: false }, parts: [{ type: 'text', text }], text, time: Date.now() });
    return { ok: true };
  };
  const t1 = setInterval(chat, 3500);
  let a = 0;
  const t2 = setInterval(() => {
    const type = ALERTS[a++ % ALERTS.length];
    try {
      alerts.test(type);
    } catch {
      // オフのアラートは飛ばす
    }
  }, 15000);
  t1.unref();
  t2.unref();
}

// お試しモードの試合の記録(ファイルには残さない)
function demoMatches(matches) {
  const list = [
    ['win', 'リュウ', 'ケン', 1580, 1589], ['lose', 'リュウ', 'ケン', 1589, 1581], ['win', 'リュウ', 'ケン', 1581, 1590],
    ['win', 'リュウ', '春麗', 1590, 1600], ['win', 'リュウ', '春麗', 1600, 1609], ['lose', 'リュウ', 'ザンギエフ', 1609, 1601],
    ['lose', 'リュウ', 'ザンギエフ', 1601, 1592], ['win', 'リュウ', null, 1592, 1603], ['win', 'リュウ', 'ヤスミン', 1603, 1612],
    ['lose', 'リリー', 'JP', null, 1534], ['win', 'リリー', 'JP', 1534, 1543], ['win', 'リリー', 'JP', 1543, 1551],
  ];
  list.forEach(([outcome, me, opp, mrBefore, mr], i) => matches.add({ outcome, me, opp, mrBefore, mr, from: 'result', time: new Date(Date.now() - (list.length - i) * 4 * 60000) }));
}

// お試しモードの PC の重さ。ゲームだけ → 録画 → 配信も、の順に重くなる
function demoLoad(load) {
  const start = Date.now() - 50 * 60000;
  for (let i = 0; i < 1500; i++) {
    const flags = i < 300 ? 'g' : i < 600 ? 'gr' : 'gsr';
    const wave = Math.sin(i / 37) * 6 + Math.sin(i / 5.3) * 4 + (i % 97 === 0 ? 14 : 0);
    const base = { g: [62, 0, 28], gr: [68, 14, 33], gsr: [84, 47, 46] }[flags];
    const at = (n) => Math.max(0, Math.min(100, Math.round(base[n] + (base[n] ? wave : 0))));
    load.waiting.push({ time: start + i * 2000, gpu: at(0), enc: at(1), vram: 5200 + (i > 600 ? 900 : 0), vramTotal: 8188, clock: 2700, temp: 61, cpu: at(2), core: Math.min(100, at(2) + 35), flags, power: at(0) + 50, slow: i > 1300 ? 'p' : '-', ...demoPing(i) });
  }
}

// お試しモードの回線。途中で1度、家の外がゆれる
const demoPing = (i) => {
  const shaky = i > 1260 && i < 1300;
  return { ping: shaky ? 90 + ((i * 37) % 160) : 9 + (i % 4), lost: shaky && i % 9 === 0 ? 1 : 0, home: 1 + (i % 2), homeLost: 0 };
};
export function demoNet() {
  let i = 0;
  return { take: () => demoPing(i++), stop() {} };
}
export async function demoSpeed() {
  await new Promise((r) => setTimeout(r, 1500));
  return { down: 412.6, up: 187.3, ping: 9, busyPing: 31 };
}

// お試しモードのドライバーのエラー。その日の重さの記録の、終わりのほうに1回
export const demoDriverErrors = (load) => async (day) => {
  const last = load.load(day).at(-1);
  return last ? [last.time - 4 * 60000] : [];
};

// お試しモードの負けた場面(動画はない。AI にも送らない)
function demoScenes(scenes) {
  const today = scenes.matches.today();
  const at = (min) => new Date(Date.now() - min * 60000).toISOString();
  const base = { match: 1, time: at(20), me: 'リュウ', opp: 'ザンギエフ', side: 'left', hitAt: 3.5, cut: false };
  const text = '1. 0秒から画面の端で守り、2.1秒に投げられた。\n2. 当たる直前は、後ろ+弱P+弱K(投げ抜け)を入れていた。\n3. コマンド投げは投げ抜けできないため。根拠は2.1秒の投げの動き。\n4. 見えていたこと: 近い距離で、相手が先に動ける。\n・投げ抜け(実際の行動): 通常の投げ / コマンド投げ\n・ジャンプ: 投げ / 打撃\n・打撃で止める: 歩いて近づく動き / 出の早い打撃\n(これはお試しの文です)';
  scenes.save({
    id: 'demo', name: 'お試しの録画.mkv', startedAt: at(40), day: today, place: 'hub', matches: { total: 6, lost: 2 },
    scenes: [
      { ...base, id: 's1', round: 1, from: 100, to: 110.2, before: 97, after: 43, lost: 54, biggest: true, ko: false, ask: { state: 'done', at: at(5), model: 'gemini-4-neon', text, complete: true, yen: 17.6 } },
      { ...base, id: 's2', round: 1, from: 120, to: 126.4, before: 43, after: 0, lost: 43, biggest: false, ko: true },
      { ...base, id: 's3', match: 2, time: at(16), round: 3, from: 300, to: 312, before: 76, after: 0, lost: 76, biggest: true, ko: true, cut: true },
    ],
    rounds: [{ id: 'r1', match: 1, round: 1, from: 82, to: 127.5 }, { id: 'r3', match: 2, round: 3, from: 250, to: 315 }],
  });
}

// お試しモードの「まとめて起動」。本物のソフトは起動せず、それらしく進むところだけを見せる
export function demoLaunchOptions() {
  const readyAt = new Map();
  const after = (key, ms) => {
    if (!readyAt.has(key)) readyAt.set(key, Date.now() + ms);
    return Date.now() >= readyAt.get(key);
  };
  return {
    engineVersion: async () => {
      if (!after('voicevox', 1500)) throw new Error('まだです');
      return '0.0.0';
    },
    onEngineReady: () => {},
    softwareReady: () => after('streamlabs', 2500),
    deps: {
      platform: 'win32',
      exists: () => true,
      findVoicevoxEngine: () => 'C:\\demo\\run.exe',
      isRunning: async () => false,
      hasWindow: async (exe) => after(exe, 1500),
      startProgram: async () => ({ once() {}, kill() {} }),
    },
  };
}

// お試しモードの「動画の投稿・片づけ」。本物の録画には触らず、YouTube にもつながない
export function demoVideos(bus) {
  const GB = 1024 ** 3;
  const day = (n) => new Date(Date.now() - n * 86400000).toISOString();
  let recordings = [
    { file: 'demo-1', name: '2026-12-29 02-56-07.mkv', size: 40.9 * GB, startedAt: day(0.5), matches: 74, old: false, scenes: null, analyzed: false, upload: null, using: null, keep: false },
    { file: 'demo-2', name: '2026-12-27 22-58-58.mkv', size: 34.3 * GB, startedAt: day(1.5), matches: 62, old: false, scenes: 103, analyzed: false, upload: { state: 'done', url: 'https://youtu.be/xxxxxxxxxxx', privacy: 'unlisted', doneAt: day(1), check: { state: 'ok' } }, using: null, keep: false },
    { file: 'demo-3', name: '2026-12-27 10-21-21.mkv', size: 4.4 * GB, startedAt: day(2), matches: 9, old: false, scenes: 25, analyzed: true, upload: null, using: null, keep: true },
    { file: 'demo-4', name: '2026-12-26 21-00-00.mkv', size: 51.2 * GB, startedAt: day(3), matches: null, old: false, scenes: null, analyzed: false, upload: null, using: null, keep: false },
  ];
  let scenes = [
    { id: 'demo-s1', name: '2026-12-27 22-58-58.mkv', startedAt: day(1.5), count: 103, asked: 0, videos: 167, size: 4.9 * GB },
    { id: 'demo-s2', name: '2026-12-27 10-21-21.mkv', startedAt: day(2), count: 25, asked: 2, videos: 41, size: 0.8 * GB },
  ];
  let edits = [{ file: 'demo-e1', name: '2026-12-27 10-21-21 待ち時間なし.mp4', size: 3.0 * GB, startedAt: day(2), length: 976, was: 1159, matches: 9, names: { matches: 9, unknownSide: 0, results: 8, guessed: 1, vs: 5 }, check: false, upload: null, using: null }];
  let edit = { job: null, last: null };
  let cutting = null;
  const tellEdit = (more) => bus.publish('videos', { edit, ...more });
  const stopEdit = () => (clearInterval(cutting), (edit = { job: null, last: null }), tellEdit({ changed: true }), { ok: true });
  let job = null;
  let timer = null;
  const tell = () => bus.publish('videos', { job });
  const send = () => {
    timer = setInterval(() => {
      job.ratio = Math.min(1, job.ratio + 0.02);
      Object.assign(job, { sent: job.total * job.ratio, leftSec: Math.round(job.total * (1 - job.ratio) / job.speed) });
      if (job.ratio === 1) {
        clearInterval(timer);
        Object.assign([...edits, ...recordings].find((r) => r.file === job.file) || {}, { upload: { state: 'done', url: 'https://youtu.be/xxxxxxxxxxx', privacy: job.privacy, doneAt: new Date().toISOString(), check: { state: 'processing' } } });
        job = null;
      }
      tell();
    }, 500);
    timer.unref();
  };
  const uploader = {
    stop: () => (clearInterval(timer), (job.state = 'stopped'), tell(), { ok: true }),
    resume: () => (send(), (job.state = 'sending'), tell(), { ok: true }),
    cancel: () => (clearInterval(timer), (job = null), tell(), { ok: true }),
  };
  const max = 48.6 * GB;
  const sizeOf = ({ kind, id }) => (kind === 'scenes' ? scenes.find((s) => s.id === id) : [...edits, ...recordings].find((r) => r.file === id));
  return {
    uploader,
    editor: { cancel: stopEdit },
    openFolder: () => ({ ok: true }),
    watch: () => {
      throw new Error('お試しモードでは、動画はありません');
    },
    watching: () => null,
    checkImage: () => {
      throw new Error('お試しでは、隠した所の絵はありません');
    },
    preview: (file, noVoice) => {
      const { matches } = recordings.find((r) => r.file === file);
      const was = matches * 150;
      const known = file === 'demo-1'; // 声の記録がある録画の見本
      return { was, length: known ? was * 0.8 : noVoice ? was * 0.75 : was, matches, cuts: matches, voiceSec: known ? 312 : 0, unknownSec: known ? 0 : was, noisy: false };
    },
    edit: (file) => {
      const r = recordings.find((x) => x.file === file);
      edit = { job: { name: r.name, message: `残す所を動画にしています(1/${r.matches})`, waiting: '', ratio: 0, startedAt: Date.now() }, last: null };
      cutting = setInterval(() => {
        edit.job.ratio += 0.05;
        if (edit.job.ratio < 1) return tellEdit();
        edits = [{ file: `demo-e${edits.length + 1}`, name: r.name.replace('.mkv', ' 待ち時間なし.mp4'), size: r.size * 0.7, startedAt: r.startedAt, length: r.matches * 120, was: r.matches * 150, matches: r.matches, names: { matches: r.matches, unknownSide: 0, results: r.matches, guessed: 0, vs: 3, parts: ['name', 'comment', 'club'], style: 'mosaic' }, check: false, upload: null, using: null }, ...edits];
        stopEdit();
      }, 500);
      cutting.unref();
      tellEdit();
      return { ok: true };
    },
    view: () => ({ edit, edits, login: { ok: true, channel: 'お試しチャンネル' }, job, recordings, scenes, uploads: recordings.filter((r) => r.upload).map((r) => ({ ...r.upload, name: r.name, title: 'お試しの動画', kept: true })) }),
    draft: (file, { results }) => {
      const read = [...edits, ...recordings].find((r) => r.file === file)?.matches !== null;
      const lines = ['0:00 はじめ', ...['ケン', 'ザンギエフ', '春麗', 'JP'].map((c, i) => `${2 + i * 3}:1${i} ${i + 1}. リリー 対 ${c}${results ? (i % 2 ? ' × 負け' : ' ○ 勝ち') : ''}`)];
      return { title: '【スト6】ランクマッチ 2026/12/29', description: `${read ? `${lines.join('\n')}\n\n` : ''}#スト6 #SF6`, chapters: read ? 5 : 0, read };
    },
    upload: ({ file, title, privacy }) => {
      const r = [...edits, ...recordings].find((x) => x.file === file);
      job = { id: 'demo', file, name: r.name, title, privacy, state: 'sending', error: null, sent: 0, total: r.size, message: 'YouTube に送っています', waiting: '', ratio: 0, speed: 6e6, leftSec: 7000 };
      send();
      tell();
      return { id: 'demo' };
    },
    keep: (file, on) => {
      recordings.find((r) => r.file === file).keep = on;
      return { ok: true };
    },
    posted: (file, on) => {
      [...edits, ...recordings].find((r) => r.file === file).posted = on;
      bus.publish('videos', { changed: true });
      return { ok: true };
    },
    inspect: (items) => {
      const list = items.map((x) => ({ ...x, name: sizeOf(x).name, size: sizeOf(x).size, using: null, fits: sizeOf(x).size <= max, youtube: x.kind === 'scenes' ? undefined : { state: sizeOf(x).upload?.check.state || 'none' } }));
      const adding = list.filter((x) => x.fits).reduce((sum, x) => sum + x.size, 0);
      return { items: list, bins: [{ root: 'D:\\', max, used: 0, adding, pushes: adding > max }] };
    },
    remove: (items, forever) => {
      const done = items.filter((x) => sizeOf(x).size <= max || forever.includes(x.id)).map((x) => ({ id: x.id, name: sizeOf(x).name, size: sizeOf(x).size, bin: sizeOf(x).size <= max }));
      recordings = recordings.filter((r) => !done.some((d) => d.id === r.file));
      edits = edits.filter((e) => !done.some((d) => d.id === e.file));
      scenes = scenes.filter((s) => !done.some((d) => d.id === s.id));
      return { done, failed: [] };
    },
  };
}
