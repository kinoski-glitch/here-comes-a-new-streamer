// 録画から、試合の一覧(だれと・いつ・勝ち負け・MR・体力の動き)を作って残す。
// 負けた場面探しと、配信後の分析の両方が使う。料金はかからず、外には何も送らない。
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { probeVideo, findPlace, readHealth, placeRect, pool, runFfmpeg } from './health.js';
import { attacks, findMatches, findRounds } from './find.js';
import { differences, groupRounds, linkLog } from './group.js';
import { BANDS, FRAME_BYTES } from '../mr/image.js';
import { findTitles, isNamed, kindsOf } from '../mr/title.js';
import { FIRST_DRAWING, readMatchInputs } from './inputs.js';
import { findActions } from './actions.js';
import { readSigns } from './signs.js';
import { readMachine, readMarks } from '../mr/hud.js';
import { Ocr } from '../mr/ocr.js';
import { dayOf } from '../matches.js';
import { createLogger } from '../../util/log.js';

const log = createLogger('試合の一覧');
export const VERSION = 10; // 作り方を変えたら増やす。前の一覧は、その録画を次に使うときに作り直す
const OLDEST = 3; // これより新しい一覧なら、作り直すまでは「共通パターン」で数える(録画を消していても、数えられるように)
const ID = /^[\w-]{1,60}$/;
const HEALTH_END = 0.5; // 進み具合のうち、体力の棒を読み終わる所
const MARKS_END = 0.55;
const SIGNS_END = 0.8;
const FRAMES = 6; // 1つのラウンドから、名前と MR を読むのに使う枚数(1秒に2枚)
const READERS = 3;

// 録画の始まった時刻。Streamlabs のファイル名(2026-12-27 10-21-21.mkv)から。ちがう名前なら null
export function startFromName(file) {
  const m = path.basename(String(file || '')).match(/(\d{4})-(\d\d)-(\d\d)[ _](\d\d)-(\d\d)-(\d\d)/);
  const t = m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : NaN;
  return Number.isNaN(t) ? null : t;
}

// 名前からわからなければ、書き終わった時刻から逆算する
export function recordingStart(file, duration, mtimeMs) {
  return startFromName(file) ?? mtimeMs - duration * 1000;
}

// 録画の from 秒から、名前と MR の帯を続けて何枚か取り出す
async function grabBands(ffmpegPath, file, info, place, from, { signal } = {}) {
  const r = placeRect(place, info);
  const parts = [];
  await runFfmpeg(ffmpegPath, [
    '-ss', String(from), '-t', String(FRAMES / 2 + 0.5), '-i', file, '-map', '0:v:0',
    '-vf', `fps=2,crop=${r.w}:${r.h}:${r.x}:${r.y},scale=1920:1080:flags=bicubic,${BANDS}`,
    '-frames:v', String(FRAMES), '-f', 'rawvideo', '-pix_fmt', 'bgr24', '-',
  ], { signal, onData: (d) => parts.push(d) });
  const all = Buffer.concat(parts);
  return Array.from({ length: Math.floor(all.length / FRAME_BYTES) }, (_, i) => all.subarray(i * FRAME_BYTES, (i + 1) * FRAME_BYTES));
}

const NOTHING = { left: { name: null, mr: {} }, right: { name: null, mr: {} }, later: undefined };

// それぞれのラウンドの、両方の名前と MR。OCR が使えない PC では null
export async function readRoundMarks(ffmpegPath, file, info, place, rounds, { signal, onProgress, makeOcr = () => new Ocr() } = {}) {
  const readers = [];
  try {
    const opened = await Promise.allSettled(Array.from({ length: READERS }, () => makeOcr().open()));
    readers.push(...opened.filter((o) => o.status === 'fulfilled').map((o) => o.value));
    if (!readers.length) {
      log.warn('Windows の OCR が使えないので、キャラと MR は読まずに続けます', opened[0].reason?.message);
      return null;
    }
    const free = [...readers];
    let done = 0;
    return await pool(rounds, readers.length, async (round) => {
      if (!round) return NOTHING;
      const frames = await grabBands(ffmpegPath, file, info, place, round.from + 0.5, { signal });
      const ocr = free.pop();
      try {
        if (!frames.length) return NOTHING;
        const marks = await readMarks(frames, ocr);
        if (round.timed && !round.versus) marks.machine = await readMachine(frames, ocr);
        return marks;
      } finally {
        free.push(ocr);
        onProgress?.(++done / rounds.length);
      }
    });
  } finally {
    for (const r of readers) r.close();
  }
}

