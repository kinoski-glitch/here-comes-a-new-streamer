// 配信後の分析: 料金、答えの検査、にせの Gemini に1試合ずつ送って結果をまとめるまで
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Config } from '../src/config.js';
import { Bus } from '../src/bus.js';
import { Sessions } from '../src/stream/sessions.js';
import { MatchLog } from '../src/game/matches.js';
import { Timelines } from '../src/game/scenes/timeline.js';
import { PLACES, probeVideo } from '../src/game/scenes/health.js';
import { Analyzer, buildPosts, countStats, estimateYen } from '../src/analysis/analyze.js';
import { makeMatchClip, planClip } from '../src/analysis/clip.js';
import { buildMatchQuestion, matchFacts, matchSchema } from '../src/analysis/ask.js';
import { checkMatch, checkSummary, problem } from '../src/analysis/check.js';
import { costYen, priceOf } from '../src/analysis/price.js';
import { fakeAi } from './helpers/fake-ai.js';
import { xWeightedLength } from '../src/util/text.js';
import { fakeFetch } from './helpers/fake-http.js';
import { GONE, lose, makeRows, win } from './helpers/rows.js';

process.env.HUB_QUIET = '1';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-ana-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const URL_ASK = 'https://generativelanguage.googleapis.com/v1beta/interactions';

test('料金: 円のめやす、値段の切りかわり、わからないモデル', () => {
  const at = Date.parse('2026-12-27T12:00:00+09:00');
  const work = { seconds: 1000, matches: 10 };
  const e = estimateYen(work, { model: 'gemini-4-neon', detail: 'standard' }, at);
  // 動画: 1000秒 × 350 = 35万 × 3ドル。答え: 1試合 (2400×3 + 3000×15)、まとめ (5000×3 + 3000×15)
  assert.deepEqual([e.videoYen, e.yen, e.checked], [168, 262, '2026-12-27']);
  assert.equal(estimateYen(work, { model: 'gemini-4-neon', detail: 'high' }, at).videoYen, 504, '「細かい」は、動画の分が3倍');
  assert.equal(estimateYen(work, { model: 'gemini-flash-latest', detail: 'standard' }, at), null);
  assert.equal(priceOf('constructor'), null);
  // 2027年1月1日に値段が2倍になる
  assert.equal(priceOf('models/gemini-3.8-flash', at).in, 0.75);
  assert.equal(priceOf('gemini-3.8-flash', Date.parse('2027-01-01T00:00:00+09:00')).in, 1.5);
  // 1回の量が多いと高くなるモデルと、音声だけ高いモデル
  const pro = priceOf('gemini-3.1-pro-preview', at);
  assert.equal(costYen(pro, { input: 200000 }), 64);
  assert.equal(costYen(pro, { input: 250000 }), 160);
  assert.equal(costYen(priceOf('gemini-3.1-flash-lite', at), { input: 1e6, audio: 500000 }), 60);
});

test('答えの検査: いないキャラ・ちがう勝敗・時刻・URL・決めつけは使わない', () => {
  const allowed = ['リリー', '舞'];
  for (const [t, why] of [
    ['リリーの対空が安定', null], ['舞の扇子に当たった', null], ['', '空'], ['キンバリーに走られた', 'いないキャラ(キンバリー)'], ['JPの設置', 'いないキャラ(JP)'],
    ['ケンカのような展開', null], ['0:12 に投げられた', '時刻'], ['3試合とも負けた', '数字'], ['MR 1500 に届いた', '数字'], ['くわしくは https://example.com', 'URL'], ['ガードすべきだった', '決めつけ'], ['無敵のある技で返された', '映像でわからないこと'],
  ]) assert.equal(problem(t, { allowed }), why, t);
  assert.equal(problem('相手の振る舞いを見て、舞台の端で舞い上がった', { allowed: [] }), null);
  assert.equal(problem('舞に跳ばれた', { allowed: [] }), 'いないキャラ(舞)');
  assert.equal(problem('1勝8敗でした', { score: { wins: 1, losses: 8 } }), null);
  assert.equal(problem('1勝4敗でした', { score: { wins: 1, losses: 8 } }), '勝敗の数');
  assert.equal(problem('1勝4敗でした'), '勝敗の数');
});

const hit = (from, before, after) => ({ from, to: from + 1, before, after, lost: before - after });
const withInputs = (m, inputs) => ({ ...m, rounds: m.rounds.map((r, i) => ({ ...r, inputs: inputs[i] })) });
const twoRounds = {
  no: 1, me: 'リリー', opp: 'ケン', outcome: 'lose', mrBefore: 1500, mr: 1492,
  rounds: [
    { from: 100, to: 130, side: 'left', lost: true, ko: true, mine: [hit(105, 1, 0.9), hit(110, 0.9, 0.5), hit(115, 0.5, 0.48), hit(120, 0.48, 0.2), hit(129, 0.2, 0)], foe: [hit(112, 1, 0.7)] },
    { from: 140, to: 160.5, side: 'left', lost: true, ko: true, mine: [hit(150, 1, 0)], foe: [] },
  ],
};

