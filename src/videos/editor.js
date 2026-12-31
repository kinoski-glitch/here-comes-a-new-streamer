// 待ち時間を切った動画を作る。切る所は cut.js が決める。元の録画は変えない。
// 残す所を1つずつ動画にしてから、つなぐ。配信中・録画中・SF6 のあいだは止まって待つ。
import { EDIT_FOLDER, OLD_EDIT_FOLDER } from '../names.js';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { captions, chapterFile } from './cut.js';
import { RESULT_RULES, SCREENS, VS_RULES, hideChoice, hideFilter, masksIn, planMasks, scanScreens, screenOf, spans } from './names.js';
import { PLACES, placeRect, runFfmpeg } from '../game/scenes/health.js';
import { sleep } from '../util/http.js';
import { createLogger } from '../util/log.js';
import { randomId } from '../util/text.js';

const log = createLogger('動画の編集');
export { EDIT_FOLDER as FOLDER };
const WORK = /^作りかけ-[\w-]+$/;
const FIND_END = 0.1; // 進み具合のうち、名前の映る所を探し終わる所
const PART_WORD = { name: '名前', comment: 'コメント', club: 'クラブ名' };
const HUD_SHOT = 12; // 試合中の確かめる絵は、隠し始めてからこれだけあと(ラウンドの最中)
const FONTS = ['BIZ-UDGothicB.ttc', 'meiryob.ttc', 'YuGothB.ttc', 'msgothic.ttc'];
const RATE = 4.5 * 1024 ** 2; // 1秒ぶんの大きさのめやす(録画で測った 3.2MB に、余裕を足した)
const NVENC = ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', '23', '-b:v', '0'];
const X264 = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-threads', '4'];

// ffmpeg の命令の中に書く道。Windows の「C:」と「\」と「'」は、そのまま書けない
const inFilter = (p) => `'${p.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "'\\\\\\''")}'`;

export function findFont(dir = path.join(process.env.SystemRoot || 'C:\\Windows', 'Fonts')) {
  const file = FONTS.map((n) => path.join(dir, n)).find((f) => fs.existsSync(f));
  if (!file) throw new Error('動画に入れる文字の、日本語の字の形(フォント)が見つかりません');
  return file;
}

const placeOf = (id) => PLACES.find((p) => p.id === id) || PLACES[1];

export function drawText(list, { place, info, font }) {
  const rect = placeRect(placeOf(place), info);
  const k = rect.w / 1440;
  return list.map(({ from, to, file }) => `drawtext=fontfile=${inFilter(font)}:textfile=${inFilter(file)}:expansion=none:fontsize=${Math.round(44 * k)}:fontcolor=white:box=1:boxcolor=0x0b0d16@0.85:boxborderw=${Math.round(18 * k)}:x=${Math.round(rect.x + rect.w / 2)}-text_w/2:y=${Math.round(rect.y + 711 * k)}:enable='between(t,${from.toFixed(2)},${to.toFixed(2)})'`);
}

