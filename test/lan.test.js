// スマホ(自分の PC 以外)からの接続: 合言葉つきのリンクで開いた端末だけが使える
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startHub } from '../src/main.js';
import { waitFor } from './helpers/wait.js';

process.env.HUB_QUIET = '1';
const address = Object.values(os.networkInterfaces()).flat().find((a) => a && !a.internal && a.family === 'IPv4')?.address;

test('スマホの設定は、開き直さなくても効く。オフにすると、つながっているスマホも切れる', { skip: !address && 'LAN のアドレスがない' }, async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-lan-'));
  const port = 21000 + Math.floor(Math.random() * 800);
  let opened = 0;
  const hub = await startHub({ dataDir, port, demo: true, onPhone: () => (opened += 1) });
  t.after(() => hub.close());
  const k = encodeURIComponent(hub.config.getSecret('panelToken'));
  const phone = () => fetch(`http://${address}:${port}/panel/phone.html?k=${k}`, { redirect: 'manual' }).then((r) => r.status, () => 'つながらない');
  assert.equal(await phone(), 'つながらない');
  hub.config.update({ server: { lan: true } });
  await waitFor(async () => (await phone()) === 302);
  assert.ok(opened >= 1);
  assert.ok(hub.srv.lanAddresses().includes(await hub.srv.phoneAddress()));
  const events = await fetch(`http://${address}:${port}/events?topics=state&k=${k}`);
  const cut = (async () => { for await (const _ of events.body); })().then(() => 'end', () => 'cut');
  hub.config.update({ server: { lan: false } });
  assert.match(await cut, /end|cut/);
  assert.equal(await phone(), 'つながらない');
  assert.equal((await fetch(`http://127.0.0.1:${port}/panel/`)).status, 200);
});

test('スマホ: 合言葉つきのリンクから開ける。合言葉がなければ、保存されないページで断る', { skip: !address && 'LAN のアドレスがない' }, async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-lan-'));
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ server: { lan: true } }));
  const port = 20000 + Math.floor(Math.random() * 800);
  const hub = await startHub({ dataDir, port, demo: true });
  t.after(() => hub.close());
  const token = hub.config.getSecret('panelToken');
  const get = (p, headers = {}) => fetch(`http://${address}:${port}${p}`, { headers, redirect: 'manual' });

  for (const r of [await get('/panel/phone.html'), await get('/panel/phone.html?k=chigau'), await get('/panel/phone.html', { Cookie: 'hub_token=chigau' })]) {
    assert.equal(r.status, 403);
    assert.match(r.headers.get('content-type'), /^text\/html/);
    const text = await r.text();
    assert.match(text, /QR コード/);
    assert.ok(!text.includes(token));
  }

  const first = await get(`/panel/phone.html?k=${encodeURIComponent(token)}`);
  assert.equal(first.status, 302);
  assert.equal(first.headers.get('location'), '/panel/phone.html');
  // Strict だと、カメラや LINE などのアプリから開いたときに Cookie が送られず、開けない
  assert.match(first.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
  const Cookie = first.headers.get('set-cookie').split(';')[0];
  assert.equal((await get('/panel/phone.html', { Cookie })).status, 200);

  // 知らせの通り道: 頼んだ話題がそのまま届く(送り直しで topics が落ちると、スマホにチャットが出ない)
  const events = async (headers, k) => {
    const stop = new AbortController();
    const r = await fetch(`http://${address}:${port}/events?topics=state,chat,settings&k=${encodeURIComponent(k)}`, { headers, redirect: 'follow', signal: stop.signal });
    let got = '';
    setTimeout(() => stop.abort(), 1500);
    setTimeout(() => {
      hub.bus.publish('chat', { id: 'c1', platform: 'twitch', user: { name: 'テスト' }, parts: [{ type: 'text', text: 'スマホに届く' }], text: 'スマホに届く', time: 1 });
      hub.bus.publish('settings', { settings: {} });
    }, 100);
    const text = new TextDecoder();
    try {
      for await (const c of r.body) if ((got += text.decode(c, { stream: true })).includes('event: settings')) break;
    } catch {
      // 時間切れ
    }
    stop.abort();
    return { status: r.status, got };
  };
  const phone = await events({ Cookie }, token);
  assert.equal(phone.status, 200);
  assert.match(phone.got, /event: chat-history/);
  assert.match(phone.got, /event: chat\n.*スマホに届く/);
  assert.match(phone.got, /event: settings/);
  assert.equal((await fetch(`http://${address}:${port}/events?topics=chat&k=chigau`)).status, 403);

  // Cookie だけでは操作できない(ほかのサイトからのこっそり操作を防ぐ)
  const post = await fetch(`http://${address}:${port}/api/mic/toggle`, { method: 'POST', headers: { Cookie, 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(post.status, 403);
});
