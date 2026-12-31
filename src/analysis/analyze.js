// 配信後の分析。録画 → 試合の一覧(数字は全部ここから)→ 1試合ずつ動画にして AI に見せる → まとめと投稿文。
// AI には、数・キャラ・MR・日付を答えさせない。答えは事実とくらべて、合わないものは使わない。
import fs from 'node:fs';
import path from 'node:path';
import { parseJsonLoose } from './gemini.js';
import { AIS, aiId, aiOf, modelOf, noKey } from './ai.js';
import { EVENT_SHEETS, makeEventSheets, sheetSize } from './sheets.js';
import { DETAILS, clipSeconds, makeMatchClip } from './clip.js';
import { PROMPT_VERSION, buildMatchQuestion, buildSummaryQuestion, clock, matchFacts, matchSchema, summarySchema } from './ask.js';
import { checkMatch, checkSummary } from './check.js';
import { KINDS, countMatch, countRound, dayBefore, findPatterns, findTrend } from './patterns.js';
import { YEN_PER_DOLLAR, checkedOf, costYen, priceOf } from './price.js';
import { PLACES, pool } from '../game/scenes/health.js';
import { VERSION, isHuman, isRanked, startFromName } from '../game/scenes/timeline.js';
import { dayOf, postLines, summarize } from '../game/matches.js';
import { createLogger } from '../util/log.js';
import { HttpError } from '../util/http.js';
import { randomId, truncateForX } from '../util/text.js';

const log = createLogger('分析');
const VIDEO_EXT = new Set(['.mkv', '.mp4', '.mov', '.flv', '.ts', '.webm']);

// 1回の答えの量の見こみ(考える分も入る)と、上限
const MATCH = { input: 2400, output: 3000 };
const SUMMARY = { input: 5000, output: 3000 };
const GUESS_MATCH_SEC = 105; // まだ読んでいない録画の、1試合の長さの見こみ(71試合の平均)
const GUESS_EVENTS = 14; // 同じく、体力が大きく減った所の数
const GUESS_PER_MATCH = 130; // 試合の記録もない録画は、何秒に1試合あるとみるか
const OVER = 1.2; // 見せためやすを、これより超えたら止める
const POST_MAX = 280 - 24; // 引用(URL 23 + 改行)の分を空けておく
const READ_END = 0.35; // 進み具合のうち、試合の一覧ができる所
const AT_ONCE = 2;

export const tokensPerSecond = (detail) => DETAILS[detail].fps * DETAILS[detail].tokens;

// 見せるものの量。動画なら長さ、画像なら枚数(体力が大きく減った所の数)で決まる
const seenTokens = (ai, detail, { seconds, events }) => (ai.sees === 'video' ? seconds * tokensPerSecond(detail) : events * ai.tokensOf(...sheetSize(EVENT_SHEETS[detail])));

// 料金のめやす(円)。seconds と events は、AI に見せる試合の合計。値段がわからないモデルは null
export function estimateYen({ seconds, events = 0, matches }, { model, detail, ai = AIS.gemini }, now = Date.now()) {
  const price = priceOf(model, now);
  if (!price) return null;
  const video = costYen(price, { input: seenTokens(ai, detail, { seconds, events }) });
  const rest = matches * costYen(price, MATCH) + costYen(price, SUMMARY);
  return { yen: Math.ceil(video + rest), videoYen: Math.ceil(video), checked: checkedOf(model), yenPerDollar: YEN_PER_DOLLAR };
}

const readWords = (matches) => {
  const practice = matches.filter((m) => !isHuman(m)).length;
  return practice ? `${matches.length} 試合(うち練習 ${practice})` : `${matches.length} 試合`;
};
const detailOf = (s) => (Object.hasOwn(DETAILS, s.detail) ? s.detail : 'standard');
const pick = (matches, scope) => matches.filter((m) => isHuman(m) && (scope !== 'lost' || m.outcome === 'lose'));