test('事実の渡し方: 動画の中の時刻に直し、番号で答えさせる', () => {
  assert.deepEqual(planClip(twoRounds.rounds, 5), [{ from: 100, length: 31, at: 0 }, { from: 140, length: 21.6, at: 31 }]);
  const f = matchFacts(twoRounds, 'standard');
  assert.deepEqual(f.events.map((e) => [e.no, e.side, e.at, e.video, e.before, e.after]), [
    [1, 'mine', 105, 5, 100, 90], [2, 'mine', 110, 10, 90, 50], [3, 'foe', 112, 12, 100, 70], [4, 'mine', 120, 20, 48, 20], [5, 'mine', 129, 29, 20, 0], [6, 'mine', 150, 41, 100, 0],
  ], '小さい減りは省く');
  const q = buildMatchQuestion(f, { place: 'hub', detail: 'standard' });
  assert.match(q, /リリーで、画面の左側.*相手はケン/);
  assert.match(q, /試合の結果: 負け/);
  assert.match(q, /6番 0:41〜0:42 リリー\(教える人\)の体力が 100%→0%/);
  assert.doesNotMatch(q, /1500|1492|null|undefined/);
  assert.doesNotMatch(buildMatchQuestion({ ...f, opp: null }, { place: 'full', detail: 'high' }), /null|undefined|直前の入力/);
  const schema = matchSchema(f);
  assert.deepEqual([schema.properties.good.items.properties.no.enum, schema.properties.issues.items.properties.no.enum], [[3], [1, 2, 4, 5, 6]]);
  const alone = matchSchema({ ...f, events: f.events.filter((e) => e.side === 'mine') });
  assert.equal(alone.properties.good, undefined, '相手の体力が減っていなければ、良かった点は聞かない');
  assert.ok(!alone.required.includes('good'));
});

test('1試合の答え: 番号のちがうもの、事実と合わないものだけを捨てる', () => {
  const press = (t, text, ...keys) => ({ t, text, keys, jump: false });
  const f = matchFacts(withInputs(twoRounds, [[press(108, '中K', 'MK'), press(111, 'しゃがみ中P', 'MP'), press(111.2, 'しゃがみ中P', 'MP')], null]), 'standard');
  const q = buildMatchQuestion(f, { place: 'hub', detail: 'standard' });
  assert.match(q, /3番 .*100%→70%。リリーの直前の入力: 1\.0秒前 しゃがみ中Pを2回\n/, '当たる直前に押したものだけ');
  assert.match(q, /4番 .*直前の入力: なし\n/);
  assert.doesNotMatch(q, /6番 .*直前の入力/, '入力の読めなかったラウンドには、何も書かない');
  assert.match(q, /リリーの動き: /);
  const back = '→+ドライブインパクトの入力(ガード中や起き上がりなら、切り返しの「ドライブリバーサル」)';
  const old = matchFacts(withInputs(twoRounds, [[press(106, '中K', 'MK'), press(106.5, back, 'DI'), press(107, '↓↘→↓↘→+弱P', 'LP'), press(108, 'しゃがみ中P', 'MP')], null]), 'standard').events;
  assert.deepEqual(old.find((e) => e.no === 2).inputs.map((c) => c.text), [back, '↓↘→↓↘→+弱P', 'しゃがみ中P'], '切り返しの技だけは、5秒前から渡す');
  assert.deepEqual(old.find((e) => e.no === 3).inputs, [], '相手に当てた所では、直前のものだけ');
  const a = checkMatch({
    flow: '端で守る時間が長かった',
    events: [{ no: 1, how: 'ケンの飛び込み' }, { no: 2, how: '続き' }, { no: 3, how: 'ドライブインパクト' }, { no: 4, how: 'わからない' }, { no: 9, how: 'なぞの攻撃' }, { no: 5, how: 'ルークの打撃' }],
    good: [{ no: 1, text: '自分が減った所を指している' }, { no: 3, text: '対空で落とせた' }],
    issues: [{ no: 2, title: '続き', text: 'きっかけではない', option: '' }, { no: 6, title: '起き上がり', text: '投げを通された', option: '後ろに跳ぶ。ただし打撃には負ける' }, { no: 99, title: 'x', text: 'y', option: '' }],
  }, f);
  assert.deepEqual(a.how, { 1: 'ケンの飛び込み' });
  assert.deepEqual(a.good, [{ no: 3, at: 112, text: '対空で落とせた' }]);
  assert.deepEqual(a.issues.map((i) => [i.at, i.title]), [[150, '起き上がり']]);
  assert.deepEqual(a.dropped, ['できごと: 入力とちがう', 'できごと: いないキャラ(ルーク)', '良かった点: 番号', '課題: 番号', '課題: 番号']);
  const di = { ...f, events: f.events.map((e) => (e.no === 3 ? { ...e, inputs: [{ ago: 0.5, text: '', keys: ['DI'] }] } : e)) };
  assert.deepEqual(checkMatch({ events: [{ no: 3, how: 'ドライブインパクト' }] }, di).how, { 3: 'ドライブインパクト' }, '押していれば使う');
  assert.deepEqual([checkMatch(null, f).flow, checkMatch({ good: 'x', issues: {} }, f).issues], ['', []]);
});