// つなぎ目の段取り。映像はコマ、音はサンプルの数で決めるので、つなぎ目を何度越えてもずれない
export const FPS = 60;
export const RATE_HZ = 48000;
const PER_FRAME = RATE_HZ / FPS; // 1コマ = 800 サンプル
const EDGE_FADE = 0.25; // 動画の最初と最後、映像の暗転
export function layoutParts({ keep, joins = [] }) {
  const sm = (sec) => Math.round(sec * RATE_HZ);
  const first = [0];
  for (const [a, b] of keep) first.push(first.at(-1) + b - a);
  const frame = first.map((t) => Math.round(t * FPS)); // 始まりからの合計を丸める(誤差がたまらない)
  const parts = keep.map(([from], k) => {
    const frames = Math.max(1, frame[k + 1] - frame[k]);
    const body = frames * PER_FRAME;
    const into = k > 0 ? joins[k - 1] : null; // 前とのつなぎ目
    const out = k < keep.length - 1 ? joins[k] : null; // 次とのつなぎ目
    const pre = into ? sm(into.before) : 0; // 映像より前に始める音
    const post = out ? sm(out.after) : 0; // 映像よりあとまで続ける音
    const half = Math.floor(body / 2);
    const fadeIn = into ? pre + Math.min(sm(into.after), half) : Math.min(sm(EDGE_FADE), half);
    const fadeOut = out ? Math.min(sm(out.before), half) + post : Math.min(sm(EDGE_FADE), half);
    return { from, frames, at: frame[k] * PER_FRAME - pre, pre, post, samples: body + pre + post, fadeIn, fadeOut, curveIn: into ? 'qsin' : 'tri', curveOut: out ? 'qsin' : 'tri', lane: k % 2 };
  });
  return { parts, samples: frame.at(-1) * PER_FRAME, frames: frame.at(-1) };
}

// 残す所の1つを、映像(output)と音(sound: 生の値)にする。音は、つなぎ目でずれないように、まだ圧縮しない
// 音は前後に pre / post サンプルだけ長く、切り捨てた側から切り出す。映像はちょうど frames コマ
// cover: 相手の名前などを隠すフィルター(names.js)。文字より先に入れて、文字はぼかさない
export async function makePart(ffmpegPath, { file, part, texts, cover = '', output, sound, encoder, audio = true }, { signal } = {}) {
  const { from, frames, pre, post, samples, fadeIn, fadeOut, curveIn, curveOut } = part;
  const lead = pre / RATE_HZ;
  const start = from - lead;
  const length = frames / FPS;
  const video = [`trim=start=${lead.toFixed(6)}`, 'setpts=PTS-STARTPTS', `fps=${FPS}`, cover, ...texts, 'tpad=stop_mode=clone:stop=-1', `trim=end_frame=${frames}`,
    `fade=t=in:d=${EDGE_FADE}`, `fade=t=out:st=${Math.max(0, length - EDGE_FADE).toFixed(4)}:d=${EDGE_FADE}`].filter(Boolean).join(',');
  const sound0 = audio ? '[0:a:0]' : '[1:a]';
  const fades = [fadeIn && `afade=t=in:ss=0:ns=${fadeIn}:curve=${curveIn}`, fadeOut && `afade=t=out:ss=${samples - fadeOut}:ns=${fadeOut}:curve=${curveOut}`].filter(Boolean);
  const music = [`aresample=${RATE_HZ}:async=1:first_pts=0`, `aformat=sample_fmts=s16:channel_layouts=stereo`, `apad=whole_len=${samples}`, `atrim=end_sample=${samples}`, ...fades].join(',');
  await runFfmpeg(ffmpegPath, ['-ss', start.toFixed(6), '-t', (length + (pre + post) / RATE_HZ + 0.2).toFixed(6), '-i', file, ...(audio ? [] : ['-f', 'lavfi', '-i', `anullsrc=r=${RATE_HZ}:cl=stereo`]),
    '-filter_complex', `[0:v:0]${video}[vout];${sound0}${music}[aout]`,
    '-map', '[vout]', '-an', '-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1', ...encoder, '-pix_fmt', 'yuv420p', '-f', 'matroska', output,
    '-map', '[aout]', '-vn', '-c:a', 'pcm_s16le', '-ar', String(RATE_HZ), '-ac', '2', '-f', 's16le', sound], { signal });
}