// 試合の一覧から数える。勝敗のわからない試合と、練習(CPU 戦・まねもん)は、数に入れない。
// ランクマッチがあれば、勝敗はランクマッチだけの数にする(投稿の文に使うため)。ほかの試合は others に分ける
export function countStats(list) {
  const all = list.filter(isHuman);
  const ranked = all.filter(isRanked);
  const matches = ranked.length ? ranked : all;
  const rest = ranked.length ? all.filter((m) => !isRanked(m)) : [];
  const others = { total: rest.length, wins: rest.filter((m) => m.outcome === 'win').length, losses: rest.filter((m) => m.outcome === 'lose').length };
  const otherKinds = [...Map.groupBy(rest, (m) => m.kind)].map(([kind, l]) => ({ kind, wins: l.filter((m) => m.outcome === 'win').length, losses: l.filter((m) => m.outcome === 'lose').length }));
  const decided = matches.filter((m) => m.outcome);
  const s = summarize(decided);
  const [only] = s.characters.length === 1 ? s.characters : [];
  return {
    unranked: all.length > 0 && !ranked.length, others, otherKinds, practice: list.length - all.length,
    total: matches.length, wins: s.wins, losses: s.losses, unknown: matches.length - decided.length, winRate: s.winRate,
    byOpponent: s.opponents.map((o) => ({ character: o.name || '不明', total: o.total, wins: o.wins, losses: o.losses })),
    characters: s.characters.map(({ points, ...c }) => c),
    mrStart: only?.start ?? null, mrEnd: only?.end ?? null, mrDelta: only?.delta ?? null,
  };
}

// 投稿文。数字の行はここで作り、AI の文は最後のひとことだけ
export function buildPosts(day, stats, summary, hashtags = '') {
  const lines = postLines(day, stats);
  const tags = hashtags.trim();
  const body = truncateForX([...lines, summary.comment].filter(Boolean).join('\n'), POST_MAX - tags.length * 2 - 1);
  const issues = summary.topIssues.map((t) => `・${t.title}`);
  const opponents = stats.byOpponent.map((o) => `${o.character} ${o.wins}勝${o.losses}敗`).join('、');
  return {
    xPost: [body, tags].filter(Boolean).join('\n'),
    discordPost: [...lines, opponents && `相手: ${opponents}`, summary.summary, issues.length ? `次の課題\n${issues.join('\n')}` : ''].filter(Boolean).join('\n').slice(0, 1500),
  };
}

// 録画から読んだ、その攻撃の事実(画面に出す言葉)
function seenOf(e) {
  const hitter = e.side === 'mine' ? 'foe' : 'mine';
  const has = (kind, who) => e.signs?.some((s) => s.kind === kind && s.who === who);
  return [
    has('punish', hitter) ? 'パニッシュカウンター' : has('counter', hitter) ? 'カウンター' : '',
    has('reversal', e.side) ? `${e.side === 'mine' ? '自分' : '相手'}の切り返しのあと` : '',
    has('stun', e.side) ? 'スタン' : '',
    e.burnout[e.side] ? `${e.side === 'mine' ? '自分' : '相手'}はバーンアウト中` : '',
  ].filter(Boolean);
}

const roundMarks = (m) => m.rounds.map((r) => (r.lost ? '×' : '○')).join('');

function toResult(m, answer) {
  const facts = matchFacts(m, 'standard');
  const events = facts.events.map((e) => ({ no: e.no, side: e.side, round: e.round, at: e.at, label: clock(e.at), before: e.before, after: e.after, how: answer?.how?.[e.no] || '', seen: seenOf(e) }));
  return {
    kind: m.kind, no: m.no, startSec: m.from, endSec: m.to, startLabel: clock(m.from), time: m.time,
    myCharacter: m.me, opponentCharacter: m.opp, result: m.outcome || 'unknown', rounds: roundMarks(m),
    mrBefore: m.mrBefore, mrAfter: m.mr, mrChange: m.mr !== null && m.mrBefore !== null ? m.mr - m.mrBefore : null,
    ai: answer?.state || 'skipped', reason: answer?.reason, notes: answer?.flow || '',
    good: (answer?.good || []).map((g) => ({ ...g, label: clock(g.at) })), issues: (answer?.issues || []).map((g) => ({ ...g, label: clock(g.at) })),
    counts: countMatch(m.rounds),
    events,
  };
}

