// 配信の画面。ゲーム・カメラ・オーバーレイを重ね、自分のページを取りこんで圧縮し、このツールに渡す。
// 送る・録画するのはこのツールの側(src/studio/studio.js)。
import { Face } from './face.js';
import { learnBase, SoundPace, Ways } from './encoder.js';

const $ = (s) => document.querySelector(s);
const token = $('meta[name="hub-token"]').content;
const session = crypto.randomUUID();
const BEAT_MS = 2000;
const SEND_MS = 40; // これだけ集めて、まとめて渡す
const KEY_SEC = 2;
const REPEAT_US = 33333; // 止まった画面で、前のコマをくり返す間
const HOLD_US = 60000; // 届くのがおくれているだけかもしれないので、これだけ待ってからくり返す

let view = null;
let ready = false;
let error = null;
let step = 'start'; // 準備のどこにいるか。start / game(窓を取りこむ) / pick(選ぶのを待つ) / self(重ねた画面を取りこむ) / press(押すのを待つ) / ready
let stepWhy = null; // 前の段階でつまずいたわけ
let jam = null; // 圧縮が動いていないわけ。動き出したら消す
let offline = null; // このツールに断られた理由
let gameStream = null;
let noGame = false;
let devices = { mics: [], cameras: [] };
let blurDone;

async function post(path, body, type = 'application/json') {
  const res = await fetch(path, { method: 'POST', headers: { 'X-Hub-Token': token, 'Content-Type': type }, body: type === 'application/json' ? JSON.stringify(body) : body });
  const r = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(r.error || 'このツールに渡せませんでした');
  return r;
}

// ---- 音 ----
const ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
const mix = ctx.createDynamicsCompressor(); // 大きすぎる音で割れないように
mix.threshold.value = -6;
mix.ratio.value = 12;
mix.knee.value = 3;
mix.attack.value = 0.003;
mix.release.value = 0.15;
const out = new MediaStreamAudioDestinationNode(ctx, { channelCount: 2 });
mix.connect(out);
const gain = () => {
  const g = ctx.createGain();
  g.gain.value = 0;
  g.connect(mix);
  return g;
};
const micGain = gain();
const gameGain = gain();
const voice = ctx.createGain(); // 読み上げの声と効果音。配信と、手元のスピーカーの両方に出す
voice.connect(mix);
voice.connect(ctx.destination);
window.studioAudio = { ctx, out: voice, stage: 'front' };

const meter = (node) => {
  const a = ctx.createAnalyser();
  a.fftSize = 1024;
  node.connect(a);
  const buf = new Float32Array(a.fftSize);
  return () => {
    a.getFloatTimeDomainData(buf);
    return Math.min(1, buf.reduce((m, v) => Math.max(m, Math.abs(v)), 0));
  };
};
const micLevel = meter(micGain);
const gameLevel = meter(gameGain);

let mic = null;
let micFor = null;
let micAsk = false; // 「許可」を押してもらうのを待っている
async function setMic({ device, clean }) {
  const want = JSON.stringify([device, clean]);
  if (want === micFor) return;
  micFor = want;
  mic?.stream.getTracks().forEach((t) => t.stop());
  mic?.node.disconnect();
  mic = null;
  if (device === 'none') return;
  const id = (await navigator.mediaDevices.enumerateDevices()).find((d) => d.kind === 'audioinput' && d.label === device)?.deviceId;
  micAsk = true;
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { ...(id ? { deviceId: { exact: id } } : {}), echoCancellation: false, noiseSuppression: clean, autoGainControl: clean } }).finally(() => (micAsk = false));
  if (want !== micFor) return stream.getTracks().forEach((t) => t.stop());
  const node = ctx.createMediaStreamSource(stream);
  node.connect(micGain);
  mic = { stream, node };
  stream.getAudioTracks()[0].addEventListener('ended', () => {
    micFor = null; // 抜けたマイクは、次の合わせ直しでつなぎ直す
    mic = null;
  });
  await listDevices();
}