// ラウンドの並びと読んだ文字から、試合の一覧を作る。ranked は、ランクマッチが1つでもあったか
export function buildMatches(rows, rounds, marks) {
  const ranked = Boolean(marks) && marks.some((m) => Object.keys(m.left.mr).length || Object.keys(m.right.mr).length);
  const titles = findTitles(rows);
  if (marks) return { ranked, matches: groupRounds(rounds, marks, titles) };
  const list = findMatches(rows);
  const kinds = kindsOf(list, titles);
  return { ranked, matches: list.map((m, i) => ({ kind: kinds[i], me: null, opp: null, mrBefore: null, oppMr: null, mr: null, ...m })) };
}

// 試合の種類。種類を残していなかったころの一覧は、MR の出る試合だけを集めていた。わからないもの(null)は、ランクマッチと同じに扱う
export const isRanked = (match) => match.kind !== 'other' && !isNamed(match.kind) && isHuman(match);
// 練習(CPU 戦・まねもん)ではない、人との対戦
export const isHuman = (match) => !['cpu', 'manemon'].includes(match.kind);

// 試合の、自分の側。ラウンドごとの側がそろっていなければ null
export function sideOfRounds(match) {
  const sides = new Set((match.rounds || []).map((r) => r.side).filter(Boolean));
  return sides.size === 1 ? [...sides][0] : null;
}

// ラウンドを、残す形にする。mine は自分の、foe は相手の、体力が減った所
export const slim = (r) => ({ from: r.from, to: r.to, side: r.me ? 'right' : 'left', lost: r.lost, ko: r.ko, mine: attacks(r, r.me), foe: attacks(r, 1 - r.me) });

// 画面の文字・バーンアウト・入力と、使う人の行動を、自分と相手に分けてラウンドに足す。読めなかったものは null
export function addDetails(round, seen, input) {
  const me = round.side === 'right' ? 1 : 0;
  const out = {
    ...round,
    signs: seen?.signs?.map(({ t, side, kind }) => ({ t, who: side === me ? 'mine' : 'foe', kind })) ?? null,
    burnout: seen ? { mine: seen.burnout[me], foe: seen.burnout[1 - me] } : null,
    foeSeen: Boolean(seen?.impacts), // 相手のインパクトを読めるキャラだったか
    inputs: input?.commands.map((c) => ({ ...c, t: Math.round(c.t * 100) / 100 })) ?? null,
  };
  return { ...out, actions: seen ? findActions(out, input, seen.drive, seen) : null };
}

const usable = (t) => t?.version >= OLDEST && t.version <= VERSION;

export class Timelines {
  // dir が null なら、ファイルに残さず覚えておくだけ
  // controllers は、入力表示の並びの記録(controller-log.js)
  constructor({ config, matches, controllers = null, dir = null, backupDir = null, tools = {} }) {
    Object.assign(this, { config, matches, controllers, dir, backupDir });
    this.tools = { probeVideo, findPlace, readHealth, readRoundMarks, readSigns, readMatchInputs, ...tools };
    this.memory = new Map();
    this.last = Promise.resolve();
  }

  async open(file) {
    const info = await this.tools.probeVideo(this.config.settings.analysis.ffprobePath, file);
    const { size, mtimeMs } = fs.statSync(file);
    const started = recordingStart(file, info.duration, mtimeMs);
    const startedAt = new Date(started).toISOString();
    const id = `${startedAt.replace(/\D/g, '').slice(0, 14)}-${createHash('sha1').update(path.basename(file)).digest('hex').slice(0, 6)}`;
    return { id, file, name: path.basename(file), info, size, started, startedAt, day: dayOf(started) };
  }

  // もう作ってあれば返す。なければ null
  saved(rec) {
    let t = this.memory.get(rec.id);
    if (!t && this.dir && ID.test(rec.id)) {
      try {
        t = JSON.parse(fs.readFileSync(path.join(this.dir, `${rec.id}.json`), 'utf8'));
      } catch {
        t = null; // まだないか、壊れている。どちらも作り直せばよい
      }
    }
    return t?.version === VERSION && t.size === rec.size ? t : null;
  }

