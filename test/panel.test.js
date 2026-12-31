// 操作パネルの画面の作り。メニューの項目と、カードの名前が食いちがうと、開けない画面ができてしまう
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { ITEMS, WORDS, plain, search } from '../public/panel/menu.js';

const dir = new URL('../public/panel/', import.meta.url);
const read = (name) => readFileSync(new URL(name, dir), 'utf8');
const html = read('index.html');
const paths = ITEMS.flatMap((i) => i.pages.map(([p]) => p));
const sections = new Map([...html.matchAll(/<section class="tab" id="tab-(\w+)"[^>]*>([\s\S]*?)<\/section>/g)].map((m) => [m[1], m[2]]));

test('メニューの項目には、かならず中身のカードがあり、どのカードもメニューから開ける', () => {
  assert.equal(new Set(paths).size, paths.length, '同じ画面が2か所にない');
  assert.deepEqual([...new Set(paths.map((p) => p.split('/')[0]))].sort(), [...sections.keys()].sort());
  for (const [tab, inside] of sections) {
    const pages = new Set([...inside.matchAll(/data-page="([\w*]+)"/g)].map((m) => m[1]).filter((p) => p !== '*'));
    assert.deepEqual([...pages].map((p) => `${tab}/${p}`).sort(), paths.filter((p) => p.startsWith(`${tab}/`)).sort(), tab);
    for (const [card] of inside.matchAll(/<div class="card[^>]*>/g)) assert.match(card, /data-page="/, `${tab}: ${card}`);
  }
});

test('ページの中へのリンクと、画面を移る処理は、メニューにある所を指している', () => {
  const known = new Set(paths);
  for (const [, to] of html.matchAll(/href="#([^"]+)"/g)) assert.ok(known.has(to), to);
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.js'))) {
    for (const [, tab, page] of read(file).matchAll(/\bgo\('(\w+)', '(\w+)'\)/g)) assert.ok(known.has(`${tab}/${page}`), `${file}: ${tab}/${page}`);
  }
});

test('さがす: やりたいことの言葉から、その画面が先頭に出る', () => {
  for (const p of Object.keys(WORDS)) assert.ok(paths.includes(p), p);
  const list = ITEMS.flatMap((i) => i.pages.map(([path, name]) => ({ path, text: i.pages.length > 1 ? name : i.label, words: WORDS[path], level: 0 })));
  const first = (typed) => search(list, typed)[0]?.path;
  const wants = { アバター: 'software/face', あばたー: 'software/face', vseeface: 'software/face', カメラ: 'software/face', マイク: 'software/sound', 音量: 'software/sound', 時計: 'overlay/look', ﾚｲｱｳﾄ: 'overlay/layout', ずんだもん: 'tts/voice', 送り先: 'software/main', 録画の場所: 'software/main', スパチャ: 'overlay/alerts', 'ツイッチ ログイン': 'links/twitch', ラグ: 'review/load', スマホ: 'links/phone' };
  for (const [typed, path] of Object.entries(wants)) assert.equal(first(typed), path, typed);
  assert.deepEqual(search(list, '  '), []);
  assert.deepEqual(search(list, 'ありえない言葉'), []);
  assert.equal(plain('ＯＢＳ ・ カメラ'), 'obsかめら');
});

test('同じ id が2つない。部品が探す id は、画面にある', () => {
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length);
  const made = new Set([...readdirSync(dir).filter((f) => f.endsWith('.js')).map(read).join('\n').matchAll(/\bid: '([\w-]+)'/g)].map((m) => m[1]));
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.js') && !['phone.js'].includes(f))) {
    for (const [, id] of read(file).matchAll(/\$\('#([\w-]+)'\)/g)) assert.ok(ids.includes(id) || made.has(id), `${file}: #${id}`);
  }
});

test('使い方で出し分けるもの: 知っている使い方だけ。録画だけの人の言葉に「配信」を残さない', () => {
  for (const [, list] of html.matchAll(/data-use="([^"]*)"/g)) for (const use of list.split(' ')) assert.ok(['stream', 'record', 'watch'].includes(use), list);
  for (const [, text] of html.matchAll(/data-record="([^"]*)"/g)) assert.ok(text && !text.includes('配信'), text);
  // data-record の中身は丸ごと置きかわるので、部品を入れない(印のための空の要素も)
  for (const [, , inner] of html.matchAll(/<(\w+)[^>]*\sdata-record="[^"]*"[^>]*>([\s\S]*?)<\/\1>/g)) assert.ok(!inner.includes('<'), inner);
});

test('個人情報とデータの扱い: YouTube と Twitch の決まりで要る案内があり、いつでも開ける', () => {
  const text = read('privacy.md');
  for (const link of ['https://www.youtube.com/t/terms', 'https://policies.google.com/privacy', 'https://security.google.com/settings/security/permissions', 'https://www.twitch.tv/settings/connections']) {
    assert.ok(text.includes(`](${link})`), link);
    assert.ok(html.includes(`href="${link}"`), `ログインの画面にも: ${link}`);
  }
  assert.match(text, /YouTube API Services/);
  assert.match(html.slice(html.indexOf('id="menu"'), html.indexOf('</nav>')), /privacy\.html/);
  for (const line of text.split('\n')) assert.ok(!/^(\||\d+\.|###|\s+-|>)/.test(line), `privacy.js が読めない書き方: ${line}`);
});

test('X の有料のボタンは、どれも data-xapi の中にある(初めは出さない)', () => {
  const at = [...html.matchAll(/<div class="bare" data-xapi>/g)].map((m) => {
    let depth = 0;
    for (const t of html.slice(m.index).matchAll(/<div\b|<\/div>/g)) if ((depth += t[0] === '</div>' ? -1 : 1) === 0) return [m.index, m.index + t.index];
    return [0, 0];
  });
  const paid = [...html.matchAll(/<button[^>]*data-paid="x"[^>]*>/g)];
  assert.equal(paid.length, 3);
  for (const b of paid) assert.ok(b[0].includes('data-xapi') || at.some(([a, z]) => a < b.index && b.index < z), b[0]);
});