// カメラの名前は、一度「許可」をもらうまで見えない。名前がないと選べないので、先に許可だけをもらう
let cameraNote = null; // ask(「許可」を待っている) / denied(断られた) / none(カメラがない)
let cameraAsked = false;
async function askCamera() {
  if (cameraAsked || devices.cameras.length) return;
  cameraAsked = true;
  await listDevices();
  if (!devices.cameras.length) {
    cameraNote = 'ask';
    beat();
    try {
      (await navigator.mediaDevices.getUserMedia({ video: true })).getTracks().forEach((t) => t.stop());
      cameraNote = null;
    } catch (e) {
      cameraNote = { NotAllowedError: 'denied', NotFoundError: 'none' }[e.name] || null;
    }
    await listDevices();
    if (devices.cameras.length) cameraNote = null;
  }
  beat();
}

async function listDevices() {
  const all = await navigator.mediaDevices.enumerateDevices();
  const of = (kind) => [...new Set(all.filter((d) => d.kind === kind && d.label && !['default', 'communications'].includes(d.deviceId)).map((d) => d.label))];
  devices = { mics: of('audioinput'), cameras: of('videoinput') };
}

// ゲームの音は、このツールから生の音で届く
async function gameSound() {
  await ctx.audioWorklet.addModule('/studio/pcm.js');
  const node = new AudioWorkletNode(ctx, 'pcm', { numberOfInputs: 0, outputChannelCount: [2] });
  node.connect(gameGain);
  for (;;) {
    try {
      const res = await fetch('/api/studio/game-audio', { headers: { 'X-Hub-Token': token } });
      const reader = res.body.getReader();
      let rest = new Uint8Array(0);
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        const all = new Uint8Array(rest.length + value.length);
        all.set(rest);
        all.set(value, rest.length);
        const use = all.length - (all.length % 4);
        rest = all.slice(use);
        if (use) {
          const b = all.slice(0, use).buffer;
          node.port.postMessage(b, [b]);
        }
      }
    } catch {
      // このツールが開き直しているあいだ
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
}

// シルエットは、話しているあいだ動く
setInterval(() => view?.face === 'silhouette' && $('#silhouette').contentWindow.setVoice?.(micLevel()), 80);

let speaking = null;
async function speak(url) {
  if (!/^\/tts\/audio\/[\w-]+\.wav$/.test(url || '')) return;
  const data = await (await fetch(url)).arrayBuffer();
  const src = ctx.createBufferSource();
  src.buffer = await ctx.decodeAudioData(data);
  src.connect(voice);
  quiet();
  speaking = src;
  src.start();
}
function quiet() {
  try {
    speaking?.stop();
  } catch {
    // もう終わっている
  }
  speaking = null;
}

// ---- 並べる ----
const face = new Face($('#face'));
const place = (node, r) => {
  node.hidden = !r;
  if (r) Object.assign(node.style, { left: `${r[0]}px`, top: `${r[1]}px`, width: `${r[2]}px`, height: `${r[3]}px` });
};
// 取りこむとき、ページは窓の形にかかわらず 1920×1080 に引きのばされる。だから窓いっぱいに広げておくと、もとの形にもどる
function fit() {
  $('#canvas').style.transform = `scale(${innerWidth / 1920}, ${innerHeight / 1080})`;
}
addEventListener('resize', fit);
fit();

function apply(v) {
  view = v;
  if (v.recordOnly) document.title = '録画の画面(閉じると、録画が止まります。最小化は大丈夫です)';
  const { game, avatar, cut } = v.layout;
  place($('#gameBox'), gameStream && game);
  $('#gameBox').classList.toggle('cut', cut);
  $('#gameBox').classList.toggle('blur', v.blur);
  if (blurDone !== v.blur) {
    // 2回描きかわってから「ぼかした」と伝える
    requestAnimationFrame(() => requestAnimationFrame(() => {
      blurDone = v.blur;
      beat(true);
    }));
  }
  if (v.face === 'camera') askCamera().catch(() => {});
  else [cameraAsked, cameraNote] = [false, null];
  face.set(v.camera).catch((e) => fail(`カメラを使えません(${e.message})`));
  place($('#face'), face.on && avatar);
  place($('#silhouette'), v.face === 'silhouette' && avatar);
  micGain.gain.setTargetAtTime(v.muted.mic ? 0 : v.mic.volume, ctx.currentTime, 0.02);
  gameGain.gain.setTargetAtTime(v.muted.game || v.blur ? 0 : v.gameVolume, ctx.currentTime, 0.02);
  setMic(v.mic).catch((e) => fail(e.name === 'NotAllowedError' ? 'マイクが許可されていません。配信の画面の左上の「許可」を押してください' : `マイクを使えません(${e.name})`));
  $('#canvas').classList.toggle('away', v.scene === 'afk');
  studioAudio.stage = v.scene === 'afk' ? 'afk' : 'front'; // アラートの音は、見えているほうだけが鳴らす
  if (ready) preview(v.preview);
  if (ready) encode(v).catch((e) => fail(`映像を圧縮できません(${e.message})`));
}

function fail(message) {
  error = message;
  beat();
}

// ---- パネルの小窓 ----
// パネルが見ているあいだだけ、小さくした絵を渡す
const PREVIEW = { width: 640, height: 360 };
const PREVIEW_FPS = 15;
let peek = null;
function preview(on) {
  if (on === Boolean(peek)) return;
  if (!on) {
    clearInterval(peek.timer);
    peek.track.stop();
    peek = null;
    return;
  }
  const track = own.getVideoTracks()[0].clone();
  track.applyConstraints({ ...PREVIEW, frameRate: PREVIEW_FPS }).catch(() => {});
  const video = Object.assign(document.createElement('video'), { muted: true, playsInline: true, srcObject: new MediaStream([track]) });
  video.play().catch(() => {});
  const canvas = new OffscreenCanvas(PREVIEW.width, PREVIEW.height);
  const g = canvas.getContext('2d');
  let busy = false;
  const timer = setInterval(async () => {
    if (busy || !video.videoWidth) return;
    busy = true;
    try {
      g.drawImage(video, 0, 0, PREVIEW.width, PREVIEW.height);
      await post('/api/studio/preview', await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.6 }), 'application/octet-stream');
    } catch {
      // 次の1枚で渡す
    }
    busy = false;
  }, 1000 / PREVIEW_FPS);
  peek = { track, timer };
}