  // 読んである録画ぜんぶ。新しい順
  all() {
    let files = [];
    try {
      if (this.dir) files = fs.readdirSync(this.dir).filter((f) => f.endsWith('.json'));
    } catch {
      // まだ1本も読んでいない
    }
    const list = files.map((f) => {
      try {
        return JSON.parse(fs.readFileSync(path.join(this.dir, f), 'utf8'));
      } catch {
        return null;
      }
    });
    return [...list, ...this.memory.values()].filter(usable).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  save(t) {
    if (!this.dir) return void this.memory.set(t.id, t);
    fs.mkdirSync(this.dir, { recursive: true });
    const file = path.join(this.dir, `${t.id}.json`);
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(t));
    fs.renameSync(`${file}.tmp`, file);
  }

  // 一覧だけから、試合を読む(録画のファイルは開かない)。前の作り方の一覧は、記録とは結びつけない
  matchesOf(t) {
    if (t.version !== VERSION) return t.matches;
    return this.withLog({ started: Date.parse(t.startedAt), info: t.info, day: t.day }, t).matches;
  }

  // この録画のあいだの、試合の記録
  logOf(rec) {
    const until = rec.started + rec.info.duration * 1000 + 10 * 60000;
    return [...new Set([rec.day, dayOf(until)])].flatMap((day) => this.matches.load(day))
      .filter((m) => Date.parse(m.time) >= rec.started && Date.parse(m.time) <= until)
      .sort((a, b) => a.time.localeCompare(b.time));
  }

  // 一覧を返す。なければ作る(同時に2つは作らない。同じ録画なら、あとのほうは前のものを使う)
  get(rec, { signal, onProgress } = {}) {
    const work = this.last.then(async () => {
      if (signal?.aborted) throw new Error('中止しました');
      let t = this.saved(rec);
      if (!t) {
        t = await this.build(rec, { signal, onProgress });
        this.save(t);
      }
      return this.withLog(rec, t);
    });
    this.last = work.catch(() => {});
    return work;
  }

  async build(rec, { signal, onProgress = () => {} }) {
    const { ffmpegPath } = this.config.settings.analysis;
    const place = await this.tools.findPlace(ffmpegPath, rec.file, rec.info, { signal });
    const rows = await this.tools.readHealth(ffmpegPath, rec.file, rec.info, place, { signal, onProgress: (r) => onProgress(r * HEALTH_END, '体力の棒を読んでいます') });
    const rounds = findRounds(rows);
    const marks = await this.tools.readRoundMarks(ffmpegPath, rec.file, rec.info, place, rounds, { signal, onProgress: (r) => onProgress(HEALTH_END + r * (MARKS_END - HEALTH_END), 'キャラと MR を読んでいます') });
    if (signal?.aborted) throw new Error('中止しました');
    const { ranked, matches } = buildMatches(rows, rounds, marks);
    const list = matches.map((m) => m.rounds.map(slim));
    const full = await this.details(rec, place, list, matches, { signal, onProgress });
    return {
      version: VERSION, id: rec.id, name: rec.name, size: rec.size, startedAt: rec.startedAt, day: rec.day, place: place.id, info: rec.info, ranked,
      matches: matches.map(({ kind, from, to, me, opp, mrBefore, mr, oppMr, outcome }, i) => ({ kind, from, to, me, opp, mrBefore, mr, oppMr, outcome, rounds: full[i] })),
    };
  }

