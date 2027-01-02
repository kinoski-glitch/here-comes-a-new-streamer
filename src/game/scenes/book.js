// 録画から負けた場面を探して残し、選ばれた場面だけ AI に理由を聞く。
// data/scenes/録画ごとのフォルダ/ に、index.json と、場面ごと・ラウンドごとの動画と画像を置く。
import fs from 'node:fs';
import path from 'node:path';
import { PLACES, pool } from './health.js';
import { pickScenes, pickRounds } from './find.js';
import { isHuman } from './timeline.js';
import { makeClip, silentVideo } from './clip.js';
import { coachOf, estimateYen, buildQuestion, readAnswer, videoOf } from './ask.js';
import { detectGame } from '../detect.js';
import { AIS, noKey } from '../../analysis/ai.js';
import { makeSceneSheets } from '../../analysis/sheets.js';
import { HttpError } from '../../util/http.js';
import { createLogger } from '../../util/log.js';

const log = createLogger('ふりかえり');
const SF6 = 'StreetFighter6.exe';
const ID = /^[\w-]{1,60}$/;
const LOSS_SEC = 42; // 負けた1試合分の動画を作る時間のめやす
const READ_END = 0.35; // 進み具合のうち、読み取りが終わる所

export class SceneBook {
  // dir が null なら、ファイルに残さず覚えておくだけ(お試しモード)
  constructor({ config, bus, matches, timelines, dir, resolveFile, findGame = () => detectGame([]), makeAi = (id, apiKey) => AIS[id].make(apiKey), tools = {}, checkMs = 30000 }) {
    Object.assign(this, { config, bus, matches, timelines, dir, resolveFile, findGame, makeAi, checkMs });
    this.tools = { makeClip, silentVideo, makeSceneSheets, ...tools };
    this.memory = [];
    this.queue = []; // これから自動で探す録画
    this.waiting = ''; // 待っている理由
    this.job = null;
    this.last = null; // 前回の結果
    this.asking = new Set();
    this.timer = null;
    this.pumping = false;
    this.byHand = new Set(); // 開き直す前に、ボタンで始めてあった録画
    this.closed = false;
  }

  // ---- 保存 ----
  folder(id) {
    if (!ID.test(String(id))) throw new Error('録画の名前が正しくありません');
    return path.join(this.dir, id);
  }

  load(id) {
    if (!this.dir) return structuredClone(this.memory.find((r) => r.id === id) || null);
    try {
      return JSON.parse(fs.readFileSync(path.join(this.folder(id), 'index.json'), 'utf8'));
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  }

  save(run) {
    if (!this.dir) this.memory = [...this.memory.filter((r) => r.id !== run.id), run];
    else {
      const file = path.join(this.folder(run.id), 'index.json');
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(run, null, 1));
      fs.renameSync(`${file}.tmp`, file);
    }
    this.publish({ day: run.day });
  }

  all() {
    if (!this.dir) return this.memory;
    let names = [];
    try {
      names = fs.readdirSync(this.dir).filter((n) => ID.test(n));
    } catch {
      return []; // まだ1度も探していない
    }
    return names.map((id) => {
      try {
        return this.load(id);
      } catch {
        log.warn(`場面の記録 ${id} が読めません(壊れているかもしれません)`);
        return null;
      }
    }).filter(Boolean);
  }

  days() {
    return [...new Set(this.all().map((r) => r.day))];
  }

  find(runId, sceneId) {
    const run = this.load(runId);
    const scene = run?.scenes.find((s) => s.id === sceneId);
    if (!scene) throw new Error('その場面は見つかりません');
    return { run, scene };
  }

  // id は、場面かラウンド全体のどちらか
  media(runId, id, type) {
    const run = this.load(runId);
    const item = [...(run?.scenes || []), ...(run?.rounds || [])].find((x) => x.id === id);
    if (!item) throw new Error('その場面は見つかりません');
    if (!this.dir) throw new Error('お試しモードでは、動画はありません');
    return path.join(this.folder(run.id), `${item.id}.${type === 'image' ? 'jpg' : 'mp4'}`);
  }

  // 使っている最中なら、その理由
  using(id) {
    return [...this.asking].some((key) => key.startsWith(`${id}/`)) ? 'いま AI に聞いています' : null;
  }

  // 場面とラウンド全体の動画(画像は入れない)
  videos(id) {
    if (!this.dir) return { files: [], size: 0 };
    const folder = this.folder(id);
    const files = fs.readdirSync(folder).filter((n) => n.endsWith('.mp4')).map((n) => path.join(folder, n));
    return { files, size: files.reduce((sum, f) => sum + fs.statSync(f).size, 0) };
  }