export class Analyzer {
  constructor({ config, bus, sessions, timelines, dataDir, recordDirs = async () => [], makeAi = (id, key) => AIS[id].make(key), tools = {} }) {
    Object.assign(this, { config, bus, sessions, timelines, recordDirs, makeAi });
    this.tools = { makeMatchClip, makeEventSheets, ...tools };
    this.dir = path.join(dataDir, 'analyses');
    this.workDir = path.join(this.dir, 'work'); // 途中の答え
    this.tmpRoot = path.join(dataDir, 'tmp');
    this.job = null;
    this.stopped = null; // 自動の分析を、送らずに止めた理由(次に始めるまで、パネルに出しておく)
    fs.mkdirSync(this.dir, { recursive: true });
  }

  progress(phase, ratio, message) {
    if (!this.job) return;
    Object.assign(this.job, { phase, ratio, message });
    this.bus.publish('analysis', { jobId: this.job.id, running: true, phase, ratio, message, file: this.job.file });
  }

  // 分析できる録画の一覧(配信の記録にある録画と、配信ソフトの録画フォルダの新しいもの)
  async listRecordings() {
    const seen = new Set();
    const out = [];
    const add = (file, sessionId = null) => {
      if (!file || seen.has(file)) return;
      let st;
      try {
        st = fs.statSync(file);
      } catch {
        return;
      }
      if (!st.isFile()) return;
      seen.add(file);
      out.push({ file, name: path.basename(file), size: st.size, mtime: st.mtime.toISOString(), sessionId });
    };
    for (const s of this.sessions.recent(30)) for (const r of s.recordings || []) add(r, s.id);
    for (const dir of await this.recordDirs()) {
      try {
        for (const f of fs.readdirSync(dir)) if (VIDEO_EXT.has(path.extname(f).toLowerCase())) add(path.join(dir, f));
      } catch {
        // 録画フォルダが読めなくても続ける
      }
    }
    return out.sort((a, b) => b.mtime.localeCompare(a.mtime)).slice(0, 30);
  }

  // 分析してよいファイルか(一覧にあるものだけ。勝手なファイルを読ませない)
  async resolveFile(file) {
    const list = await this.listRecordings();
    const hit = list.find((x) => x.file === file);
    if (!hit) throw new Error('その録画は一覧にありません。一覧から選んでください');
    return hit;
  }

  // ---- 途中の答え ----
  // 同じ録画・同じモデル・同じ細かさなら、前に答えの来た試合は送り直さない
  workFile(id, s) {
    return path.join(this.workDir, `${id}-${s.model.replace(/[^\w.-]/g, '_')}-${detailOf(s)}-${PROMPT_VERSION}.json`);
  }

  loadWork(id, s) {
    try {
      return JSON.parse(fs.readFileSync(this.workFile(id, s), 'utf8'));
    } catch {
      return {};
    }
  }