test('入力で決まる技: AI の答えより入力を使う。見出しの「無敵」は消すだけ', () => {
  const press = (t, text, jump = false) => ({ t, text, keys: jump ? [] : ['MK'], jump });
  const facts = (...c) => matchFacts(withInputs(twoRounds, [c, null]), 'standard');
  const f = facts(press(111, '↗(ジャンプの入力)', true), press(111.7, '↓↙←+中K'));
  assert.match(buildMatchQuestion(f, { place: 'hub', detail: 'standard' }), /3番 .*↓↙←\+中K\(当たったのはリリーの突進技\)\n/);
  const a = checkMatch({ flow: '流れ', events: [{ no: 3, how: 'リリーのジャンプ攻撃' }], good: [{ no: 3, text: 'ジャンプ攻撃がよく通った' }, { no: 3, text: '突進技で近づけた' }], issues: [{ no: 1, title: '無敵の技を食らう', text: '返された', option: '' }] }, f);
  assert.deepEqual([a.how, a.good.map((g) => g.text), a.issues[0].title, a.dropped], [{ 3: 'リリーの突進技' }, ['突進技で近づけた'], '技を食らう', ['良かった点: 入力とちがう']]);
  assert.equal(facts(press(111, '↓↙←+中K')).events[2].move, null, '古い入力では決めない');
  assert.equal(facts(press(111.6, '↓↙←+中K'), press(111.9, 'しゃがみ中K')).events[2].move, null, 'そのあと別のボタンを押している');
  assert.equal(matchFacts({ ...withInputs(twoRounds, [[press(111.7, '↓↙←+中K')], null]), me: 'ケン' }, 'standard').events[2].move, null);
});