// 録画に音があるか。調べられなければ、あるものとして作る(なければ ffmpeg が理由を出す)
export function hasAudio(ffprobePath, file) {
  return new Promise((resolve) => {
    execFile(ffprobePath, ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=index', '-of', 'csv=p=0', file], { windowsHide: true, timeout: 60000 }, (err, stdout) => resolve(err ? true : String(stdout).trim() !== ''));
  });
}

// 音の列(lane)のうしろに、無音を gap サンプルと、残す所の音を足す
export async function appendLane(lane, gap, sound) {
  const fd = await fs.promises.open(lane, 'a');
  try {
    const zeros = Buffer.alloc(4 * PER_FRAME * FPS); // 1秒ぶん(16 ビット × 2ch)
    for (let left = gap * 4; left > 0; left -= zeros.length) await fd.write(zeros, 0, Math.min(left, zeros.length));
    const src = await fs.promises.open(sound, 'r');
    try {
      const buf = Buffer.alloc(1024 ** 2);
      for (;;) {
        const { bytesRead } = await src.read(buf, 0, buf.length, null);
        if (!bytesRead) break;
        await fd.write(buf, 0, bytesRead);
      }
    } finally {
      await src.close();
    }
  } finally {
    await fd.close();
  }
}

// 隠した所を確かめる絵。shots: [{ at: 録画の中の秒, masks }] を、ゲームの画面だけ縦に並べる
export async function makeCheck(ffmpegPath, { file, place, info, style, shots, output }, { signal } = {}) {
  const r = placeRect(place, info);
  const inputs = shots.flatMap(({ at }) => ['-ss', at.toFixed(3), '-i', file]);
  const chains = shots.map(({ masks }, i) => {
    const cover = hideFilter(masks, { place, info, style, prefix: `s${i}` });
    return `[${i}:v:0]${cover ? `${cover},` : ''}crop=${r.w}:${r.h}:${r.x}:${r.y},scale=960:540[v${i}]`;
  });
  const stack = shots.length > 1 ? `;${shots.map((_, i) => `[v${i}]`).join('')}vstack=${shots.length}[out]` : '';
  await runFfmpeg(ffmpegPath, [...inputs, '-filter_complex', chains.join(';') + stack, '-map', shots.length > 1 ? '[out]' : '[v0]', '-frames:v', '1', '-q:v', '3', output], { signal });
}

// 録画の中の、ラウンドの外の所(残す所のうち)。リザルトや VS の画面は、ここにしか出ない
export function outsideRounds(keep, matches) {
  const rounds = matches.flatMap((m) => (m.rounds?.length ? m.rounds : [m]).map((r) => [r.from, r.to])).sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const [a, b] of keep) {
    let at = a;
    for (const [x, y] of rounds) {
      if (y <= at || x >= b) continue;
      if (x > at) out.push([at, x]);
      at = Math.max(at, y);
    }
    if (b > at) out.push([at, b]);
  }
  return out.filter(([a, b]) => b - a >= 0.5);
}

// list: 映像のつなぐ順(concat の形) / lanes: 音の列(1本か2本) / samples: 全部の長さ
export async function joinParts(ffmpegPath, { list, lanes, samples, chapters, output }, { signal } = {}) {
  const raw = lanes.flatMap((lane) => ['-f', 's16le', '-ar', String(RATE_HZ), '-ac', '2', '-i', lane]);
  const mix = lanes.length > 1 ? `${lanes.map((_, i) => `[${i + 1}:a]`).join('')}amix=inputs=${lanes.length}:normalize=0:duration=longest,` : `[1:a]`;
  await runFfmpeg(ffmpegPath, ['-f', 'concat', '-safe', '0', '-i', list, ...raw, '-f', 'ffmetadata', '-i', chapters,
    '-filter_complex', `${mix}apad=whole_len=${samples},atrim=end_sample=${samples}[aout]`,
    '-map', '0:v:0', '-map', '[aout]', '-map_chapters', String(lanes.length + 1), '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-f', 'mp4', output], { signal });
}

// NVIDIA のグラフィックボードで作れるか
export async function pickEncoder(ffmpegPath, { signal } = {}) {
  try {
    await runFfmpeg(ffmpegPath, ['-f', 'lavfi', '-i', 'color=s=640x360:d=0.2', ...NVENC, '-f', 'null', '-'], { signal });
    return NVENC;
  } catch {
    if (signal?.aborted) throw new Error('中止しました');
    return X264;
  }
}

