// チャット読み上げの列(順番・しぼりこみ・飛ばす・VOICEVOX が落ちたとき)を、偽物の VOICEVOX で確かめる
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Config } from '../src/config.js';
import { Bus } from '../src/bus.js';
import { TtsReader } from '../src/tts/reader.js';
import { Voicevox, wavDurationMs } from '../src/tts/voicevox.js';
import { WindowsVoice } from '../src/tts/windows-voice.js';
import { VOICES, voiceCredit } from '../src/tts/voices.js';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { fakeFetch } from './helpers/fake-http.js';
import { waitFor } from './helpers/wait.js';

// 長さ ms の無音の WAV(24kHz・16bit・モノラル。VOICEVOX と同じ形)
function makeWav(ms) {
  const rate = 24000;
  const data = Math.round((rate * 2 * ms) / 1000);
  const b = Buffer.alloc(44 + data);
  b.write('RIFF', 0, 'ascii');
  b.writeUInt32LE(36 + data, 4);
  b.write('WAVE', 8, 'ascii');
  b.write('fmt ', 12, 'ascii');
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36, 'ascii');
  b.writeUInt32LE(data, 40);
  return b;
}

class FakeEngine {
  constructor() {
    this.texts = [];
    this.failNext = 0;
    this.ms = 40;
  }
  async version() {
    return '0.0.0-test';
  }
  async synthesize(text, opts) {
    this.texts.push(text);
    this.lastOpts = opts;
    if (this.failNext > 0) {
      this.failNext--;
      throw new Error('つながりません');
    }
    return makeWav(this.ms);
  }
}