  // 動画だけを片づける。場面の一覧・画像・AI の答えは残す。away は、フォルダを1つ片づけるやり方(ごみ箱へ入れる、など)
  async clearVideos(id, away) {
    const run = this.load(id);
    if (!run) throw new Error('その録画の場面は見つかりません');
    const using = this.using(id);
    if (using) throw new Error(using);
    // ごみ箱の中がばらばらにならないよう、1つのフォルダにまとめてから片づける
    const box = path.join(this.folder(id), `場面の動画 ${path.parse(run.name).name}`);
    const moved = [];
    try {
      fs.mkdirSync(box, { recursive: true });
      for (const f of this.videos(id).files) {
        const to = path.join(box, path.basename(f));
        fs.renameSync(f, to);
        moved.push([f, to]);
      }
      await away(box);
    } catch (err) {
      for (const [f, to] of moved) if (fs.existsSync(to)) fs.renameSync(to, f);
      if (fs.existsSync(box)) fs.rmdirSync(box);
      throw err;
    }
    this.save({ ...this.load(id), cleared: new Date().toISOString() });
  }

  remove(id) {
    const run = this.load(id);
    if (!run) throw new Error('その録画の場面は見つかりません');
    if (this.using(id)) throw new Error('いま AI に聞いています。終わってから消してください');
    if (this.dir) fs.rmSync(this.folder(id), { recursive: true, force: true });
    else this.memory = this.memory.filter((r) => r.id !== id);
    this.publish({ day: run.day });
    return { ok: true };
  }

  // ---- パネルに出す形 ----
  status() {
    const j = this.job;
    return { job: j && { name: j.name, message: j.message, ratio: j.ratio, startedAt: j.startedAt, endsAt: j.endsAt }, last: this.last, queue: this.queue.map((f) => path.basename(f)), waiting: this.waiting };
  }

  publish(extra = {}) {
    this.bus.publish('scenes', { ...this.status(), ...extra });
  }

  get coach() {
    return coachOf(this.config.settings.analysis);
  }

  view(day) {
    const { coach } = this;
    const runs = this.all().filter((r) => r.day === day).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    return {
      day,
      status: this.status(),
      ai: coach.id,
      model: coach.model,
      priceChecked: coach.checked,
      runs: runs.map(({ id, name, startedAt, matches, scenes, rounds = [], cleared = null }) => ({
        id,
        name,
        cleared, // 動画を片づけた時刻
        startedAt,
        matches,
        rounds,
        scenes: scenes.map((s) => {
          const asking = this.asking.has(`${id}/${s.id}`);
          // 送ったまま答えの記録がないのは、途中でこのツールが止まったとき
          return { ...s, ...estimateYen(s.to - s.from, coach), asking, ask: !asking && s.ask?.state === 'sent' ? { ...s.ask, state: 'unknown' } : s.ask };
        }),
      })),
    };
  }

  // ---- 自動で探す ----
  onRecorded(file) {
    const { coach, guide } = this.config.settings;
    if (!coach.auto || !guide.sf6 || this.queue.includes(file)) return; // SF6 をしない人の録画は探さない
    this.queue.push(file);
    this.remember();
    this.watch();
    this.pump();
  }

  watch() {
    this.timer ??= setInterval(() => this.pump(), this.checkMs);
    this.timer.unref?.();
  }

