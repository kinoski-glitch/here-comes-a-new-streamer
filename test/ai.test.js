// 分析の AI の差しこみ口: 会社ごとの送り方・答えの読み方・料金。写真の並べ方は、本物の ffmpeg で確かめる
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AIS, aiId, isFree, modelOf } from '../src/analysis/ai.js';
import { matchSchema, summarySchema } from '../src/analysis/ask.js';
import { estimateYen } from '../src/analysis/analyze.js';
import { priceOf } from '../src/analysis/price.js';
import { makeEventSheets, makeSceneSheets, sceneSheets, sheetSize, EVENT_SHEETS } from '../src/analysis/sheets.js';
import { runFfmpeg } from '../src/game/scenes/health.js';
import { DEFAULTS, SECRET_KEYS } from '../src/config.js';
import { fakeAi } from './helpers/fake-ai.js';
import { fakeFetch } from './helpers/fake-http.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-ai-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const CLAUDE = 'https://api.anthropic.com/v1/messages';
const OPENAI = 'https://api.openai.com/v1/responses';
const schema = summarySchema([1, 2]);
const images = [{ label: '1番', jpeg: Buffer.from('jpg') }];
const every = (s, fn) => [s, ...Object.values(s.properties || {}).flatMap((x) => every(x, () => true)), ...(s.items ? every(s.items, () => true) : [])].filter(fn);

test('どの会社も、鍵・モデルの設定・料金がそろっている', () => {
  for (const [id, ai] of Object.entries(AIS)) {
    assert.ok(SECRET_KEYS.includes(ai.secret), id);
    assert.ok(priceOf(DEFAULTS.analysis[ai.setting]), `${id} の初めのモデルの料金がわかる`);
    assert.equal(typeof ai.make('x').ask, 'function');
  }
  assert.equal(aiId({ ai: 'constructor' }), 'gemini');
  assert.equal(modelOf({ ...DEFAULTS.analysis, ai: 'claude' }), 'claude-opus-5-6');
  assert.deepEqual([isFree({ ai: 'gemini', keyPlan: 'free' }), isFree({ ai: 'claude', keyPlan: 'free' })], [true, false], '無料枠の選びは Gemini だけに効く');
});

test('料金のめやす: 写真で渡す会社は、枚数で決まる', () => {
  const of = (ai, model, events) => estimateYen({ seconds: 1000, events, matches: 10 }, { model, detail: 'standard', ai: AIS[ai] });
  const [w, h] = sheetSize(EVENT_SHEETS.standard);
  assert.deepEqual([w, h, AIS.claude.tokensOf(w, h), AIS.openai.tokensOf(w, h)], [1920, 720, 1794, 1656]);
  const c = of('claude', 'claude-opus-5-6', 100);
  assert.deepEqual([c.videoYen, c.checked], [115, '2026-12-30']); // 100組 × 1794 × 4ドル × 160円
  assert.equal(of('claude', 'claude-opus-5-6', 200).videoYen, 230);
  assert.equal(of('openai', 'gpt-9', 100), null);
});

test('Claude: 画像は質問より前。決まった形で受け取り、断り・途中切れを見分ける', async () => {
  const http = fakeFetch();
  let reply = { stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: '{"a":1}' }], usage: { input_tokens: 100, cache_read_input_tokens: 5, output_tokens: 20 } };
  http.route('POST', CLAUDE, () => ({ json: reply }));
  const ai = fakeAi(http)('claude', 'secret-key');
  const req = { model: 'claude-opus-5-6', question: '質問', schema, images, maxOutput: 12000 };
  assert.deepEqual(await ai.ask(req), { text: '{"a":1}', complete: true, input: 105, output: 20, problem: null });
  const [call] = http.calls;
  assert.deepEqual([call.headers['x-api-key'], call.headers['anthropic-version']], ['secret-key', '2026-10-21']);
  assert.ok(!call.text.includes('secret-key'));
  const { content } = call.json.messages[0];
  assert.deepEqual(content.map((c) => c.type), ['text', 'image', 'text']);
  assert.deepEqual(content[1].source, { type: 'base64', media_type: 'image/jpeg', data: Buffer.from('jpg').toString('base64') });
  const sent = call.json.output_config.format.schema;
  assert.ok(every(sent, (s) => s.type === 'object').every((s) => s.additionalProperties === false && s.required));
  assert.ok(!JSON.stringify(sent).includes('maxItems'), 'Claude が受けつけない書き方を外す');
  assert.ok(!('temperature' in call.json) && !('thinking' in call.json));
  reply = { ...reply, stop_reason: 'refusal' };
  const no = await ai.ask(req);
  assert.deepEqual([no.text, no.output], ['', 20], '断られた答えは使わない。料金は数える');
  assert.match(no.problem, /断りました/);
  reply = { ...reply, stop_reason: 'max_tokens' };
  assert.equal((await ai.ask(req)).complete, false);
});