test('倒れた時刻: 体力がなくなってから K.O. まで長くあいたときだけ書く', () => {
  const [one, two] = twoRounds.rounds;
  const q = (to) => buildMatchQuestion(matchFacts({ ...twoRounds, rounds: [one, { ...two, to }] }, 'standard'), { place: 'hub', detail: 'standard' });
  assert.match(q(153), /6番 .*100%→0%\(倒れて「K\.O\.」が出たのは 0:44。/);
  assert.doesNotMatch(q(152), /K\.O\./);
});

test('まとめ: 本当にある試合の番号だけ。投稿文の数字はコードで作り、長さを守る', () => {
  const s = checkSummary({
    headline: '1勝4敗の日', summary: 'ルークに苦しんだ', comment: '次は対空から！',
    topIssues: [{ title: '投げ対策', why: '端で投げられた', practice: '投げ抜け練習', matches: [2, 2, 1, 7] }, { title: '根拠なし', why: 'a', practice: 'b', matches: [7] }],
    goodPoints: [{ text: '対空', matches: [1] }],
  }, { characters: ['リリー', 'ケン'], numbers: [1, 2], score: { wins: 1, losses: 8 } });
  assert.deepEqual([s.headline, s.summary, s.comment], ['', '', '次は対空から！']);
  assert.deepEqual(s.topIssues.map((t) => [t.title, t.matches]), [['投げ対策', [1, 2]]]);
  const stats = { total: 9, wins: 1, losses: 8, winRate: 11, byOpponent: [{ character: 'ケン', wins: 1, losses: 8 }], characters: [{ name: 'リリー', start: 1478, end: 1427, delta: -51 }] };
  const p = buildPosts('2026-12-27', stats, s, '#スト6');
  assert.equal(p.xPost, '12/27 のスト6ランクマッチ\n1勝8敗(勝率11%)\nリリー MR 1478 → 1427(-51)\n次は対空から！\n#スト6');
  assert.match(p.discordPost, /相手: ケン 1勝8敗\n次の課題\n・投げ対策/);
  const long = buildPosts('2026-12-27', stats, { ...s, comment: 'あ'.repeat(200) }, '#スト6').xPost;
  assert.ok(xWeightedLength(long) <= 256 && long.endsWith('#スト6'), long);
});

// 3試合(負け・勝ち・負け)の録画と、にせの Gemini
function setup(name, { http = fakeFetch(), reads = {}, settings = {} } = {}) {
  const dir = path.join(tmp, name);
  const config = new Config(dir).load();
  config.update({ analysis: { model: 'gemini-4-neon', hashtags: '#スト6', ...settings } });
  config.setSecret('geminiApiKey', 'secret-key');
  const bus = new Bus();
  const sessions = new Sessions(dir);
  const file = path.join(dir, '2026-01-02 10-20-30.mkv');
  fs.writeFileSync(file, 'video');
  const s = sessions.start({ game: { name: 'スト6' } });
  sessions.addRecording(file, s.id);
  sessions.end();
  const mark = (mr, opp) => ({ left: { name: 'リリー', mr: { [mr]: 4 } }, right: { name: opp, mr: { [mr + 7]: 4 } } });
  const matches = new MatchLog({ dir: path.join(dir, 'matches') });
  const timelines = new Timelines({ config, matches, dir: path.join(dir, 'timelines'), tools: {
    probeVideo: async () => ({ width: 1920, height: 1080, duration: 200 }),
    findPlace: async () => PLACES[0],
    readHealth: async () => makeRows([GONE, ...lose, ...lose, ...win, ...win, ...lose, ...lose]),
    readRoundMarks: async () => [mark(1500, 'ケン'), mark(1500, 'ケン'), mark(1492, 'JP'), mark(1492, 'JP'), mark(1500, 'ルーク'), mark(1500, 'ルーク')],
    readSigns: async (_, { rounds }) => rounds.map((r) => ({ signs: [{ t: r.from + 10, side: 1, kind: 'punish' }], burnout: [[[r.from + 8, r.to]], []] })),
    readMatchInputs: async () => null,
    ...reads,
  } });
  const state = { clips: 0 };
  const make = () => new Analyzer({ config, bus, sessions, timelines, dataDir: dir, makeAi: fakeAi(http), tools: { makeEventSheets: async (_, { events }) => events.map((e) => ({ label: `${e.no}番`, jpeg: Buffer.from(`sheet${e.no}`) })), makeMatchClip: async (_, { output }) => {
    state.clips++;
    fs.writeFileSync(output, 'clip');
  } } });
  const events = [];
  bus.on('analysis', (e) => events.push(e));
  return { dir, config, bus, sessions, session: s, file, matches, http, state, events, make, analyzer: make(), done: () => events.findLast((e) => e.done || e.error) };
}
const reply = (obj, usage = { total_input_tokens: 1000, total_output_tokens: 100, total_thought_tokens: 100 }) => ({ json: { status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: JSON.stringify(obj) }] }], usage } });
const isSummary = (call) => !call.json.input.some((i) => i.type === 'video');
const good = (call) => (isSummary(call)
  ? reply({ headline: '投げに苦しんだ日', summary: '端で投げられる場面が多かった', comment: '次もがんばる！', topIssues: [{ title: '投げ対策', why: '端', practice: '投げ抜け', matches: [1, 3] }], goodPoints: [{ text: '対空', matches: [2] }] })
  : reply({ flow: '端で守る展開', events: [], good: [], issues: [{ no: call.json.response_format.schema.properties.issues.items.properties.no.enum[0], title: '投げ', text: '投げられた', option: '跳ぶ。ただし打撃には負ける' }] }));

test('分析の通し: 1試合ずつ送り、数字・相手・日付は録画と記録から。結果と投稿文を残す', async () => {
  const t = setup('full');
  t.http.route('POST', URL_ASK, good);
  await assert.rejects(t.analyzer.estimate(path.join(t.dir, 'other.mkv')), /一覧にありません/, '一覧にないファイルは読ませない');
  const guess = await t.analyzer.estimate(t.file);
  assert.deepEqual([guess.read, guess.send > 0, guess.price.yen > 0], [false, true, true]);
  t.analyzer.start({ file: t.file, maxYen: 1000 });
  assert.throws(() => t.analyzer.start({ file: t.file }), /別の分析/);
  await t.analyzer.finished;
  assert.equal(t.done().error, undefined);
  assert.equal(t.analyzer.job, null);
  const r = t.analyzer.getResult(t.done().resultId);
  assert.deepEqual([r.stats.total, r.stats.wins, r.stats.losses, r.stats.mrStart], [3, 1, 2, 1500]);
  assert.deepEqual(r.matches.map((m) => [m.opponentCharacter, m.result, m.rounds, m.mrAfter, m.ai]), [['ケン', 'lose', '××', 1492, 'done'], ['JP', 'win', '○○', 1500, 'done'], ['ルーク', 'lose', '××', null, 'done']]);
  assert.equal(r.matches[0].issues[0].at, r.matches[0].events.find((e) => e.side === 'mine').at, '時刻は、AI ではなくこちらの値');
  assert.equal(new Date(r.recordedAt).getTime(), new Date(2026, 0, 2, 10, 20, 30).getTime(), '録画した日を出す');
  assert.match(r.summary.xPost, /^1\/2 のスト6ランクマッチ\n1勝2敗/);
  assert.equal(r.yen, 3.8, '4回分。(1000×3 + 200×15)÷100万×160円');
  assert.equal(t.sessions.get(t.session.id).analysisId, r.id);

  const videos = t.http.calls.filter((c) => !isSummary(c));
  assert.deepEqual([videos.length, t.http.calls.length], [3, 4]);
  for (const c of t.http.calls) {
    assert.equal(c.headers['x-goog-api-key'], 'secret-key');
    assert.ok(!c.url.href.includes('secret-key') && !c.text.includes('secret-key'));
    assert.ok(!c.text.includes('2026-01-02') && !/1492/.test(c.text), '録画の名前と MR は送らない');
    assert.equal(c.json.store, false);
  }
  const [v] = videos[0].json.input;
  assert.deepEqual([v.resolution, v.processing.fps, v.processing.content_layers], ['low', 5, ['frames']]);
  assert.deepEqual(fs.readdirSync(path.join(t.dir, 'tmp')), [], '作った動画は消す');
  assert.deepEqual(fs.readdirSync(path.join(t.dir, 'analyses', 'work')), [], '全部そろったら、途中の答えは消す');
  assert.ok(t.events.filter((e) => e.running).every((e, i, all) => !i || e.ratio >= all[i - 1].ratio), '進み具合は戻らない');

  // 投稿文の手直しと、投稿の記録
  t.analyzer.saveEdits(r.id, { xPost: '直した文' });
  t.analyzer.recordPosted(r.id, { to: 'x', mode: 'quote', id: '1', url: 'https://x.com/me/status/1' });
  const r2 = t.analyzer.getResult(r.id);
  assert.deepEqual([r2.summary.xPost, r2.posted.length, t.analyzer.listResults().length], ['直した文', 1, 1]);
  assert.throws(() => t.analyzer.getResult('../settings'), /正しくありません/);
  t.bus.close();
});