let dir;
let config;
let bus;
let engine;
let reader;
let spoken;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-tts-'));
  config = new Config(dir).load();
  bus = new Bus();
  engine = new FakeEngine();
  reader = new TtsReader({ config, bus, engineFactory: () => engine });
  spoken = [];
  bus.on('tts', (e) => spoken.push(e));
});
afterEach(() => {
  reader.clear();
  bus.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const chat = (text, { platform = 'twitch', name = 'ゆうと', login = 'yuto' } = {}) => ({ platform, text, user: { name, login } });

test('読み上げ: オフのときは読まない。オンなら名前つきで、順番に読む', async () => {
  reader.onChat(chat('こんにちは'));
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(engine.texts.length, 0);

  config.update({ tts: { enabled: true, speaker: 8, speed: 1.3 } });
  reader.onChat(chat('こんにちは'));
  reader.onChat(chat('gg', { name: 'Ken_SF6' }));
  await waitFor(() => spoken.length === 2);
  assert.equal(spoken[0].text, 'ゆうとさん、こんにちは');
  assert.match(spoken[1].text, /さん、グッドゲーム$/, '辞書で読みを直す');
  assert.match(spoken[0].url, /^\/tts\/audio\/[\w-]+\.wav$/);
  assert.ok(Math.abs(spoken[0].durationMs - 40) <= 1);
  assert.equal(engine.lastOpts.speaker, 8);
  assert.equal(engine.lastOpts.speed, 1.3);
  const id = spoken[0].url.match(/audio\/([\w-]+)\.wav/)[1];
  assert.equal(wavDurationMs(reader.getAudio(id)), 40, '音声はあとから取りに来られる');
});

test('読み上げ: コマンド、bot、読まないサイト、空の文は読まない', async () => {
  config.update({ tts: { enabled: true, platforms: { twitch: true, youtube: false } } });
  reader.onChat(chat('!discord'));
  reader.onChat(chat('お知らせです', { name: 'Nightbot', login: 'nightbot' }));
  reader.onChat(chat('ユーチューブから', { platform: 'youtube' }));
  reader.onChat(chat('   '));
  reader.onChat(chat('読む'));
  await waitFor(() => spoken.length === 1);
  await new Promise((r) => setTimeout(r, 120));
  assert.deepEqual(spoken.map((s) => s.text), ['ゆうとさん、読む']);
});

test('読み上げ: アラートはチャットより先に読み、待ちが多すぎるチャットは捨てる', async () => {
  config.update({ tts: { enabled: true, readName: false, maxQueue: 2 } });
  engine.ms = 150;
  reader.onChat(chat('いちばん')); // すぐ読み始める
  await waitFor(() => spoken.length === 1);
  reader.onChat(chat('に'));
  reader.onChat(chat('さん'));
  assert.equal(reader.enqueue('よん', 'chat'), null, '待ちが上限(2)をこえたら入れない');
  reader.onAlert('テストさん、フォローありがとう！');
  await waitFor(() => spoken.length === 4, { timeoutMs: 4000 });
  assert.deepEqual(spoken.map((s) => s.text), ['いちばん', 'テストさん、フォローありがとう!', 'に', 'さん']);
});

test('読み上げ: 飛ばすと次へ進み、VOICEVOX が落ちても列は止まらない', async () => {
  config.update({ tts: { enabled: true, readName: false } });
  engine.ms = 5000; // 長い文
  reader.onChat(chat('ながいぶん'));
  await waitFor(() => spoken.length === 1);
  engine.ms = 30;
  engine.failNext = 1;
  reader.onChat(chat('しっぱいする'));
  reader.onChat(chat('つぎ'));
  const skips = [];
  bus.on('tts-skip', () => skips.push(1));
  const t0 = Date.now();
  reader.skip();
  await waitFor(() => spoken.length === 2);
  assert.ok(Date.now() - t0 < 1000, '飛ばしたら長い文の終わりを待たない');
  assert.equal(skips.length, 1, 'オーバーレイにも止めるよう知らせる');
  assert.equal(spoken[1].text, 'つぎ');
  assert.equal(bus.state.tts.engine, 'ok', '次がうまくいけば、つながっている表示に戻る');
  assert.ok(engine.texts.includes('しっぱいする'));
});

test('VOICEVOX: 問い合わせ → 声にする、の2段で、声の調整は範囲内におさめる', async () => {
  const f = fakeFetch();
  let sentQuery;
  f.route('POST', 'http://127.0.0.1:50021/audio_query', (req) => {
    assert.equal(req.url.searchParams.get('speaker'), '3');
    assert.equal(req.url.searchParams.get('text'), 'テスト');
    return { json: { accent_phrases: [], speedScale: 1, pitchScale: 0 } };
  });
  f.route('POST', 'http://127.0.0.1:50021/synthesis', (req) => {
    sentQuery = req.json;
    return new Response(makeWav(100), { status: 200, headers: { 'content-type': 'audio/wav' } });
  });
  const vv = new Voicevox({ fetchImpl: f.fetchImpl });
  const wav = await vv.synthesize('テスト', { speaker: 3, speed: 9, pitch: -1, intonation: 1.2, volume: Number.NaN });
  assert.equal(wavDurationMs(wav), 100);
  assert.equal(sentQuery.speedScale, 2);
  assert.equal(sentQuery.pitchScale, -0.15);
  assert.equal(sentQuery.intonationScale, 1.2);
  assert.equal(sentQuery.volumeScale, 0, '数でない値は小さいほうに寄せる');
});

test('Windows の声: 1つ動かしておいて頼む。日本語の声だけを出し、止まったら次で始め直す', async () => {
  let started = 0;
  const asked = [];
  const start = () => {
    started += 1;
    const c = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill() {} });
    c.stdin.on('data', (d) => {
      for (const line of String(d).trim().split('\n')) {
        const q = JSON.parse(line);
        asked.push(q);
        const say = (r) => c.stdout.write(`${JSON.stringify({ id: q.id, ...r })}\n`);
        if (q.do === 'voices') say({ voices: [{ name: 'Ayumi', lang: 'ja-JP' }, { name: 'Zira', lang: 'en-US' }] });
        else if (q.text === '止まる') c.emit('exit');
        else if (q.text === 'なし') say({ error: 'no-japanese-voice' });
        else say({ wav: makeWav(100).toString('base64') });
      }
    });
    return c;
  };
  const v = new WindowsVoice({ start, platform: 'win32' });
  assert.deepEqual(await v.speakers(), [{ name: 'Ayumi' }]);
  assert.equal(wavDurationMs(await v.synthesize('こんにちは', { windowsVoice: 'Ayumi', speed: 9, volume: 1.5 })), 100);
  assert.deepEqual([asked.at(-1).voice, asked.at(-1).rate, asked.at(-1).volume], ['Ayumi', 3, 1]);
  await assert.rejects(v.synthesize('なし'), /日本語の声が入っていません/);
  await assert.rejects(v.synthesize('止まる'), /止まりました/);
  assert.equal(started, 1);
  await v.synthesize('もう一度');
  assert.equal(started, 2);
  await assert.rejects(new WindowsVoice({ start, platform: 'linux' }).version(), /Windows でだけ/);
});

test('声の種類: 表記は VOICEVOX のときだけ。変えたら、前の声を終えて次の声で読む', async () => {
  assert.equal(voiceCredit({ enabled: true, engine: 'voicevox', speakerName: 'ずんだもん' }), 'VOICEVOX:ずんだもん');
  assert.equal(voiceCredit({ enabled: true, engine: 'windows', speakerName: 'ずんだもん' }), '');
  assert.equal(voiceCredit({ enabled: false, engine: 'voicevox' }), '');
  assert.ok(Object.values(VOICES).every((v) => v.name && v.make && v.credit));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-tts-'));
  const c = new Config(dir).load();
  assert.equal(c.settings.tts.engine, 'windows');
  const closed = [];
  const reader = new TtsReader({ config: c, bus: new Bus(), engineFactory: (t) => ({ kind: t.engine, version: async () => 1, close: () => closed.push(t.engine) }) });
  assert.equal(reader.engine().kind, 'windows');
  c.update({ tts: { engine: 'voicevox' } });
  assert.equal(reader.engine().kind, 'voicevox');
  assert.equal(closed.length, 1);
  // 声を選べるようになる前から使っている人は、VOICEVOX のまま
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ tts: { speaker: 3 } }));
  assert.equal(new Config(dir).load().settings.tts.engine, 'voicevox');
});
