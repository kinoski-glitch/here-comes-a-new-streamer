// 小さな部品のテスト: 文字数の数え方、読み上げの文の整え方、ゲームの見分け、チャットの形、分析のまとめ方
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Games, builtinGames, checkGame, knownGames } from '../src/game/games.js';
import { xWeightedLength, truncateForX, renderTemplate, parseTimestamp, formatDuration, randomId } from '../src/util/text.js';
import { normalizeForSpeech, speakableName } from '../src/tts/reader.js';
import { wavDurationMs } from '../src/tts/voicevox.js';
import { parseTasklistCsv, parsePsOutput, findGame, detectGame } from '../src/game/detect.js';
import { normalizeTwitchChat, normalizeTwitchAlert } from '../src/platforms/twitch.js';
import { pkcePair } from '../src/platforms/youtube.js';
import { X } from '../src/platforms/x.js';
import { isDiscordWebhook } from '../src/platforms/discord.js';
import { parseJsonLoose } from '../src/analysis/gemini.js';
import { renderAlertText } from '../src/stream/alerts.js';
import { Config, DEFAULTS, VERSION, deepMerge, sanitizeSetting } from '../src/config.js';

process.env.HUB_QUIET = '1';

// ---- X の文字数 ----
test('X の文字数: 日本語は 2、英数字は 1、URL は 23', () => {
  assert.equal(xWeightedLength('abc'), 3);
  assert.equal(xWeightedLength('あいう'), 6);
  assert.equal(xWeightedLength('https://x.com/user/status/123'), 23);
  assert.equal(xWeightedLength('見て https://example.com/very/long/path?x=1'), 2 * 2 + 1 + 23);
  assert.equal(xWeightedLength('👍'), 2);
  assert.equal(xWeightedLength('👨‍👩‍👧'), 2, '組み合わせの絵文字も1つ');
  assert.equal(xWeightedLength('“引用”'), 1 + 4 + 1, '“” は 1');
  assert.equal(xWeightedLength('あ'.repeat(140)), 280);
});

test('X の上限に収まるよう切る', () => {
  const long = 'あ'.repeat(200);
  const t = truncateForX(long);
  assert.ok(xWeightedLength(t) <= 280);
  assert.ok(t.endsWith('…'));
  assert.equal(truncateForX('短い'), '短い');
  assert.ok(xWeightedLength(truncateForX('あ'.repeat(200), 256)) <= 256);
});

test('X: 引用は本文のあとに URL を付け、文字数に 23 を足す', () => {
  const x = Object.create(X.prototype);
  x.config = { settings: { x: { allowLong: false } } };
  const target = { id: '1234567890123', url: 'https://x.com/me/status/1234567890123' };
  assert.equal(x.composeText('今日は7勝4敗', { mode: 'quote', target }), '今日は7勝4敗\nhttps://x.com/me/status/1234567890123');
  assert.equal(x.composeText('今日は7勝4敗', { mode: 'reply', target }), '今日は7勝4敗');
  const ok = x.check(x.composeText('あ'.repeat(128), { mode: 'quote', target }));
  assert.deepEqual([ok.yen, x.check('今日は7勝4敗').yen, ok.findMaxYen], [32, 2.4, 6], '円のめやす。URL を含むと高い');
  assert.equal(ok.weight, 256 + 1 + 23);
  assert.equal(ok.tooLong, false, 'ちょうど 280 は投稿できる');
  assert.equal(ok.hasUrl, true);
  assert.equal(x.check(x.composeText('あ'.repeat(129), { mode: 'quote', target })).tooLong, true);
});

test('X: 投稿の URL から番号を取り出す', () => {
  assert.equal(X.postIdFrom('https://x.com/someone/status/1869999999999999999'), '1869999999999999999');
  assert.equal(X.postIdFrom('https://twitter.com/someone/status/1869999999999999999?s=20'), '1869999999999999999');
  assert.equal(X.postIdFrom('1869999999999999999'), '1869999999999999999');
  assert.equal(X.postIdFrom('https://example.com/abc'), null);
  assert.equal(X.postIdFrom(''), null);
});