test('入力と画面の文字: 読めなくても分析は続ける。シーン「配信ハブ」でない録画では、入力を読まない', async () => {
  let asked = 0;
  const reads = { readMatchInputs: async (_, { rounds }) => {
    asked++;
    return rounds.map((r, i) => (i < 2 ? null : { commands: [{ t: r.from + 5, text: '↓↘→+強P', keys: ['HP'], jump: false }], changes: [], humps: [] }));
  } };
  const run = async (t) => {
    t.http.route('POST', URL_ASK, good);
    t.analyzer.start({ file: t.file });
    await t.analyzer.finished;
    t.bus.close();
    return t.http.calls.filter((c) => !isSummary(c)).map((c) => c.json.input.at(-1).text);
  };
  const texts = await run(setup('inputs', { reads }));
  assert.deepEqual([asked, texts.length, texts.filter((x) => x.includes('↓↘→+強P')).length], [1, 3, 2]);
  assert.ok(texts.every((x) => x.includes('PUNISH COUNTER') && x.includes('リリーはバーンアウト中')));

  const broken = async () => Promise.reject(new Error('読めない'));
  const plain = await run(setup('inputs2', { reads: { readMatchInputs: broken, readSigns: broken } }));
  assert.ok(plain.length === 3 && plain.every((x) => !/直前の入力|画面の文字:|バーンアウト中|undefined|null/.test(x)));

  const u = setup('inputs3', { reads: { ...reads, findPlace: async () => PLACES.find((p) => p.id !== 'hub') } });
  await run(u);
  assert.equal(asked, 1);
});

test('画面の文字: 事実として渡し、出ていないことを書いた答えは捨てる', () => {
  const [one, two] = twoRounds.rounds;
  const signs = [{ t: 109, who: 'mine', kind: 'counter' }, { t: 106, who: 'mine', kind: 'down' }, { t: 108.5, who: 'mine', kind: 'reversal' }, { t: 110.2, who: 'foe', kind: 'punish' }, { t: 111.9, who: 'mine', kind: 'counter' }];
  const f = matchFacts({ ...twoRounds, rounds: [{ ...one, signs, burnout: { mine: [[109, 111]], foe: [] } }, { ...two, signs: [], burnout: { mine: [], foe: [] } }] }, 'standard');
  const q = buildMatchQuestion(f, { place: 'hub', detail: 'standard' });
  assert.match(q, /2番 .*90%→50%。画面の文字: 4\.0秒前 リリーに HARD KNOCKDOWN、1\.5秒前 リリーに REVERSAL、当たった時 ケンに PUNISH COUNTER。リリーはバーンアウト中\n/);
  assert.doesNotMatch(q, /6番 .*(画面の文字|バーンアウト)/);
  const answer = (no, text) => checkMatch({ flow: '流れ', issues: [{ no, title: '反撃', text, option: '' }] }, f);
  for (const [no, text, why] of [[2, 'パニッシュカウンターをもらった', null], [6, 'パニッシュカウンターをもらった', 'パニッシュカウンターではない'], [6, 'カウンターをもらった', 'カウンターではない'], [2, 'バーンアウト中に押された', null], [6, 'バーンアウト中に押された', 'バーンアウトしていない'], [2, 'スタンした', 'スタンしていない'], [2, 'スタンスを変えた', null]]) {
    assert.deepEqual(answer(no, text).dropped, why ? [`課題: ${why}`] : [], text);
  }
  const k = checkMatch({ flow: 'スタンから負けた', events: [{ no: 3, how: '対空の打撃' }, { no: 2, how: 'スタンに打撃' }, { no: 6, how: '投げ' }] }, f);
  assert.deepEqual([k.flow, k.how], ['', { 3: '対空の打撃', 6: '投げ' }]);
});