// ---- 圧縮して渡す ----
const clock = () => performance.now() * 1000;
let own = null; // 自分のページの映像
let job = null; // 圧縮しているところ
let forceKey = false;
let queue = [];
let sending = null;

function pack(kind, chunk, ts) {
  const b = new Uint8Array(14 + chunk.byteLength);
  const d = new DataView(b.buffer);
  b[0] = kind.charCodeAt(0);
  b[1] = chunk.type === 'key' ? 1 : 0;
  d.setFloat64(2, ts, true);
  d.setUint32(10, chunk.byteLength, true);
  chunk.copyTo(b.subarray(14));
  queue.push(b);
}

async function flush() {
  if (sending || !queue.length || job?.head !== 'sent') return;
  const list = queue.splice(0, 200);
  sending = post('/api/studio/push', new Blob(list), 'application/octet-stream').catch(() => {});
  await sending;
  sending = null;
}
setInterval(flush, SEND_MS);

const base64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf.buffer || buf, buf.byteOffset || 0, buf.byteLength)));

function videoConfig(q) {
  return { codec: q.height > 720 ? 'avc1.64002a' : 'avc1.640020', width: q.width, height: q.height, bitrate: q.videoKbps * 1000, framerate: q.fps, latencyMode: 'realtime', bitrateMode: 'constant', avc: { format: 'avc' } };
}
const SILENT_MS = 3000; // 絵を渡してから、これだけたっても何も出てこなければ、失敗とみる
const ways = new Ways();
let restUntil = 0;
let work = { frames: 0, drops: 0 }; // 前に伝えてから、圧縮したコマと、間に合わずに捨てたコマ
async function pickConfig(q) {
  for (const hardwareAcceleration of ways.left) {
    const c = { ...videoConfig(q), hardwareAcceleration };
    if ((await VideoEncoder.isConfigSupported(c)).supported) return c;
  }
  throw new Error('この PC では H.264 に圧縮できません');
}