test('GPT: 保存しない設定で送り、決まった形で受け取る', async () => {
  const http = fakeFetch();
  let content = [{ type: 'output_text', text: '{"a":1}' }];
  http.route('POST', OPENAI, () => ({ json: { status: 'completed', output: [{ type: 'reasoning' }, { type: 'message', content }], usage: { input_tokens: 100, output_tokens: 20 } } }));
  const ai = fakeAi(http)('openai', 'secret-key');
  const req = { model: 'gpt-6.1-terra', question: '質問', schema, images, maxOutput: 16000 };
  assert.deepEqual(await ai.ask(req), { text: '{"a":1}', complete: true, input: 100, output: 20, problem: null });
  const [call] = http.calls;
  assert.deepEqual([call.headers.authorization, call.json.store, call.json.text.format.strict], ['Bearer secret-key', false, true]);
  assert.deepEqual(call.json.input[0].content.map((c) => c.type), ['input_text', 'input_image', 'input_text']);
  assert.match(call.json.input[0].content[1].image_url, /^data:image\/jpeg;base64,/);
  assert.ok(!JSON.stringify(call.json.text.format.schema).includes('enum'));
  content = [{ type: 'refusal', refusal: 'no' }];
  assert.match((await ai.ask(req)).problem, /断りました/);
});

test('失敗: 自動でやり直さない。鍵の一部が入りうる返事を、そのまま出さない', async () => {
  for (const [id, url] of [['claude', CLAUDE], ['openai', OPENAI]]) {
    const http = fakeFetch();
    http.route('POST', url, () => ({ status: 401, json: { error: { message: 'Incorrect API key provided: sk-abc***xyz' } } }));
    await assert.rejects(fakeAi(http)(id, 'sk-abcxyz').ask({ model: 'm', question: 'q', maxOutput: 1 }), (e) => /正しくない/.test(e.message) && !e.message.includes('sk-abc') && e.status === 401);
    http.route('POST', url, () => ({ status: 529, json: { error: { message: 'busy' } } }));
    await assert.rejects(fakeAi(http)(id, 'k').ask({ model: 'm', question: 'q', maxOutput: 1 }), /busy/);
    assert.equal(http.calls.length, 2);
  }
  const http = fakeFetch();
  http.route('GET', 'https://api.openai.com/v1/models', () => ({ json: { data: ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-image-3', 'whisper-1'].map((id) => ({ id })) } }));
  assert.deepEqual((await fakeAi(http)('openai', 'k').listModels()).map((m) => m.id), ['gpt-6.1-terra', 'gpt-6-luna']);
});

test('体力が減った所がない試合でも、答えの形が作れる', () => {
  assert.deepEqual(Object.keys(matchSchema({ events: [] }).properties), ['flow']);
});

test('写真を並べる(本物の ffmpeg): 1枚の大きさ、場面の枚数、終わりぎわ', async () => {
  const clip = path.join(tmp, '1.mp4');
  await runFfmpeg('ffmpeg', ['-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=4', '-pix_fmt', 'yuv420p', clip]);
  const size = (jpeg) => { // JPEG の大きさを、先頭の印から読む
    for (let i = 2; i < jpeg.length;) {
      const kind = jpeg[i + 1];
      if (kind >= 0xc0 && kind <= 0xc2) return [jpeg.readUInt16BE(i + 7), jpeg.readUInt16BE(i + 5)];
      i += 2 + jpeg.readUInt16BE(i + 2);
    }
    return null;
  };
  const sheets = await makeEventSheets('ffmpeg', { clip, events: [{ no: 1, video: 0.2 }, { no: 2, video: 3.9 }], detail: 'standard', dir: tmp });
  assert.deepEqual(sheets.map((s) => [s.label, size(s.jpeg)]), [['1番', [1920, 720]], ['2番', [1920, 720]]], '動画の終わりぎわでも作れる');
  const scene = await makeSceneSheets('ffmpeg', { video: clip, dir: path.join(tmp, 'scene') });
  assert.equal(scene.length, sceneSheets(4));
  assert.deepEqual(size(scene[0].jpeg), [1920, 1080]);
  assert.deepEqual(fs.readdirSync(tmp), ['1.mp4'], '途中の写真を残さない');
});