export class Editor {
  // busy: 待つ理由。なければ空の文字
  constructor({ config, bus, store, busy, tools = {}, checkMs = 5000 }) {
    Object.assign(this, { config, bus, store, busy, checkMs });
    this.tools = { makePart, joinParts, pickEncoder, hasAudio, appendLane, findFont, scanScreens, makeCheck, freeBytes: (dir) => { const s = fs.statfsSync(dir); return s.bavail * s.bsize; }, ...tools };
    this.job = null;
    this.last = null; // 前に失敗した理由
    this.running = Promise.resolve();
  }

  // 前に閉じたときの、作りかけを消す
  cleanUp() {
    const dir = this.store.data.making;
    if (!dir) return;
    if (WORK.test(path.basename(dir)) && [EDIT_FOLDER, OLD_EDIT_FOLDER].includes(path.basename(path.dirname(dir)))) fs.rmSync(dir, { recursive: true, force: true });
    this.store.data.making = null;
    this.store.save();
  }

  // rec: { file, name, startedAt, place, info } / plan: planCut の答え
  start(rec, plan) {
    if (this.job) throw new Error('いま、ほかの動画を作っています');
    const folder = path.join(path.dirname(rec.file), EDIT_FOLDER);
    fs.mkdirSync(folder, { recursive: true });
    const need = plan.length * RATE * 2; // 作りかけと、できあがり
    if (this.tools.freeBytes(folder) < need) throw new Error(`録画のドライブに、あと ${Math.ceil(need / 1024 ** 3)}GB の空きが要ります`);
    const hide = hideChoice(this.config.settings.edit); // 押したときの選び方で、最後まで作る
    const ctrl = new AbortController();
    const id = randomId(6);
    this.job = { ctrl, id, file: rec.file, name: rec.name, message: '準備しています', waiting: '', ratio: 0, startedAt: Date.now() };
    this.last = null;
    const work = path.join(folder, `作りかけ-${id}`);
    this.store.data.making = work;
    this.store.save();
    log.info(`待ち時間を切った動画を作り始めました(${rec.name})`);
    this.publish();
    this.running = this.run(rec, plan, { folder, work, hide, signal: ctrl.signal })
      .then((made) => {
        this.store.data.edits.push(made);
        log.info(`待ち時間を切った動画ができました(${made.name})`);
      })
      .catch((err) => {
        if (ctrl.signal.aborted) return;
        this.last = { name: rec.name, error: err.message };
        log.warn(`待ち時間を切った動画を作れませんでした(${rec.name})`, err.message);
      })
      .finally(() => {
        this.job = null;
        fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        this.store.data.making = null;
        this.store.save();
        this.publish(true);
      });
    return { ok: true };
  }

  async cancel() {
    if (!this.job) throw new Error('作っている動画はありません');
    this.job.ctrl.abort();
    await this.running;
    return { ok: true };
  }

  close() {
    this.job?.ctrl.abort();
    return this.running;
  }

  say(patch) {
    if (!this.job) return;
    Object.assign(this.job, patch);
    this.publish();
  }

  // 待つ理由がなくなってから work を動かす。途中で配信やゲームが始まったら、止めて、終わってからやり直す
  async quietly(signal, work) {
    for (;;) {
      for (;;) {
        if (signal.aborted) throw new Error('中止しました');
        const waiting = await this.busy();
        if (waiting !== this.job.waiting) this.say({ waiting });
        if (!waiting) break;
        await sleep(this.checkMs, signal);
      }
      const paused = new AbortController();
      const timer = setInterval(async () => {
        if (await this.busy()) paused.abort();
      }, this.checkMs);
      try {
        return await work(AbortSignal.any([signal, paused.signal]));
      } catch (err) {
        if (signal.aborted || !paused.signal.aborted) throw err;
      } finally {
        clearInterval(timer);
      }
    }
  }