test('負けた試合だけ: 送るのは負けた試合だけで、数字は全部の試合の分', async () => {
  const t = setup('lost', { settings: { scope: 'lost' } });
  t.http.route('POST', URL_ASK, good);
  t.analyzer.start({ file: t.file });
  await t.analyzer.finished;
  const r = t.analyzer.getResult(t.done().resultId);
  assert.deepEqual([r.stats.total, r.matches.map((m) => m.ai).join()], [3, 'done,skipped,done']);
  assert.equal(t.http.calls.length, 3);
  t.bus.close();
});

test('途中でやめる → もう一度始めると、答えの来た試合は送り直さない(配信ハブを開き直しても)', async () => {
  const t = setup('resume');
  let sent = 0;
  t.http.route('POST', URL_ASK, (call) => {
    if (++sent === 2) t.analyzer.cancel();
    return good(call);
  });
  t.analyzer.start({ file: t.file });
  await t.analyzer.finished;
  assert.match(t.done().error, /続きから/);
  assert.equal(t.analyzer.listResults().length, 0);
  const next = t.make();
  const e = await next.estimate(t.file);
  assert.deepEqual([e.read, e.total, e.kept, e.send], [true, 3, 2, 1]);
  t.http.calls.length = 0;
  next.start({ file: t.file });
  await next.finished;
  assert.deepEqual([t.http.calls.length, next.getResult(t.done().resultId).matches.every((m) => m.ai === 'done')], [2, true]);
  t.bus.close();
});

test('勝敗の数: ランクマッチ以外は別に数え、投稿の文と MR に混ぜない', () => {
  const m = (kind, outcome, mrBefore = null, mr = null) => ({ kind, outcome, me: 'リリー', opp: 'ケン', mrBefore, mr, time: '2026-01-02T03:00:00.000Z' });
  const words = { comment: '', summary: '', topIssues: [] };
  const mixed = countStats([m('ranked', 'win', 1500, 1508), m('other', 'lose'), m('other', 'lose'), m('ranked', 'lose', 1508, 1500)]);
  assert.deepEqual([mixed.wins, mixed.losses, mixed.total, mixed.others, mixed.mrDelta], [1, 1, 2, { total: 2, wins: 0, losses: 2 }, 0]);
  assert.match(buildPosts('2026-01-02', mixed, words).xPost, /スト6ランクマッチ\n1勝1敗/);
  const three = countStats([m('ranked', 'win', 1500, 1508), m('casual', 'lose'), m('battlehub', 'win'), m('casual', 'win')]);
  assert.deepEqual([three.wins, three.total, three.otherKinds], [1, 1, [{ kind: 'casual', wins: 1, losses: 1 }, { kind: 'battlehub', wins: 1, losses: 0 }]]);
  const casual = countStats([m('other', 'win'), m('other', 'lose'), m('other', null)]);
  assert.deepEqual([casual.wins, casual.losses, casual.unknown, casual.mrDelta], [1, 1, 1, null]);
  assert.match(buildPosts('2026-01-02', casual, words).xPost, /のスト6\n1勝1敗/);
  const practice = countStats([m('ranked', 'win', 1500, 1508), m('cpu', 'lose'), m('manemon', 'lose')]);
  assert.deepEqual([practice.wins, practice.losses, practice.others.total, practice.practice], [1, 0, 0, 2]);
});