async function encode(v) {
  if (!v.encode) {
    [jam, restUntil] = [null, 0];
    return stopEncode();
  }
  if (!job && performance.now() < restUntil) return;
  const size = `${v.quality.width}x${v.quality.height}@${v.quality.fps}`;
  if (job?.size === size) {
    if (job.kbps !== v.quality.videoKbps && job.video) {
      job.kbps = v.quality.videoKbps;
      job.video.configure({ ...job.config, bitrate: job.kbps * 1000 });
    }
    return;
  }
  stopEncode();
  const mine = (job = { size, kbps: v.quality.videoKbps, head: null, heads: {} });
  const again = (message, wait) => {
    if (job !== mine) return;
    stopEncode();
    jam = message;
    beat();
    restUntil = performance.now() + wait;
    setTimeout(() => !job && view?.encode && encode(view), wait + 20);
  };
  const config = await pickConfig(v.quality).catch((e) => {
    again(`映像を圧縮できません(${e.message})`, ways.none());
  });
  if (job !== mine) return;
  mine.config = config;
  const born = performance.now();
  const head = (key, meta) => {
    const d = meta?.decoderConfig?.description;
    if (!d) return;
    const text = base64(d);
    if (mine.heads[key] === text) return;
    mine.heads[key] = text;
    if (!mine.heads.avcC || !mine.heads.asc) return;
    mine.head = 'sending';
    post('/api/studio/head', { session, ...mine.heads }).then(() => {
      mine.head = 'sent';
      jam = null;
    }, (e) => fail(e.message));
  };
  const broken = (e) => again(`圧縮が止まりました(${e.message})`, 1000);
  const videoBroken = (e) => job === mine && again(`圧縮が止まりました(${e.message})`, ways.fail(config.hardwareAcceleration, performance.now() - born));
  mine.silent = () => {
    mine.silent = null; // 1回だけ
    setTimeout(() => !mine.heads.avcC && videoBroken(new Error('映像が出てきません')), SILENT_MS);
  };
  mine.video = new VideoEncoder({ output: (c, m) => (head('avcC', m), pack('v', c, c.timestamp)), error: videoBroken });
  mine.video.configure(config);
  mine.audio = new AudioEncoder({ output: (c, m) => (head('asc', m), pack('a', c, c.timestamp)), error: broken });
  mine.audio.configure({ codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 160000 });
  readVideo(mine, v.quality).catch(broken);
  readAudio(mine).catch(broken);
}

function stopEncode() {
  const j = job;
  job = null;
  queue = [];
  if (!j) return;
  for (const t of j.tracks || []) t.stop();
  for (const e of [j.video, j.audio]) if (e && e.state !== 'closed') e.close();
}