  async run(rec, plan, { folder, work, hide, signal }) {
    const { ffmpegPath } = this.config.settings.analysis;
    fs.mkdirSync(work, { recursive: true });
    const font = this.tools.findFont();
    const encoder = await this.quietly(signal, (s) => this.tools.pickEncoder(ffmpegPath, { signal: s }));
    const place = placeOf(rec.place);
    const names = hide.parts.length ? await this.findNames(rec, plan, { place, hide, signal }) : null;
    const audio = await this.tools.hasAudio(this.config.settings.analysis.ffprobePath, rec.file);
    const layout = layoutParts(plan);
    const lanes = plan.keep.length > 1 ? ['a', 'b'] : ['a'];
    const laneFiles = lanes.map((n) => path.join(work, `音-${n}.raw`));
    for (const f of laneFiles) fs.writeFileSync(f, '');
    const ends = lanes.map(() => 0); // 列ごとの、書いた所のおわり(サンプル)
    const parts = [];
    let done = 0;
    for (const [i, [from, to]] of plan.keep.entries()) {
      const texts = drawText(captions(plan.source, [from, to]).map((c, n) => {
        const file = path.join(work, `${i}-${n}.txt`);
        fs.writeFileSync(file, c.text);
        return { ...c, file };
      }), { place: rec.place, info: rec.info, font });
      const output = path.join(work, `${i}.mkv`);
      const sound = path.join(work, `${i}.raw`);
      const part = layout.parts[i];
      const cover = names ? hideFilter(masksIn(names.masks, [from, to]), { place, info: rec.info, style: hide.style }) : '';
      this.say({ message: `残す所を動画にしています(${i + 1}/${plan.keep.length})`, ratio: FIND_END + (done / plan.length) * (0.95 - FIND_END) });
      await this.quietly(signal, (s) => this.tools.makePart(ffmpegPath, { file: rec.file, part, texts, cover, output, sound, encoder, audio }, { signal: s }));
      const gap = part.at - ends[part.lane];
      if (gap < 0) throw new Error('つなぎ目の音の重なりが計算と合いません');
      await this.tools.appendLane(laneFiles[part.lane], gap, sound);
      fs.rmSync(sound, { force: true });
      ends[part.lane] = part.at + part.samples;
      parts.push({ file: output, frames: part.frames });
      done += to - from;
    }
    const list = path.join(work, 'list.txt');
    const chapters = path.join(work, 'chapters.txt');
    // 道は、作業のフォルダの中の名前だけなので、特別な文字は入らない
    // 長さ(コマ数 ÷ 60)も書いて、つなぎ目ごとの時刻の丸めがたまらないようにする
    fs.writeFileSync(list, parts.map((p) => `file '${path.basename(p.file)}'\nduration ${(p.frames / FPS).toFixed(6)}\n`).join(''));
    fs.writeFileSync(chapters, chapterFile(plan.matches, plan.length));
    this.say({ message: 'つないでいます', ratio: 0.95 });
    const output = path.join(work, 'all.mp4');
    await this.quietly(signal, (s) => this.tools.joinParts(ffmpegPath, { list, lanes: laneFiles, samples: layout.samples, chapters, output }, { signal: s }));
    const base = path.parse(rec.name).name;
    let file;
    for (let n = 1; !file || fs.existsSync(file); n++) file = path.join(folder, `${base} 待ち時間なし${n > 1 ? ` (${n})` : ''}.mp4`);
    fs.renameSync(output, file);
    const check = names?.shots.length ? await this.check(rec, names, { place, style: hide.style, file, work, signal }) : null;
    const slim = plan.matches.map(({ kind, from, to, me, opp, mrBefore, mr, outcome }) => ({ kind, from, to, me, opp, mrBefore, mr, outcome }));
    return { file, name: path.basename(file), source: rec.name, startedAt: rec.startedAt, size: fs.statSync(file).size, length: plan.length, was: rec.info.duration, matches: slim, names: names ? { ...names.report, ...hide } : null, check, madeAt: new Date().toISOString() };
  }