test('試合を読むだけ: AI には送らず、共通パターンに入る。鍵がなくても使える', async () => {
  const t = setup('readonly');
  t.config.setSecret('geminiApiKey', '');
  assert.deepEqual(t.analyzer.patterns(), { recordings: [], by: 'match', kind: 'ranked', hidden: 0, won: 0, lost: 0, rows: [], trend: { step: '20', half: [0, 0], points: [], rows: [] } });
  t.analyzer.start({ file: t.file, readOnly: true });
  await t.analyzer.finished;
  assert.deepEqual([t.done().error, t.done().resultId, t.http.calls.length, t.analyzer.listResults().length], [undefined, undefined, 0, 0]);
  const p = t.analyzer.patterns();
  assert.deepEqual([p.recordings.length, p.recordings[0].matches, p.recordings[0].old, p.recordings[0].acted, p.won, p.lost], [1, 3, false, false, 1, 2]);
  const byRound = t.analyzer.patterns({ by: 'round' });
  assert.deepEqual([byRound.won, byRound.lost, byRound.rows.find((r) => r.key === 'burnout').lost], [2, 4, { hit: 4, n: 4 }]);
  assert.equal(t.analyzer.patterns({ id: 'ほか' }).rows.length, 0);
  // ランクマッチ以外は、選んだときだけ数える
  const file = path.join(t.analyzer.timelines.dir, `${p.recordings[0].id}.json`);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  saved.matches[0].kind = 'other';
  fs.writeFileSync(file, JSON.stringify(saved));
  const kinds = (kind) => ((q) => [q.kind, q.won + q.lost, q.hidden, q.trend.points.length > 0])(t.analyzer.patterns({ kind }));
  assert.deepEqual([kinds(undefined), kinds('other'), kinds('all')], [['ranked', 2, 1, true], ['other', 1, 2, true], ['all', 3, 0, true]]);
  // 練習(CPU 戦・まねもん)は、対人戦のみには入らない
  saved.matches[1].kind = 'cpu';
  fs.writeFileSync(file, JSON.stringify(saved));
  assert.deepEqual(['ranked', 'human', 'other', 'practice', 'all'].map((k) => kinds(k).slice(1, 3)), [[1, 2], [2, 1], [1, 2], [1, 2], [3, 0]]);
  saved.matches[1].kind = 'casual';
  fs.writeFileSync(file, JSON.stringify(saved));
  assert.deepEqual(['ranked', 'human', 'other', 'casual', 'battlehub'].map((k) => kinds(k)[1]), [1, 3, 2, 1, 0]);
  delete saved.matches[1].kind;
  delete saved.matches[0].kind; // 種類を残していなかったころの一覧
  fs.writeFileSync(file, JSON.stringify(saved));
  assert.equal(t.analyzer.patterns().hidden, 0);
  // この7日間: 録画した日を1日目として、7日目までは入り、8日目には外れる
  const on = (days) => t.analyzer.patterns({ days: 7, now: Date.parse(p.recordings[0].startedAt) + days * 86400000 });
  assert.deepEqual([on(6).won + on(6).lost, on(6).recordings[0].used, on(7).won + on(7).lost, on(7).recordings[0].used, on(7).trend.points.length], [3, true, 0, false, 0]);
  t.bus.close();
});

test('失敗: 1試合だけなら残りを続ける。断られたら残りは送らない。答えがなければ結果を残さない', async () => {
  const t = setup('fail');
  let n = 0;
  t.http.route('POST', URL_ASK, (call) => {
    if (!isSummary(call) && ++n === 1) return { json: { status: 'incomplete', steps: [], usage: { total_input_tokens: 1000 } } };
    return good(call);
  });
  t.analyzer.start({ file: t.file });
  await t.analyzer.finished;
  const r = t.analyzer.getResult(t.done().resultId);
  assert.deepEqual([r.failed, r.matches.filter((m) => m.ai === 'none').length, r.stats.total], [1, 1, 3]);
  assert.equal((await t.analyzer.estimate(t.file)).send, 1, '次は、答えのない試合だけを送る');

  const u = setup('refused');
  u.http.route('POST', URL_ASK, () => ({ status: 429, json: { error: { message: 'quota' } } }));
  u.analyzer.start({ file: u.file });
  await u.analyzer.finished;
  assert.match(u.done().error, /利用上限/);
  assert.ok(u.http.calls.length <= 2, '断られたら、残りは送らない');
  assert.equal(u.analyzer.listResults().length, 0);
  t.bus.close();
  u.bus.close();
});

test('お金の守り: めやすより2割以上高くなるときと、配信・録画中は、送らない', async () => {
  const t = setup('guard');
  t.analyzer.start({ file: t.file, maxYen: 1 });
  await t.analyzer.finished;
  assert.match(t.done().error, /まだ何も送っていません/);
  assert.equal(t.http.calls.length, 0);
  t.bus.setState({ recording: true });
  assert.throws(() => t.analyzer.start({ file: t.file }), /配信か録画/);
  t.bus.close();
});

test('自動の分析の上限: 超えるとき・料金がわからないときは送らない。途中でも、届く前に止める', async () => {
  const t = setup('limit');
  t.http.route('POST', URL_ASK, good);
  t.analyzer.start({ file: t.file, limitYen: 1 });
  await t.analyzer.finished;
  assert.match(t.done().error, /上限\(1円\)を超える.*まだ何も送っていません/);
  assert.equal(t.http.calls.length, 0);
  assert.equal(t.analyzer.stopped, t.done().error, '画面を閉じていても、あとで理由がわかる');

  t.config.update({ analysis: { model: 'gemini-flash-latest' } });
  t.analyzer.start({ file: t.file, limitYen: 300 });
  await t.analyzer.finished;
  assert.match(t.done().error, /料金がわからない/);
  assert.equal(t.http.calls.length, 0);

  // めやすは上限の中でも、答えが長いと超えるかもしれないとき
  t.config.update({ analysis: { model: 'gemini-4-neon' } });
  const { price } = await t.analyzer.estimate(t.file);
  t.analyzer.start({ file: t.file, limitYen: price.yen + 10 });
  await t.analyzer.finished;
  const sent = t.http.calls.filter((c) => !isSummary(c)).length;
  assert.ok(sent >= 1 && sent < 3, `${sent}試合だけ送る`);
  assert.match(t.analyzer.getResult(t.done().resultId).failedReason, /上限/);
  assert.equal(t.analyzer.stopped, null);

  t.analyzer.start({ file: t.file, limitYen: 1000 });
  await t.analyzer.finished;
  assert.equal(t.http.calls.filter((c) => !isSummary(c)).length, 3, '残りだけを送る');
  t.bus.close();
});

