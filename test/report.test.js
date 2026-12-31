// 記録のファイル・想定外のエラー・困ったときの情報
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { guard, LogFile } from '../src/util/logfile.js';
import { createLogger } from '../src/util/log.js';
import { hidePerson, Reporter } from '../src/report.js';
import { Config } from '../src/config.js';
import { Bus } from '../src/bus.js';

process.env.HUB_QUIET = '1';
const log = createLogger('見本');
const temp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-log-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('記録のファイル: 日ごとに分け、鍵は伏せ、14日分だけ残す。多すぎる日は途中でやめる', (t) => {
  const dir = path.join(temp(t), 'logs');
  fs.mkdirSync(dir);
  for (let i = 1; i <= 20; i++) fs.writeFileSync(path.join(dir, `2026-11-${String(i).padStart(2, '0')}.log`), 'x');
  fs.writeFileSync(path.join(dir, 'memo.txt'), '人が置いたもの');
  let now = new Date(2027, 0, 1, 23, 59);
  const file = new LogFile({ dir, secrets: () => ['himitsu-no-kagi', 'abc', undefined], maxBytes: 3000, now: () => now }).start();
  t.after(() => file.close());
  log.warn('送れません himitsu-no-kagi abc', new Error('だめ himitsu-no-kagi'));
  now = new Date(2027, 0, 2, 0, 1);
  log.error('次の日', new Error('わけ'));
  const read = (day) => fs.readFileSync(path.join(dir, `${day}.log`), 'utf8');
  assert.match(read('2027-01-01'), /注意 見本: 送れません \(伏せました\) abc \(だめ \(伏せました\)\)/);
  assert.match(read('2027-01-02'), /エラー 見本: 次の日 \(わけ\)\n\s+at /, 'どこで起きたかも残す');
  const names = fs.readdirSync(dir);
  assert.equal(names.filter((n) => n.endsWith('.log')).length, 14);
  assert.ok(names.includes('memo.txt') && names.includes('2027-01-01.log') && !names.includes('2026-11-01.log'));
  for (let i = 0; i < 200; i++) log.info('くり返し'.repeat(5));
  assert.ok(fs.statSync(path.join(dir, '2027-01-02.log')).size < 3300);
  assert.match(read('2027-01-02'), /今日はここまで/);
  file.close();
  const size = fs.statSync(path.join(dir, '2027-01-01.log')).size;
  log.info('閉じたあと');
  assert.equal(fs.statSync(path.join(dir, '2027-01-01.log')).size, size);
});

test('記録のファイル: 書けない場所でも、エラーにしない', (t) => {
  const dir = temp(t);
  fs.writeFileSync(path.join(dir, 'logs'), 'フォルダではない');
  const file = new LogFile({ dir: path.join(dir, 'logs') }).start();
  t.after(() => file.close());
  log.info('書けない');
});

test('想定外のエラー: 動き続ける。1分に20回続いたら、1回だけ片づけて終わる', () => {
  let now = 0;
  let gave = 0;
  const said = [];
  const caught = guard({ log: { error: (m) => said.push(m) }, give: () => (gave += 1), now: () => now });
  for (let i = 0; i < 19; i++) caught(new Error('x'));
  assert.equal(gave, 0);
  now += 61000;
  caught('文字だけのこともある');
  assert.equal(gave, 0, '前の分は数えない');
  for (let i = 0; i < 30; i++) caught(new Error('x'));
  assert.equal(gave, 1);
  assert.match(said.at(-1), /動き続けます/);
});

test('困ったときの情報: 名前・メール・フォルダ・IP を伏せる。この PC の中の番号と版は残す', () => {
  const t = hidePerson('C:\\Users\\Taro\\a.mp4 と C:\\Users\\Hanako\\b。file:///C:/Users/Hanako/c.js。taro さん、はなこ、a.b@example.com、192.168.1.5、http://127.0.0.1:8910、Edge 150.0.3712.55、10.0.26300、DESKTOP-ABC', { names: ['はなこ', '', 'ab'], user: 'Taro', home: 'C:\\Users\\Taro', host: 'desktop-abc' });
  assert.equal(t, '(ユーザーのフォルダ)\\a.mp4 と C:\\Users\\(ユーザー名)\\b。file:///C:/Users/(ユーザー名)/c.js。(ユーザー名) さん、(名前)、(メールアドレス)、(IP アドレス)、http://127.0.0.1:8910、Edge 150.0.3712.55、10.0.26300、(PC の名前)');
});

test('困ったときの情報: PC と配信の様子と記録が入り、鍵は入らない', async (t) => {
  const config = new Config(temp(t)).load();
  config.setSecret('youtubeStreamKey', 'abcd-efgh-himitsu');
  config.update({ twitch: { displayName: 'はいしんしゃ' } });
  const studio = { state: () => ({ ready: true, open: true, page: { video: true, mic: false, error: null }, sound: true, way: 'prefer-software', heavy: true, rate: 0.8, outs: [{ name: 'YouTube', state: 'failed', error: '断られました' }], recordNote: null }) };
  const r = new Reporter({
    config, bus: new Bus(), studio, software: { id: 'studio', name: 'かんたん配信', connected: true }, guide: { view: async () => ({ ffmpeg: { text: 'ffmpeg があります' } }) }, installed: true,
    tools: { graphics: async () => ['Intel UHD / ドライバー 31.0.101.4502'], browserVersion: async () => '150.0.1.2', findBrowser: () => 'C:\\x\\msedge.exe', recentLogs: () => [{ time: '2027-01-01T00:00:00Z', level: 'warn', scope: '送り先', message: 'はいしんしゃ abcd-efgh-himitsu' }] },
  });
  const text = await r.text();
  for (const word of ['インストーラー', 'Intel UHD', '31.0.101.4502', 'msedge.exe', '圧縮: CPU / PC が追いついていない / 回線に合わせて 80%', 'YouTube failed(断られました)', '送り先: (名前) (伏せました)', 'ここに書いてください']) assert.ok(text.includes(word), `${word}\n${text}`);
  assert.ok(!text.includes('himitsu') && !text.includes('はいしんしゃ'));
  // 準備で止まっているときは、どこで、なぜ止まったか
  r.studio = { state: () => ({ ...studio.state(), ready: false, page: { step: 'pick', stepWhy: 'game: NotReadableError x' } }) };
  assert.match(await r.text(), /準備中\(映すものを選ぶのを待っている。game: NotReadableError x\)/);
});