  // 開き直しても順番が消えないように、待っている録画と、探している途中の録画を残す
  remember() {
    if (!this.dir || this.closed) return;
    const list = this.queue.map((file) => ({ file, auto: !this.byHand.has(file) }));
    if (this.job && !this.queue.includes(this.job.file)) list.unshift({ file: this.job.file, auto: this.job.auto });
    const file = path.join(this.dir, 'queue.json');
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(list));
      fs.renameSync(`${file}.tmp`, file);
    } catch (err) {
      log.warn('場面を探す順番を残せませんでした', err.code || '');
    }
  }

  // 前に開いていたときの順番を読む。起動の直後は忙しいので、はじめの見回り(checkMs)まで始めない
  restore() {
    if (!this.dir) return;
    let list = [];
    try {
      list = JSON.parse(fs.readFileSync(path.join(this.dir, 'queue.json'), 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') log.warn('場面を探す順番を読めませんでした');
    }
    if (!Array.isArray(list)) return;
    for (const { file, auto } of list.filter((x) => typeof x?.file === 'string')) {
      if (this.queue.includes(file) || !fs.existsSync(file) || (auto && !this.config.settings.coach.auto)) continue;
      this.queue.push(file);
      if (!auto) this.byHand.add(file);
    }
    if (this.queue.length) this.watch();
  }

  // 配信・録画・SF6 のじゃまをしないときに、待っている録画を1つ進める。自動で始めたものは、じゃまになったら順番に戻す
  async pump() {
    if (this.pumping || (this.job && !this.job.auto)) return;
    this.pumping = true;
    try {
      if (!this.queue.length && !this.job) return this.stopTimer();
      const { streaming, recording } = this.bus.state;
      const game = streaming || recording ? null : await this.findGame().catch(() => null);
      const waiting = streaming || recording ? '配信と録画が終わると始まります' : game?.exe === SF6 ? 'SF6 を閉じると始まります' : '';
      if (waiting !== this.waiting) {
        this.waiting = waiting;
        this.publish();
      }
      if (waiting && this.job?.auto && !this.job.ctrl.signal.aborted) {
        this.job.yielded = true;
        this.queue.unshift(this.job.file);
        this.job.ctrl.abort();
        log.info('ゲームか配信が始まったので、場面を探すのをいったんやめました。終わったら、また始めます');
      }
      if (waiting || this.job || !this.queue.length) return;
      const file = this.queue.shift();
      this.begin(file, { auto: !this.byHand.delete(file) });
    } finally {
      this.pumping = false;
    }
  }

  stopTimer() {
    clearInterval(this.timer);
    this.timer = null;
  }

  close() {
    this.closed = true; // 途中のものは、次に開いたときに続ける
    this.stopTimer();
    this.job?.ctrl.abort();
  }

  // ---- 手で始める ----
  async start(file) {
    const hit = await this.resolveFile(file);
    if (this.job) throw new Error('いま別の録画から探しています');
    if (this.bus.state.streaming || this.bus.state.recording) throw new Error('配信か録画をしているあいだは、重くなるので始められません');
    this.queue = this.queue.filter((f) => f !== hit.file);
    this.byHand.delete(hit.file);
    this.begin(hit.file);
    return { ok: true };
  }

  cancel() {
    this.job?.ctrl.abort();
    return { ok: Boolean(this.job) };
  }

  begin(file, { auto = false } = {}) {
    const ctrl = new AbortController();
    const job = { file, auto, name: path.basename(file), ctrl, message: '録画を調べています', ratio: 0, startedAt: Date.now(), endsAt: null };
    this.job = job;
    const { name, startedAt } = job;
    const finish = (state, message) => {
      this.job = null;
      const again = job.yielded && state === 'stopped'; // ゲームや配信のためにやめたものは、順番に残す
      if (!again) this.queue = this.queue.filter((f) => f !== file);
      this.remember();
      if (!again) this.last = { name, state, message, at: Date.now(), seconds: Math.round((Date.now() - startedAt) / 1000) };
    };
    this.remember();
    if (auto) this.watch();
    this.publish();
    this.finished = this.run(file, { auto, signal: ctrl.signal })
      .then((run) => {
        if (run.skipped) {
          finish('skipped', run.skipped);
          return this.publish();
        }
        const done = run.scenes.length ? `負けた場面を ${run.scenes.length} 個見つけました` : '負けた場面はありませんでした';
        finish('done', done);
        log.info(`負けた場面を ${run.scenes.length} 個見つけました(${run.name})`);
        return this.publish({ day: run.day, done });
      })
      .catch((err) => {
        finish(ctrl.signal.aborted ? 'stopped' : 'error', err.message);
        if (!ctrl.signal.aborted) log.warn('場面を探せませんでした', err.message);
        this.publish(job.yielded ? {} : { error: err.message });
      })
      .finally(() => {
        if (this.queue.length) this.pump();
      });
  }

  // left は、残りの秒数のめやす
  step(message, ratio, left = null) {
    Object.assign(this.job, { message, ratio, endsAt: left === null ? null : Math.round(Date.now() + left * 1000) });
    this.publish();
  }

  async run(file, { auto, signal }) {
    const { ffmpegPath } = this.config.settings.analysis;
    const rec = await this.timelines.open(file);
    const { id, day, startedAt, info } = rec;
    if (this.load(id)) {
      if (auto) return { skipped: 'この録画からは、もう探してあります' };
      throw new Error('この録画からは、もう探してあります。探し直すときは、先に「この録画の場面を消す」を押してください');
    }
    const known = this.timelines.logOf(rec);
    if (auto && !known.length) return { skipped: 'ランクマッチの記録がない録画なので、探しませんでした' }; // 試合の記録がない録画は、ほかのゲームかもしれないので読まない

    this.step('体力の棒を読んでいます', 0.05);
    let shown = 0;
    const readFrom = Date.now();
    const clipGuess = known.length ? known.filter((m) => m.outcome === 'lose').length * LOSS_SEC : info.duration * 0.25;
    const timeline = await this.timelines.get(rec, {
      signal,
      onProgress: (r, message) => {
        if (r - shown < 0.01) return;
        shown = r;
        this.step(message, 0.05 + r * (READ_END - 0.05), ((Date.now() - readFrom) / 1000) * ((1 - r) / r) + clipGuess);
      },
    });
    const found = timeline.matches.filter(isHuman); // 練習(CPU 戦・まねもん)の負けは、場面にしない
    const place = PLACES.find((p) => p.id === timeline.place);
    const idOf = (kind, from) => `${kind}${String(Math.round(from * 10)).padStart(6, '0')}`;
    const rounds = found.flatMap((m) => pickRounds(m).map((r) => ({ id: idOf('r', r.from), match: m.no, ...r })));
    const scenes = found.flatMap((m) => pickScenes(m).map((s) => ({ id: idOf('s', s.from), match: m.no, time: m.time, kind: m.kind, me: m.me, opp: m.opp, ...s })));

    const folder = this.folder(id);
    try {
      fs.mkdirSync(folder, { recursive: true });
      let done = 0;
      let made = 0;
      const all = [...scenes, ...rounds];
      const work = (s) => (s.to - s.from) * (s.hitAt === undefined ? 1.5 : 1); // ラウンド全体は大きいので、同じ長さでも時間がかかる
      const total = all.reduce((sum, s) => sum + work(s), 0);
      const clipFrom = Date.now();
      await pool(all, 2, async (scene) => {
        await this.tools.makeClip(ffmpegPath, { file, place, info, scene, video: path.join(folder, `${scene.id}.mp4`), image: path.join(folder, `${scene.id}.jpg`) }, { signal });
        made += work(scene);
        this.step(`場面を動画にしています(${++done}/${all.length})`, READ_END + (made / total) * (1 - READ_END), ((Date.now() - clipFrom) / 1000) * ((total - made) / made));
      });
      if (signal.aborted) throw new Error('中止しました');
      const run = { id, name: rec.name, startedAt, day, place: place.id, matches: { total: found.length, lost: found.filter((m) => m.outcome === 'lose').length }, scenes, rounds };
      this.save(run);
      return run;
    } catch (err) {
      fs.rmSync(folder, { recursive: true, force: true });
      throw err;
    }
  }

  // ---- AI に聞く(有料) ----
  setAsk(runId, sceneId, ask) {
    const { run, scene } = this.find(runId, sceneId);
    scene.ask = ask;
    this.save(run);
  }

  // model: 画面で料金を見せたモデル。そのあと選び直していたら、送らない
  async ask(runId, sceneId, { model = null } = {}) {
    const { run, scene } = this.find(runId, sceneId);
    const key = `${run.id}/${scene.id}`;
    if (this.asking.has(key)) throw new Error('いま聞いているところです');
    if (scene.ask?.state === 'done') throw new Error('この場面は、もう聞いてあります');
    if (run.cleared) throw new Error('この場面の動画は消してあるので、聞けません');
    const { coach } = this;
    if (model && model !== coach.model) throw new Error('使う AI が変わっています。画面を読み直して、料金を確かめてください');
    const apiKey = this.config.getSecret(coach.ai.secret);
    if (!apiKey) throw new Error(noKey(coach.ai));
    const video = this.media(run.id, scene.id, 'video');
    const images = coach.ai.sees === 'images';
    const question = buildQuestion(scene, { me: scene.me || this.config.settings.mr.character, opp: scene.opp, place: run.place, images });
    const at = new Date().toISOString();
    this.asking.add(key);
    const before = scene.ask;
    let sent = false;
    try {
      const seen = images ? { images: await this.tools.makeSceneSheets(this.config.settings.analysis.ffmpegPath, { video, dir: path.join(path.dirname(video), `sheets-${scene.id}`) }) } : { video: videoOf(await this.tools.silentVideo(this.config.settings.analysis.ffmpegPath, video)) };
      sent = true;
      this.setAsk(run.id, scene.id, { state: 'sent', at }); // 途中で止まっても、送ったことがわかるように
      const { answer, problem } = readAnswer(await this.makeAi(coach.id, apiKey).ask({ model: coach.model, question, maxOutput: coach.maxOutput, ...seen }), coach);
      const cost = answer.yen === null ? '料金は、使った AI の会社の画面で確かめてください' : `約${answer.yen}円`;
      if (!answer.text) throw new Error(`${problem || 'AI から答えの文がありませんでした'}(${cost})`);
      this.asking.delete(key);
      this.setAsk(run.id, scene.id, { state: 'done', at, ai: coach.id, model: coach.model, ...answer });
      log.info(`AI に理由を聞きました(${cost})`);
      return { ok: true, yen: answer.yen };
    } catch (err) {
      this.asking.delete(key);
      // 断られたとき(番号つきの返事)は料金がかからない。返事がないときは、かかったかもしれない
      const refused = err instanceof HttpError && err.status;
      this.setAsk(run.id, scene.id, !sent ? before : refused ? null : { state: 'unknown', at });
      throw err;
    }
  }
}