// 時刻は、映像も音も、同じ時計(performance.now)に合わせる
async function readVideo(mine, q) {
  const track = own.getVideoTracks()[0].clone();
  (mine.tracks ??= []).push(track);
  await track.applyConstraints({ width: q.width, height: q.height, frameRate: q.fps }).catch(() => {});
  const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
  const baseOf = learnBase(clock);
  let lastKey = -Infinity;
  let last = null; // 最後に送ったコマの時刻
  let held = null; // 最後のコマ。画面が止まっているあいだ、くり返して送る
  const send = (frame) => {
    last = frame.timestamp;
    const keyFrame = forceKey || last - lastKey >= KEY_SEC * 1e6;
    if (keyFrame) lastKey = last;
    forceKey = false;
    mine.video.encode(frame, { keyFrame });
    mine.silent?.();
    work.frames += 1;
  };
  // 画面が変わらないと、新しいコマは届かない。間があくと、見る側で止まることがある
  const repeat = setInterval(() => {
    if (job !== mine || !held || mine.video.encodeQueueSize > 2 || clock() - last < HOLD_US + REPEAT_US) return;
    const frame = new VideoFrame(held, { timestamp: last + REPEAT_US });
    send(frame);
    frame.close();
  }, 15);
  try {
    while (job === mine) {
      const { value, done } = await reader.read();
      if (done) break;
      const base = baseOf(value.timestamp);
      if (base === null) {
        value.close();
        continue;
      }
      const ts = Math.round(base + value.timestamp);
      const late = job === mine && mine.video.encodeQueueSize > 6;
      if (late) work.drops += 1;
      if (job !== mine || late || (last !== null && ts <= last)) {
        value.close();
        continue;
      }
      held?.close();
      held = new VideoFrame(value, { timestamp: ts });
      value.close();
      send(held);
    }
  } finally {
    clearInterval(repeat);
    held?.close();
    held = null;
  }
}

const MAX_SILENCE = 48000 * 60;
async function readAudio(mine) {
  const delay = (view.audioDelayMs || 0) * 1000;
  const track = out.stream.getAudioTracks()[0].clone();
  (mine.tracks ??= []).push(track);
  const reader = new MediaStreamTrackProcessor({ track, maxBufferSize: 500 }).readable.getReader(); // 5 秒分。画面が少し固まっても、音を捨てない
  const baseOf = learnBase(clock);
  const pace = new SoundPace();
  const encode = (planes, timestamp) => {
    const data = new AudioData({ format: 'f32-planar', sampleRate: 48000, numberOfFrames: planes.length / 2, numberOfChannels: 2, timestamp, data: planes });
    mine.audio.encode(data);
    data.close();
  };
  while (job === mine) {
    const { value, done } = await reader.read();
    if (done) break;
    const learned = baseOf(value.timestamp);
    if (job === mine && learned !== null) {
      const ts = Math.round(learned + delay + value.timestamp);
      const silence = pace.step(ts, value.numberOfFrames);
      if (silence > MAX_SILENCE) throw new Error('音が長く止まっていました'); // 圧縮をやり直して、時刻を合わせ直す
      for (let left = silence; left > 0; left -= 48000) encode(new Float32Array(Math.min(left, 48000) * 2), ts);
      if (silence < 0) {
        value.close();
        continue;
      }
      const planes = new Float32Array(value.numberOfFrames * 2);
      for (const p of [0, 1]) value.copyTo(planes.subarray(value.numberOfFrames * p, value.numberOfFrames * (p + 1)), { planeIndex: Math.min(p, value.numberOfChannels - 1), format: 'f32-planar' });
      encode(planes, ts);
    }
    value.close();
  }
}

// ---- 始める ----
const SCREEN_TRY_MS = 11000;
const setup = (title, text, ...buttons) => {
  $('#setupTitle').textContent = title;
  $('#setupText').textContent = text;
  for (const b of ['btnPick', 'btnNoGame']) $(`#${b}`).hidden = !buttons.includes(b);
};
const pressed = (...ids) => new Promise((resolve) => {
  for (const id of ids) $(`#${id}`).onclick = () => resolve(id);
});

// auto: 選んでおいたものを、自動で映す
async function captureGame(auto = false) {
  const screen = view.game?.screen ?? null; // 画面の共有なら、その番号
  const s = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 60, width: { max: 1920 }, height: { max: 1080 }, ...(screen === null ? { cursor: 'never' } : { cursor: 'always', displaySurface: 'monitor' }) }, audio: false });
  const label = s.getVideoTracks()[0].label;
  if (auto && screen !== null && !label.startsWith(`screen:${screen}:`)) {
    for (const t of s.getTracks()) t.stop(); // 選んでいない画面は、見せない
    await new Promise((r) => setTimeout(r, 200));
    throw new Error(`ちがう画面が選ばれました(${label.slice(0, 20)})`);
  }
  gameStream = s;
  $('#game').srcObject = s;
  s.getVideoTracks()[0].addEventListener('ended', () => {
    gameStream = null;
    apply(view);
    beat();
  });
}