  // 試合ごとのラウンドの並びに、画面の端の文字・バーンアウトと、録画に映っている使う人の入力・行動を足す。読めなくても、一覧は作る。matches からは、試合ごとのキャラの名前だけを使う
  async details(rec, place, list, matches, { signal, onProgress }) {
    const { analysis } = this.config.settings;
    const artAt = (t) => this.controllers?.at(rec.started + t * 1000) || FIRST_DRAWING; // 録画したときの、入力表示の並び
    const source = { file: rec.file, info: rec.info, place, rounds: list.flat(), fighters: list.flatMap((rounds, i) => rounds.map(() => ({ me: matches[i].me, opp: matches[i].opp }))), artAt };
    const read = async (what, work) => {
      try {
        return await work();
      } catch (err) {
        if (signal?.aborted) throw new Error('中止しました');
        log.warn(`録画から${what}を読めなかったので、なしで続けます`, err.message);
        return null;
      }
    };
    const signs = await read('画面の端の文字', () => this.tools.readSigns(analysis.ffmpegPath, source, { signal, onProgress: (r) => onProgress(MARKS_END + r * (SIGNS_END - MARKS_END), '画面の端の文字を読んでいます') }));
    const inputs = place.id === 'hub' ? await read('入力', () => this.tools.readMatchInputs(analysis.ffmpegPath, source, { signal, onProgress: (r) => onProgress(SIGNS_END + r * (1 - SIGNS_END), '押したボタンを読んでいます') })) : null;
    let n = 0;
    return list.map((rounds) => rounds.map((r) => addDetails(r, signs?.[n], inputs?.[n++])));
  }

  // 試合の記録と結びつけ、画面から読めなかった所だけを記録で埋める。記録のほうがまちがっていれば、記録を直す
  withLog(rec, timeline) {
    // 記録に残っているのはランクマッチだけなので、MR の出ていた録画では、ほかの試合とは結びつけない
    const list = timeline.matches.filter((m) => isHuman(m) && (!timeline.ranked || isRanked(m)));
    const entries = this.logOf(rec);
    const found = new Map(linkLog(list, entries, rec.started).map((entry, i) => [list[i], entry]));
    const linked = timeline.matches.map((m) => found.get(m) || null);
    // 試合の後の MR は、次の試合の前の値から取っている。次との間に記録が余っていたら、録画のほうで試合がぬけていて、値がずれているので使わない
    const spare = entries.filter((e) => !linked.includes(e)).map((e) => (Date.parse(e.time) - rec.started) / 1000);
    const seen = timeline.matches.map((m, i) => {
      const next = list[list.indexOf(m) + 1];
      return linked[i] && next && spare.some((t) => t > m.to && t < next.to) ? { ...m, mr: null } : m;
    });
    const patches = seen.map((m, i) => ({ entry: linked[i], patch: differences(m, linked[i]) })).filter((x) => x.patch);
    if (patches.length) this.correct(patches);
    const matches = seen.map((m, i) => {
      const e = linked[i] || {};
      const right = (mr) => mr !== null && mr !== undefined && (!m.mrBefore || !m.outcome || Math.sign(mr - m.mrBefore) === (m.outcome === 'win' ? 1 : -1));
      return {
        ...m,
        kind: m.kind === undefined || (m.kind === 'other' && Number.isInteger(e.mr)) ? 'ranked' : m.kind, // 画面では MR を読めなかったが、記録にはある
        no: i + 1,
        time: e.time || new Date(rec.started + m.to * 1000).toISOString(),
        outcome: m.outcome ?? e.outcome ?? null,
        me: (e.byHand && e.me) || m.me || e.me || null,
        opp: (e.byHand && e.opp) || m.opp || e.opp || null,
        mrBefore: m.mrBefore ?? e.mrBefore ?? null,
        mr: m.mr ?? (right(e.mr) ? e.mr : null),
        side: sideOfRounds(m) ?? e.side ?? null, // 自分の側。ラウンドごとの「YOU」の側がそろっていなければ、記録の側
      };
    });
    return { ...timeline, matches };
  }

  correct(patches) {
    try {
      const days = Map.groupBy(patches, ({ entry }) => dayOf(entry.time));
      for (const [day, list] of days) {
        this.backup(day);
        for (const { entry, patch } of list) this.matches.edit(day, entry.id, patch, { byHand: false });
      }
      log.info(`試合の記録の読みまちがいを、録画から ${patches.length} 試合直しました`);
    } catch (err) {
      log.warn('試合の記録を直せませんでした', err.message);
    }
  }

  // 直す前の記録を残す
  backup(day) {
    if (!this.backupDir || !this.matches.dir) return;
    fs.mkdirSync(this.backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
    fs.copyFileSync(this.matches.file(day), path.join(this.backupDir, `matches-${day}-${stamp}.json`));
  }
}