  saveWork(id, s, work) {
    fs.mkdirSync(this.workDir, { recursive: true });
    const file = this.workFile(id, s);
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(work));
    fs.renameSync(`${file}.tmp`, file);
  }

  // ---- めやす ----
  plan(timeline, s) {
    const work = this.loadWork(timeline.id, s);
    const chosen = pick(timeline.matches, s.scope);
    const send = chosen.filter((m) => !work[m.no]);
    const eventsOf = (m) => (aiOf(s).sees === 'images' ? matchFacts(m, detailOf(s)).events.length : 0);
    return { work, chosen, send, events: send.reduce((sum, m) => sum + eventsOf(m), 0), seconds: send.reduce((sum, m) => sum + clipSeconds(m.rounds, DETAILS[detailOf(s)].fps), 0) };
  }

  // 設定に、いま選んでいる会社のモデルを入れたもの
  get settings() {
    const s = this.config.settings.analysis;
    return { ...s, ai: aiId(s), model: modelOf(s) };
  }

  async estimate(file) {
    const hit = await this.resolveFile(file);
    const s = this.settings;
    const rec = await this.timelines.open(hit.file);
    const saved = this.timelines.saved(rec);
    const out = { durationSec: rec.info.duration, recordedAt: rec.startedAt, ai: s.ai, sees: aiOf(s).sees, model: s.model, scope: s.scope, detail: detailOf(s), read: Boolean(saved) };
    if (saved) {
      const p = this.plan(await this.timelines.get(rec), s);
      Object.assign(out, { total: saved.matches.filter(isHuman).length, send: p.send.length, kept: p.chosen.length - p.send.length, seconds: p.seconds, events: p.events });
    } else {
      const known = this.timelines.logOf(rec);
      const total = known.length || Math.max(1, Math.round(rec.info.duration / GUESS_PER_MATCH));
      const send = s.scope === 'lost' ? (known.length ? known.filter((m) => m.outcome === 'lose').length : Math.ceil(total / 2)) : total;
      Object.assign(out, { total, send, kept: 0, seconds: send * GUESS_MATCH_SEC, events: send * GUESS_EVENTS });
    }
    return { ...out, price: estimateYen({ seconds: out.seconds, events: out.events, matches: out.send }, { model: s.model, detail: out.detail, ai: aiOf(s) }) };
  }

  // ---- 分析 ----
  // maxYen: 使う人に見せためやす。録画を読んでみて、これより2割以上高くなるときは、送らずに止める
  // limitYen: 確かめずに送るとき(自動の分析)の上限。これを超える分は送らない
  // readOnly: 録画を試合に分けて数えるだけ。AI には何も送らない
  start({ file, sessionId = null, maxYen = null, limitYen = null, readOnly = false }) {
    if (this.job) throw new Error('いま別の分析をしています');
    if (this.bus.state.streaming || this.bus.state.recording) throw new Error('配信か録画をしているあいだは、重くなるので始められません');
    const ai = aiOf(this.settings);
    const apiKey = this.config.getSecret(ai.secret);
    if (!apiKey && !readOnly) throw new Error(noKey(ai));
    const ctrl = new AbortController();
    const id = `${new Date().toISOString().slice(0, 10)}-${randomId(5)}`;
    this.job = { id, file, ctrl, phase: 'start', ratio: 0, message: '準備中' };
    this.stopped = null;
    this.finished = this.run({ id, file, sessionId, apiKey, maxYen, limitYen, readOnly, signal: ctrl.signal })
      .then((result) => {
        if (readOnly) return void this.bus.publish('analysis', { jobId: id, running: false, done: true, message: `${readWords(result.matches)}を読みました(AI には何も送っていません)` });
        this.bus.publish('analysis', { jobId: id, running: false, done: true, resultId: result.id, message: '分析が終わりました' });
        log.info(`分析が終わりました${result.yen === null ? '' : `(約${result.yen}円)`}`);
      })
      .catch((err) => {
        if (limitYen !== null) this.stopped = err.message;
        this.bus.publish('analysis', { jobId: id, running: false, error: err.message, message: err.message });
        if (!ctrl.signal.aborted) log.error('分析できませんでした', err);
      })
      .finally(() => {
        this.job = null;
      });
    return { jobId: id };
  }

  cancel() {
    if (!this.job) return { ok: false };
    this.job.ctrl.abort();
    this.progress(this.job.phase, this.job.ratio, 'やめています(送った試合の答えを待っています)');
    return { ok: true };
  }

  async run({ id, file, sessionId, apiKey, maxYen, limitYen, readOnly, signal }) {
    const s = this.settings;
    const ai = aiOf(s);
    const detail = detailOf(s);
    const price = priceOf(s.model);
    const hit = await this.resolveFile(file);
    const session = (sessionId && this.sessions.get(sessionId)) || (hit.sessionId && this.sessions.get(hit.sessionId)) || null;
    this.progress('read', 0, '録画を調べています');
    const rec = await this.timelines.open(hit.file);
    let shown = 0;
    const timeline = await this.timelines.get(rec, {
      signal,
      onProgress: (r, message) => {
        if (r - shown < 0.01) return;
        shown = r;
        this.progress('read', readOnly ? r : r * READ_END, message);
      },
    });
    if (!timeline.matches.length) throw new Error('この録画からは、対戦が見つかりませんでした');
    if (readOnly) return timeline;
    if (!timeline.matches.some(isHuman)) throw new Error('この録画には、練習(CPU 戦・まねもん)しかありませんでした。AI には何も送っていません');
    const client = this.makeAi(s.ai, apiKey);
    const place = PLACES.find((p) => p.id === timeline.place);
    const { work, chosen, send, seconds, events } = this.plan(timeline, s);
    const before = estimateYen({ seconds, events, matches: send.length }, { model: s.model, detail, ai });
    if (maxYen !== null && before && before.yen > maxYen * OVER) throw new Error(`録画を読んでみたら、料金のめやすが 約${before.yen}円 に増えました(見せためやすは 約${maxYen}円)。まだ何も送っていません。よければ、もう一度「分析を始める」を押してください`);
    if (limitYen !== null && !before) throw new Error(`自動の分析を止めました。${s.model} の料金がわからないので、まだ何も送っていません`);
    if (limitYen !== null && before.yen > limitYen) throw new Error(`自動の分析を止めました。料金のめやすが 約${before.yen}円 で、決めた上限(${limitYen}円)を超えるためです。まだ何も送っていません。送るときは「分析を始める」を押してください`);

    const usage = { inputTokens: 0, outputTokens: 0 };
    let yen = 0;
    // 上限があるときは、答えがいちばん長かったときの料金で足りるかを、送る前に見る。
    // 失敗した分は、料金がかかったかわからないので、かかったとみなして waiting に残す
    let waiting = 0;
    const mostYen = (m, facts) => costYen(price, { input: seenTokens(ai, detail, { seconds: clipSeconds(m.rounds, DETAILS[detail].fps), events: facts.events.length }) + MATCH.input, output: ai.maxOutput });
    const overLimit = (next) => limitYen !== null && yen + waiting + next + costYen(price, { input: SUMMARY.input, output: ai.maxOutput }) > limitYen;
    const ask = async (request) => {
      const out = await client.ask({ model: s.model, maxOutput: ai.maxOutput, ...request });
      usage.inputTokens += out.input;
      usage.outputTokens += out.output;
      const cost = price ? costYen(price, { input: out.input, output: out.output }) : 0;
      yen += cost;
      if (out.problem) throw new Error(out.problem);
      return { ...out, yen: cost };
    };

    const tmp = path.join(this.tmpRoot, `analysis-${id}`);
    fs.mkdirSync(tmp, { recursive: true });
    const failed = new Map();
    let firstError = null;
    let halted = null; // 残りを送るのをやめた理由
    let done = 0;
    try {
      await pool(send, AT_ONCE, async (m) => {
        if (signal.aborted || halted) return void failed.set(m.no, halted || '中止しました');
        const output = path.join(tmp, `${m.no}.mp4`);
        const label = `${m.no}試合目${m.opp ? `(${m.opp})` : ''}`;
        const tell = (message) => this.progress('ask', READ_END + (done / send.length) * (0.95 - READ_END), `${message}(${done}/${send.length} 試合ずみ)`);
        try {
          tell(`${label}を動画にしています`);
          const source = { file: hit.file, place, info: rec.info, rounds: m.rounds, detail, output };
          await this.tools.makeMatchClip(s.ffmpegPath, source, { signal });
          const facts = matchFacts(m, detail);
          const { fps, resolution } = DETAILS[detail];
          const seen = ai.sees === 'video'
            ? { video: { data: fs.readFileSync(output), fps, resolution } }
            : { images: await this.tools.makeEventSheets(s.ffmpegPath, { clip: output, events: facts.events, detail, dir: tmp }, { signal }) };
          if (signal.aborted) throw new Error('中止しました');
          const most = limitYen === null ? 0 : mostYen(m, facts);
          if (overLimit(most)) {
            halted ??= `自動の分析の上限(${limitYen}円)に届きそうなので、残りを送りませんでした`;
            throw new Error(halted);
          }
          waiting += most;
          tell(`${label}を AI が見ています`);
          const out = await ask({ question: buildMatchQuestion(facts, { place: timeline.place, detail, sheets: ai.sees === 'images' ? EVENT_SHEETS[detail] : null }), schema: matchSchema(facts), ...seen });
          waiting -= most;
          const answer = checkMatch(parseJsonLoose(out.text), facts);
          if (answer.dropped.length) log.info(`${label}: 事実と合わない答えを ${answer.dropped.length} 個使いませんでした(${answer.dropped.join('、')})`);
          work[m.no] = { state: 'done', ...answer, yen: Math.round(out.yen * 100) / 100 };
          this.saveWork(timeline.id, s, work);
        } catch (err) {
          failed.set(m.no, err.message);
          firstError ??= err;
          if (!signal.aborted) log.warn(`${label}の答えがありませんでした`, err.message);
          // 断られたときと、続けて失敗したときは、残りも同じなので送らない
          if ((err instanceof HttpError && err.status >= 400 && err.status < 500) || failed.size >= 3) halted ??= err.message;
        } finally {
          fs.rmSync(output, { force: true });
          done++;
        }
        if (before && yen > before.yen * 1.5) halted ??= 'めやすより料金がかかりそうなので、残りを送るのをやめました';
      });
      if (signal.aborted) throw new Error(Object.keys(work).length ? '中止しました。答えの来た試合は残してあるので、もう一度始めると続きからになります' : '中止しました');
      if (send.length && failed.size === send.length && !Object.keys(work).length) throw firstError;

      const answerOf = (m) => (chosen.includes(m) ? work[m.no] || { state: 'none', reason: failed.get(m.no) || halted } : null);
      const matches = timeline.matches.map((m) => toResult(m, answerOf(m)));
      const stats = countStats(timeline.matches);
      const answered = matches.filter((m) => m.ai === 'done' && (m.notes || m.good.length || m.issues.length));

      this.progress('summary', 0.95, 'まとめを作っています');
      let summary = { headline: '', summary: '', comment: '', topIssues: [], goodPoints: [], dropped: [] };
      if (answered.length) {
        try {
          const numbers = answered.map((m) => m.no);
          const out = await ask({ question: buildSummaryQuestion(answered), schema: summarySchema(numbers) });
          summary = checkSummary(parseJsonLoose(out.text), { characters: [...new Set(answered.flatMap((m) => [m.myCharacter, m.opponentCharacter]))].filter(Boolean), numbers, score: stats });
          if (summary.dropped.length) log.info(`まとめ: 事実と合わない答えを ${summary.dropped.length} 個使いませんでした(${summary.dropped.join('、')})`);
        } catch (err) {
          log.warn('まとめを作れなかったので、試合ごとの答えだけを残します', err.message);
        }
      }
      const { dropped, ...words } = summary;
      const result = {
        version: 2,
        id,
        createdAt: new Date().toISOString(),
        recordedAt: rec.startedAt,
        day: timeline.day,
        file: hit.file,
        sessionId: session?.id || null,
        sessionStartedAt: session?.startedAt || null,
        game: 'ストリートファイター6',
        ai: s.ai,
        model: s.model,
        detail,
        scope: s.scope,
        durationSec: rec.info.duration,
        usage,
        yen: price ? Math.round(yen * 10) / 10 : null, // 有料枠のときの料金(今回送った分)
        dropped: dropped.length + chosen.reduce((sum, m) => sum + (work[m.no]?.dropped?.length || 0), 0),
        failed: failed.size,
        failedReason: failed.size ? halted || firstError?.message || '' : '',
        stats,
        matches,
        summary: { ...words, goodPoints: words.goodPoints.map((g) => g.text), headline: words.headline || `${stats.wins}勝${stats.losses}敗`, ...buildPosts(timeline.day, stats, words, s.hashtags || '') },
      };
      fs.writeFileSync(path.join(this.dir, `${id}.json`), JSON.stringify(result, null, 2));
      if (!failed.size) fs.rmSync(this.workFile(timeline.id, s), { force: true }); // 全部そろったので、次は初めから聞ける
      if (session) this.sessions.update(session.id, { analysisId: id });
      return result;
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  // ---- 勝ちと負けの共通パターン ----
  // 読んである録画ぜんぶ(id があれば、その録画だけ。days があれば、今日までのその日数だけ)を数える。
  // kind: KINDS のどれか(人との対戦は human、練習は practice)。
  // by: match(試合の勝ち負けで分ける)か round(ラウンドで分ける)。step は、移り変わりの区切り
  patterns({ id = null, days = null, by = 'match', kind = 'ranked', step, now = Date.now() } = {}) {
    const all = this.timelines.all();
    const since = days ? dayBefore(dayOf(now), days - 1) : '';
    const inRange = all.filter((t) => !id || t.id === id)
      .flatMap((t) => t.matches.map((m) => ({ ...m, time: Date.parse(t.startedAt) + m.from * 1000, recording: t.id })))
      .filter((m) => dayOf(m.time) >= since);
    const matches = inRange.filter(KINDS[kind]);
    const counts = new Map(matches.map((m) => [m, m.rounds.map(countRound)]));
    const wonMatch = (m) => (m.outcome ? m.outcome === 'win' : null);
    const units = by === 'round'
      ? matches.flatMap((m) => m.rounds.map((r, i) => ({ won: !r.lost, counts: [counts.get(m)[i]] })))
      : matches.map((m) => ({ won: wonMatch(m), counts: counts.get(m) }));
    const size = (won) => units.filter((u) => u.won === won).length;
    return {
      // acted: 使う人の行動まで数えてあるか。前の作り方の一覧(もう一度読めば足せる)と、入力表示のない録画は false
      recordings: all.map((t) => ({ id: t.id, name: t.name, startedAt: t.startedAt, matches: t.matches.length, used: matches.some((m) => m.recording === t.id), old: t.version !== VERSION, acted: t.matches.some((m) => m.rounds.some((r) => r.actions && r.inputs)) })),
      by, kind, hidden: inRange.length - matches.length, won: size(true), lost: size(false), rows: findPatterns(units),
      trend: findTrend(matches.map((m) => ({ time: m.time, counts: counts.get(m) })), step),
    };
  }

  // 前の作り方の結果には録画した日がないので、ファイルの名前から出す
  recordedAt(r) {
    const t = r.recordedAt || r.sessionStartedAt || startFromName(r.file) || r.createdAt;
    return new Date(t).toISOString();
  }

  listResults() {
    let files = [];
    try {
      files = fs.readdirSync(this.dir).filter((f) => f.endsWith('.json'));
    } catch {
      return [];
    }
    return files
      .map((f) => {
        try {
          const r = JSON.parse(fs.readFileSync(path.join(this.dir, f), 'utf8'));
          return { id: r.id, createdAt: r.createdAt, recordedAt: this.recordedAt(r), old: !r.version, file: path.basename(r.file || ''), stats: { wins: r.stats?.wins, losses: r.stats?.losses, total: r.stats?.total }, headline: r.summary?.headline || '' };
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  getResult(id) {
    if (!/^[\w-]+$/.test(String(id))) throw new Error('分析結果の名前が正しくありません');
    try {
      const r = JSON.parse(fs.readFileSync(path.join(this.dir, `${id}.json`), 'utf8'));
      return { ...r, recordedAt: this.recordedAt(r) };
    } catch {
      throw new Error('分析結果が見つかりません');
    }
  }

  saveEdits(id, { xPost, discordPost }) {
    const r = this.getResult(id);
    if (typeof xPost === 'string') r.summary.xPost = xPost.slice(0, 1000);
    if (typeof discordPost === 'string') r.summary.discordPost = discordPost.slice(0, 2000);
    fs.writeFileSync(path.join(this.dir, `${id}.json`), JSON.stringify(r, null, 2));
    return r;
  }

  recordPosted(id, info) {
    const r = this.getResult(id);
    r.posted = [...(r.posted || []), { ...info, at: new Date().toISOString() }];
    fs.writeFileSync(path.join(this.dir, `${id}.json`), JSON.stringify(r, null, 2));
    return r;
  }
}