test('テンプレート、時間の書き方、乱数の名前', () => {
  assert.equal(renderTemplate('【{game}】{title} {nope}', { game: 'スト6', title: 'ランクマ' }), '【スト6】ランクマ {nope}');
  assert.equal(parseTimestamp('1:02:03'), 3723);
  assert.equal(parseTimestamp('02:03'), 123);
  assert.equal(parseTimestamp('abc'), null);
  assert.equal(formatDuration(3723000), '1:02:03');
  assert.equal(formatDuration(65000), '1:05');
  const ids = new Set(Array.from({ length: 200 }, () => randomId(8)));
  assert.equal(ids.size, 200);
  assert.match(randomId(8), /^[A-Za-z0-9_-]{11}$/);
});

// ---- 読み上げ ----
test('読み上げの文: URL・絵文字・連打・長文・NG', () => {
  const opt = { maxLength: 20, dictionary: DEFAULTS.tts.dictionary, ngWords: ['ばか'] };
  assert.equal(normalizeForSpeech('見て https://example.com/abc', opt), '見て URL省略');
  assert.equal(normalizeForSpeech('ナイス👍👍', opt), 'ナイス');
  assert.equal(normalizeForSpeech('www', opt), 'わらわら');
  assert.equal(normalizeForSpeech('うまいw', opt), 'うまい わら');
  assert.equal(normalizeForSpeech('8888', opt), 'パチパチパチ');
  assert.equal(normalizeForSpeech('gg', opt), 'グッドゲーム');
  assert.equal(normalizeForSpeech('egg', opt), 'egg', '単語の途中は置きかえない');
  assert.equal(normalizeForSpeech('おおおおおおおお', opt), 'おおお');
  assert.equal(normalizeForSpeech('ＭＲ上がった', opt), 'エムアール上がった', '全角も直してから辞書');
  assert.equal(normalizeForSpeech('この ばか！', opt), null);
  assert.equal(normalizeForSpeech('！？', opt), null);
  assert.equal(normalizeForSpeech(':_hello: ', opt), null);
  assert.equal(normalizeForSpeech('あいうえお'.repeat(6), opt), `${'あいうえお'.repeat(4)}、以下略`);
  assert.equal(normalizeForSpeech('電話 09012345678', opt), '電話 たくさんの数字');
});

test('読み上げる名前', () => {
  assert.equal(speakableName('Hanako_77'), 'Hanako');
  assert.equal(speakableName('@たろう'), 'たろう');
  assert.equal(speakableName('12345'), '12345');
});