  // 相手の名前などが映っている所を決める。リザルトと VS の画面は、残す所のうちラウンドの外だけを読んで探す
  async findNames(rec, plan, { place, hide, signal }) {
    const { ffmpegPath } = this.config.settings.analysis;
    const gaps = outsideRounds(plan.keep, plan.source);
    const total = gaps.reduce((sum, [a, b]) => sum + b - a, 0) || 1;
    const hits = { result: [], vs: [] };
    let done = 0;
    for (const [from, to] of gaps) {
      this.say({ message: '相手の名前などが映っている所を探しています', ratio: (done / total) * FIND_END });
      const found = await this.quietly(signal, (s) => this.tools.scanScreens(ffmpegPath, { file: rec.file, info: rec.info, place, from, to }, { signal: s }));
      hits.result.push(...found.result);
      hits.vs.push(...found.vs);
      done += to - from;
    }
    const screens = { result: spans(hits.result.sort((a, b) => a - b), RESULT_RULES), vs: spans(hits.vs.sort((a, b) => a - b), VS_RULES) };
    const { masks, report } = planMasks(plan.source, screens, { kept: plan.keep, parts: hide.parts });
    // 確かめる絵: 試合中・リザルト画面・VS の画面から1枚ずつ(残す所に入っているものだけ)
    const kept = (t) => plan.keep.some(([a, b]) => t >= a && t <= b);
    const shots = SCREENS.map((screen) => {
      const m = masks.find((k) => screenOf(k.box) === screen && !k.guess && kept(screen === 'hud' ? k.from + HUD_SHOT : (k.from + k.to) / 2));
      if (!m) return null;
      const at = screen === 'hud' ? m.from + HUD_SHOT : (m.from + m.to) / 2;
      return { at, masks: masks.filter((k) => k.from <= at && k.to >= at).map((k) => ({ ...k, from: 0, to: 10 })) };
    }).filter(Boolean);
    log.info(`相手の${hide.parts.map((p) => PART_WORD[p]).join('・')}を隠します(試合中 ${report.matches} 試合・リザルト画面 ${report.results} 回・VS の画面 ${report.vs} 回${report.guessed ? `・リザルト画面が見つからず念のため隠した試合 ${report.guessed}` : ''}${report.vsGuessed ? `・VS の画面が見つからず念のため隠した所 ${report.vsGuessed}` : ''}${report.unknownSide ? `・側がわからず両方隠した試合 ${report.unknownSide}` : ''})`);
    return { masks, report, shots };
  }

  // 隠した所を確かめる絵を、できた動画の横に置く。作れなくても、動画はできている
  async check(rec, names, { place, style, file, work, signal }) {
    const { ffmpegPath } = this.config.settings.analysis;
    const tmp = path.join(work, 'check.jpg');
    try {
      await this.quietly(signal, (s) => this.tools.makeCheck(ffmpegPath, { file: rec.file, place, info: rec.info, style, shots: names.shots, output: tmp }, { signal: s }));
      const out = file.replace(/\.mp4$/, ' 隠した所.jpg');
      fs.renameSync(tmp, out);
      return out;
    } catch (err) {
      if (signal.aborted) throw err;
      log.warn('隠した所を確かめる絵を作れませんでした', err.message);
      return null;
    }
  }

  view() {
    const j = this.job;
    return { job: j && { name: j.name, message: j.message, waiting: j.waiting, ratio: j.ratio, startedAt: j.startedAt }, last: this.last };
  }

  publish(changed = false) {
    this.bus.publish('videos', { edit: this.view(), ...(changed ? { changed } : {}) });
  }
}