const captureSelf = () => navigator.mediaDevices.getDisplayMedia({
  video: { frameRate: view.quality.fps, width: 1920, height: 1080, cursor: 'never' }, preferCurrentTab: true, selfBrowserSurface: 'include', audio: false,
});

const why = (e) => {
  stepWhy = `${step}: ${e.name} ${e.message}`;
};
async function begin() {
  if (view.game?.auto) {
    step = 'game';
    // 選んでおいた窓が見つからないことがある。画面の番号は、同じ数字が題名に入った窓にも当たるので、何度か選び直す
    const end = performance.now() + (view.game.screen === null ? 0 : SCREEN_TRY_MS);
    do await captureGame(true).catch(why);
    while (!gameStream && performance.now() < end);
  }
  while (!gameStream && !noGame) {
    if (view.game?.screen != null) setup('どの画面を映しますか?', '「映す画面を選ぶ」を押すと、画面の一覧が出ます。映したい画面を選んで「共有」を押してください。その画面に出るものは、通知もふくめて全部映ります。', 'btnPick');
    else setup('何を映しますか?', '「映す画面を選ぶ」を押すと、開いている窓の一覧が出ます。ゲームの窓を選んで「共有」を押してください。', 'btnPick', 'btnNoGame');
    step = 'pick';
    beat();
    if ((await pressed('btnPick', 'btnNoGame')) === 'btnNoGame') noGame = true;
    else await captureGame().catch(why);
  }
  for (;;) {
    try {
      step = 'self';
      own = await captureSelf();
      break;
    } catch (e) {
      why(e);
      setup('あと1回押してください', '「映す画面を選ぶ」を押すと始まります。', 'btnPick');
      step = 'press';
      beat();
      await pressed('btnPick');
    }
  }
  $('#setup').hidden = true;
  own.getVideoTracks()[0].addEventListener('ended', () => location.reload());
  ready = true;
  step = 'ready';
  error = null;
  apply(await beat());
}

async function beat() {
  const done = work;
  work = { frames: 0, drops: 0 };
  try {
    const v = await post('/api/studio/hello', {
      ready, step, stepWhy, video: Boolean(gameStream), mic: Boolean(mic), micAsk, camera: face.on, cameraNote, error: error || jam, blur: blurDone, work: { ...done, way: job?.head === 'sent' ? job.config.hardwareAcceleration : null }, ...devices, level: { mic: micLevel(), game: gameLevel() },
    });
    return v;
  } catch (e) {
    offline = e.message;
    return view;
  }
}

const events = new EventSource('/events?topics=studio,tts,tts-skip&k=' + encodeURIComponent(token));
events.addEventListener('studio', (ev) => {
  const v = JSON.parse(ev.data);
  if (v.close) window.close();
  else if (v.key) forceKey = true;
  else apply(v);
});
events.addEventListener('tts', (ev) => speak(JSON.parse(ev.data).url).catch(() => {}));
events.addEventListener('tts-skip', quiet);
navigator.mediaDevices.addEventListener('devicechange', () => {
  micFor = mic ? micFor : null;
  listDevices().then(() => beat()).then(apply);
});

// このツールの返事があるまで、くり返す
while (!(view = await beat())) {
  setup('このツールにつながりません', `${offline || '返事を待っています'}。つながると、自動で続きを始めます。`);
  await new Promise((r) => setTimeout(r, 1000));
}
ctx.resume();
apply(view);
setInterval(async () => apply(await beat()), BEAT_MS);
gameSound();
begin();