test('WAV の長さ', () => {
  // 24000Hz・16bit・モノラルで 0.5 秒
  const data = Buffer.alloc(24000);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(24000, 24);
  h.writeUInt32LE(48000, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(data.length, 40);
  assert.equal(Math.round(wavDurationMs(Buffer.concat([h, data]))), 500);
});

// ---- ゲームの見分け ----
test('動いているゲームを見分ける', async () => {
  const csv = '"System Idle Process","0","Services","0","8 K"\r\n"StreetFighter6.exe","1234","Console","1","2,000,000 K"\r\n"Discord.exe","99","Console","1","300 K"';
  const names = parseTasklistCsv(csv);
  assert.ok(names.has('streetfighter6.exe'));
  assert.deepEqual(findGame(names), { exe: 'StreetFighter6.exe', name: 'スト6', category: 'Street Fighter 6' });
  assert.deepEqual(findGame(names, [{ exe: 'streetfighter6.exe', name: 'SF6', category: 'Street Fighter 6' }]).name, 'SF6', '自分で足したものが先');
  assert.equal(findGame(new Set(['tropico6-win64-shipping.exe'])).name, 'トロピコ6', 'Unreal Engine の本体の名前でも見つける');
  assert.equal(findGame(parsePsOutput('/usr/bin/bash\nnode\n')), null);
  const g = await detectGame([], async () => new Set(['polaris-win64-shipping.exe']));
  assert.equal(g.category, 'TEKKEN 8');
});

// ---- チャットとアラートの形 ----
test('Twitch のチャット: エモートは Twitch の画像だけ、色はおかしな値を捨てる', () => {
  const m = normalizeTwitchChat({
    message_id: 'abc',
    chatter_user_name: 'たろう',
    chatter_user_login: 'taro',
    color: 'red;background:url(x)',
    badges: [{ set_id: 'moderator' }, { set_id: 'subscriber' }],
    message: { fragments: [{ type: 'text', text: 'ナイス ' }, { type: 'emote', text: 'Kappa', emote: { id: '25' } }, { type: 'text', text: '<b>x</b>' }] },
  });
  assert.equal(m.id, 'tw-abc');
  assert.equal(m.user.color, null);
  assert.equal(m.user.isMod, true);
  assert.equal(m.user.isMember, true);
  assert.equal(m.parts[1].url, 'https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/2.0');
  assert.equal(m.text, 'ナイス <b>x</b>', 'HTML はただの文字として持つ(表示は textContent)');
});

test('Twitch のアラート', () => {
  assert.deepEqual(normalizeTwitchAlert('channel.raid', { from_broadcaster_user_name: 'A', viewers: 10 }).count, 10);
  assert.equal(normalizeTwitchAlert('channel.subscribe', { user_name: 'B', tier: '1000', is_gift: true }), null, 'ギフトの受け取り側は出さない');
  assert.equal(normalizeTwitchAlert('channel.subscribe', { user_name: 'B', tier: '2000' }).tier, '2');
  assert.equal(normalizeTwitchAlert('channel.cheer', { is_anonymous: true, bits: 100 }).user, '匿名さん');
  assert.equal(normalizeTwitchAlert('channel.unknown', {}), null);
});

test('PKCE の組(RFC 7636 の S256)', async () => {
  const { verifier, challenge } = pkcePair();
  assert.match(verifier, /^[A-Za-z0-9_-]{43,128}$/);
  const { createHash } = await import('node:crypto');
  assert.equal(challenge, createHash('sha256').update(verifier).digest('base64url'));
});

test('アラートの文', () => {
  const types = DEFAULTS.alerts.types;
  assert.equal(renderAlertText({ type: 'raid', user: 'A', count: 42 }, types), 'A さんから 42 人のレイド、ありがとう！');
  assert.equal(renderAlertText({ type: 'nope' }, types), '');
});

test('Discord の Webhook の URL だけを受け付ける', () => {
  assert.equal(isDiscordWebhook('https://discord.com/api/webhooks/123/abc'), true);
  assert.equal(isDiscordWebhook('https://ptb.discord.com/api/webhooks/123/abc'), true);
  assert.equal(isDiscordWebhook('http://discord.com/api/webhooks/123/abc'), false);
  assert.equal(isDiscordWebhook('https://discord.com.evil.example/api/webhooks/1/a'), false);
  assert.equal(isDiscordWebhook('https://evil.example/?https://discord.com/api/webhooks/1/a'), false);
});

// ---- 分析 ----
test('AI の答えの JSON を、まわりに余計な文があっても読む', () => {
  assert.deepEqual(parseJsonLoose('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJsonLoose('結果です: {"a":[1,2]} 以上'), { a: [1, 2] });
  assert.throws(() => parseJsonLoose('なし'));
});

// ---- 設定 ----
test('設定: 形のちがう値や知らない項目は受け付けない', () => {
  assert.deepEqual(sanitizeSetting(DEFAULTS.chat, { fontSize: 30, bogus: 1 }, 'chat'), { fontSize: 30 });
  assert.throws(() => sanitizeSetting(DEFAULTS.chat, { fontSize: '30' }, 'chat'), /chat\.fontSize/);
  assert.throws(() => sanitizeSetting(DEFAULTS.chat, { showPlatform: 'yes' }, 'chat'), /showPlatform/);
  assert.throws(() => sanitizeSetting(DEFAULTS.calls, 'Discord', 'calls'));
  assert.deepEqual(sanitizeSetting(DEFAULTS.controller, { buttons: { 'pad.classic': { X: 'LP' } } }, 'controller'), { buttons: { 'pad.classic': { X: 'LP' } } });
  const merged = deepMerge({ a: { b: 1 } }, JSON.parse('{"__proto__":{"polluted":true},"a":{"c":2}}'));
  assert.deepEqual(merged, { a: { b: 1, c: 2 } });
  assert.equal({}.polluted, undefined);
});

test('更新: 版が変わったら前の設定を控え、設定と知らない項目を残す。同じ版なら控えない', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-update-'));
  const backups = () => (fs.existsSync(path.join(dir, 'backups')) ? fs.readdirSync(path.join(dir, 'backups')) : []);
  try {
    new Config(dir).load();
    new Config(dir).load();
    assert.deepEqual(backups(), [], 'はじめてと、同じ版');
    const file = path.join(dir, 'settings.json');
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(saved.appVersion, VERSION);
    const old = JSON.stringify({ ...saved, appVersion: '0.0.1', stream: { title: '残る題名' }, someday: { x: 1 } });
    fs.writeFileSync(file, old);
    const { settings } = new Config(dir).load();
    assert.deepEqual([settings.stream.title, settings.appVersion, settings.someday], ['残る題名', VERSION, { x: 1 }]);
    assert.deepEqual(settings.chat, DEFAULTS.chat, '前の版になかった項目は、はじめの値');
    assert.equal(backups().length, 1);
    assert.match(backups()[0], /^settings-0\.0\.1-\d{14}\.json$/);
    assert.equal(fs.readFileSync(path.join(dir, 'backups', backups()[0]), 'utf8'), old);
    fs.writeFileSync(file, JSON.stringify({ appVersion: '../../x' }));
    new Config(dir).load();
    assert.equal(backups().filter((f) => f.startsWith('settings-old-')).length, 1, '版の文字は、そのまま名前に使わない');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('更新: 開いたままの画面は、版が変わったときだけ読み込み直す', async () => {
  const { keepFresh } = await import('../public/shared/version.js');
  let n = 0;
  const seen = ['0.9.0', '0.9.0', undefined, '0.9.1', '0.9.1'].map((v) => keepFresh(v, () => n++));
  assert.deepEqual([seen, n], [[false, false, false, true, false], 1]);
});

// 設定は「はじめの値(DEFAULTS)にある項目」しか保存されない。
// コードや操作パネルが書きこむ項目が DEFAULTS にないと、黙って捨てられてしまうので、ここで見張る
test('コードとパネルが書きこむ設定の項目は、すべて DEFAULTS にある', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const root = path.resolve(import.meta.dirname, '..');
  const has = (p) => {
    let o = DEFAULTS;
    for (const k of p.split('.')) {
      if (o === null) return true; // 形を決めていない項目(中は自由)
      if (!o || typeof o !== 'object' || !(k in o)) return false;
      o = o[k];
    }
    return true;
  };
  const files = [];
  const walk = (d) => {
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, f.name);
      if (f.isDirectory()) walk(p);
      else if (/\.(js|html)$/.test(f.name)) files.push(p);
    }
  };
  walk(path.join(root, 'src'));
  walk(path.join(root, 'public'));
  const missing = [];
  let checked = 0;
  for (const f of files) {
    const t = fs.readFileSync(f, 'utf8');
    const check = (p) => {
      checked++;
      if (!has(p)) missing.push(`${p}(${path.relative(root, f)})`);
    };
    for (const m of t.matchAll(/data-set="([\w.]+)"/g)) check(m[1]);
    for (const m of t.matchAll(/(?:settings|this\.s)\.(\w+)\.(\w+)/g)) if (m[1] in DEFAULTS) check(`${m[1]}.${m[2]}`);
    for (const m of t.matchAll(/update\(\{\s*(\w+):\s*\{([^}]*)\}/g)) for (const k of m[2].matchAll(/(\w+):/g)) check(`${m[1]}.${k[1]}`);
  }
  assert.ok(checked > 50, `調べた数が少なすぎる(${checked})`);
  assert.deepEqual(missing, []);
});

test('ゲームのファイル: 決まった項目だけを受けとる。1つの exe は1つのゲームにだけ書いてある', () => {
  const ok = { name: 'スト6', category: 'Street Fighter 6', exe: ['StreetFighter6.exe'], genre: 'fighting', by: 'だれか', checked: '2026-12-30', note: '' };
  delete ok.note;
  assert.equal(checkGame(ok), ok);
  for (const [bad, why] of [
    [[], /\{ \}/], [{ ...ok, url: 'https://example.com' }, /知らない項目/], [{ ...ok, run: 'x' }, /知らない項目/], [{ ...ok, name: '' }, /name/], [{ ...ok, name: 'a\nb' }, /name/],
    [{ ...ok, exe: ['C:\\x\\a.exe'] }, /exe/], [{ ...ok, exe: ['../a.exe'] }, /exe/], [{ ...ok, exe: ['a.bat'] }, /exe/], [{ ...ok, exe: [] }, /exe/], [{ ...ok, exe: ['Explorer.EXE'] }, /ゲームではない/],
    [{ ...ok, genre: '../x' }, /genre/], [{ ...ok, checked: '2026-13-40' }, /checked/], [{ ...ok, by: 'a\u202eb' }, /by/],
  ]) assert.throws(() => checkGame(bad), why, JSON.stringify(bad));
  const exes = knownGames().map((g) => g.exe.toLowerCase());
  assert.equal(new Set(exes).size, exes.length);
  assert.ok(exes.length >= 36 && exes.includes('streetfighter6.exe'));
  const files = fs.readdirSync(new URL('../games/', import.meta.url)).filter((n) => n.endsWith('.json'));
  assert.equal(builtinGames().length, files.length, 'どのファイルも形が正しい');
  assert.ok(builtinGames().every((g) => g.by && g.checked !== undefined));
});

test('ゲームのファイル: 読みこむ・置きかえる・外す。自分で足したものが先', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-games-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const config = { settings: { game: { mappings: [{ exe: 'Mine.exe', name: '自分', category: 'My Game', genre: 'puzzle' }] } } };
  const games = new Games({ config, userDir: path.join(dir, 'games') });
  const file = (o) => JSON.stringify({ name: 'つぎ', category: 'つぎのゲーム', exe: ['Next.exe'], genre: 'rpg', ...o });
  const { id } = games.add(`\ufeff${file()}`, ['rpg']);
  assert.match(id, /^g-[0-9a-f]{8}$/);
  assert.equal(games.genreOf('つぎのゲーム'), 'rpg');
  assert.equal(games.genreOf('my game'), 'puzzle');
  assert.equal(findGame(new Set(['next.exe']), games.own()).name, 'つぎ');
  games.add(file({ name: 'つぎ2' }), ['rpg']);
  assert.deepEqual(games.mine.map((g) => g.name), ['つぎ2']);
  assert.throws(() => games.add(file({ genre: 'none' }), ['rpg']), /知らないジャンル/);
  assert.throws(() => games.add('{', []), /JSON/);
  assert.throws(() => games.remove('../x'), /見つかりません/);
  games.remove(id);
  assert.equal(new Games({ config, userDir: path.join(dir, 'games') }).mine.length, 0);
});
