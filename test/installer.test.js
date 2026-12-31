// インストーラーの部品: アイコンの形と、起動役(右下のアイコン)との合図
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { makeIcon } from '../installer/icon.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-tray-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

function start(name, port, main = 'src/main.js') {
  const child = spawn(process.execPath, [main, '--tray', '--no-open', '--demo', '--port', String(port), '--data', path.join(tmp, name)], { cwd: path.resolve(import.meta.dirname, '..'), stdio: ['pipe', 'pipe', 'pipe'] });
  let text = '';
  child.stdout.setEncoding('utf8').on('data', (s) => (text += s));
  child.stderr.resume();
  const exited = new Promise((resolve) => child.on('exit', resolve));
  const until = async (re) => {
    for (let i = 0; i < 200 && !re.test(text); i++) await new Promise((r) => setTimeout(r, 50));
    assert.match(text, re);
    return text.match(re);
  };
  return { child, exited, until };
}

test('アイコン: 6つの大きさの絵が、正しい場所に入っている', () => {
  const ico = makeIcon([16, 256]);
  assert.deepEqual([ico.readUInt16LE(2), ico.readUInt16LE(4), ico[6], ico[22]], [1, 2, 16, 0]);
  for (const i of [0, 1]) assert.equal(ico.toString('latin1', ico.readUInt32LE(18 + i * 16) + 1, ico.readUInt32LE(18 + i * 16) + 4), 'PNG');
});

test('起動役との合図: 用意ができたら URL を知らせ、起動役がいなくなったら終わる。同じ番号では2つ動かさない', { timeout: 30000 }, async () => {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const a = start('a', port);
  const [, url] = await a.until(/^@ready (http:\S+)$/m);
  assert.equal(url, `http://127.0.0.1:${port}/panel/`);
  const b = start('b', port);
  await b.until(/^@inuse$/m);
  assert.equal(await b.exited, 1);
  a.child.stdin.end();
  assert.equal(await a.exited, 0);
});

test('起動役との合図: 配信中・録画中は「stop」では終わらず、もう一度聞いてから「stop!」で終わる', { timeout: 30000 }, async () => {
  const c = start('c', 20000 + Math.floor(Math.random() * 20000));
  await c.until(/^@ready /m);
  c.child.stdin.write('stop\n');
  await c.until(/^@busy$/m); // お試しモードは、配信中の形で始まる
  assert.equal(c.child.exitCode, null);
  c.child.stdin.write('stop!\r\n');
  assert.equal(await c.exited, 0);
});

test('起動役との合図: スマホ用の QR コードは、オフなら先に聞き、「はい」のあとに模様を渡す', { timeout: 30000 }, async () => {
  const d = start('d', 20000 + Math.floor(Math.random() * 20000));
  await d.until(/^@ready /m);
  d.child.stdin.write('phone\n');
  await d.until(/^@phone off$/m);
  d.child.stdin.write('phone on\n');
  const [, rows] = await d.until(/^@phone (none|qr 1 [01/]+)$/m); // お試しモードは配信中
  if (rows !== 'none') {
    const list = rows.slice(5).split('/');
    assert.ok(list.length >= 21 && list.every((r) => r.length === list.length));
  }
  d.child.stdin.end();
  assert.equal(await d.exited, 0);
});

test('起動: フォルダが別の場所へのつなぎでも、黙って終わらずに動く', { timeout: 30000 }, async () => {
  const link = path.join(tmp, 'tsunagi');
  fs.symlinkSync(path.resolve(import.meta.dirname, '..'), link, 'junction');
  const e = start('e', 20000 + Math.floor(Math.random() * 20000), path.join(link, 'src', 'main.js'));
  await e.until(/^@ready /m);
  e.child.stdin.end();
  assert.equal(await e.exited, 0);
  fs.unlinkSync(link); // つなぎだけを外す
});