test('Claude を選んだとき: 動画でなく写真を送り、同じ形の結果になる。会社を替えたら、前の答えは使い回さない', async () => {
  const t = setup('claude', { settings: { ai: 'claude' } });
  t.config.setSecret('claudeApiKey', 'claude-key');
  let asked = 0;
  t.http.route('POST', 'https://api.anthropic.com/v1/messages', (call) => {
    asked++;
    const { content } = call.json.messages[0];
    const match = content.some((c) => c.type === 'image');
    if (match) assert.match(content.at(-1).text, /左上から右へ.*想像で足さない/);
    const out = match ? { events: [], flow: '端で守る展開', good: [], issues: [] } : { headline: '守った日', summary: '端', comment: '次も', topIssues: [], goodPoints: [] };
    return { json: { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(out) }], usage: { input_tokens: 10000, output_tokens: 1000 } } };
  });
  const e = await t.analyzer.estimate(t.file);
  assert.deepEqual([e.model, e.sees, e.events > 0, e.price.checked], ['claude-opus-5-6', 'images', true, '2026-12-30']);
  t.analyzer.start({ file: t.file, maxYen: 1000 });
  await t.analyzer.finished;
  const r = t.analyzer.getResult(t.done().resultId);
  assert.deepEqual([asked, r.ai, r.model, r.failed, r.summary.headline], [4, 'claude', 'claude-opus-5-6', 0, '守った日']);
  assert.equal(r.yen, 38.4); // 4回 × (1万×4 + 1000×20)ドル/100万 × 160円
  assert.equal(t.http.calls.length, 4, 'ほかの会社には送らない');
  t.config.setSecret('claudeApiKey', '');
  assert.throws(() => t.analyzer.start({ file: t.file }), /Claude の API キー/);
});

test('前の作り方の結果: 録画のファイル名から、録画した日を出す', () => {
  const t = setup('old');
  fs.writeFileSync(path.join(t.dir, 'analyses', 'old-1.json'), JSON.stringify({ id: 'old-1', createdAt: '2026-01-03T02:06:00.000Z', file: 'D:\\v\\2026-01-02 10-20-30.mkv', stats: {}, summary: {} }));
  assert.equal(new Date(t.analyzer.getResult('old-1').recordedAt).getTime(), new Date(2026, 0, 2, 10, 20, 30).getTime());
  assert.equal(t.analyzer.listResults()[0].old, true);
  t.bus.close();
});

let hasFfmpeg = true;
try {
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
} catch {
  hasFfmpeg = false;
}
test('試合の動画: ラウンドをつなぎ、名前を黒くぬり、音は入れない', { skip: !hasFfmpeg && 'ffmpeg がないので飛ばす' }, async () => {
  const file = path.join(tmp, 'rec.mkv');
  // 全部が白い画面と音
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=white:s=1920x1080:r=10:d=20', '-f', 'lavfi', '-i', 'sine=d=20', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', file]);
  const info = await probeVideo('ffprobe', file);
  const rounds = [{ from: 1, to: 4 }, { from: 10, to: 12.4 }];
  for (const [detail, size] of [['standard', [502, 360]], ['high', [502, 360]]]) {
    const output = path.join(tmp, `${detail}.mp4`);
    await makeMatchClip('ffmpeg', { file, place: PLACES[0], info, rounds, detail, output });
    const p = await probeVideo('ffprobe', output);
    assert.deepEqual([p.width, p.height], size);
    assert.ok(Math.abs(p.duration - 7.4) < 0.11, String(p.duration));
    assert.equal(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', output]).toString().trim(), '');
    const px = execFileSync('ffmpeg', ['-v', 'error', '-i', output, '-frames:v', '1', '-vf', 'format=gray', '-f', 'rawvideo', '-'], { maxBuffer: 1e8 });
    const at = (x, y) => px[Math.round(((y + 4) / 1036) * size[1]) * size[0] + Math.round(((x + 2) / 1444) * size[0])];
    assert.ok(at(260, 90) < 40 && at(1170, 90) < 40 && at(320, 24) < 40 && at(1110, 24) < 40, '名前の所は黒い');
    assert.ok(at(700, 400) > 200);
  }
});
