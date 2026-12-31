// 知っているゲームの一覧。1つのゲームに1つのファイル。
// games/*.json(本体に入っているもの)と、data/games/*.json(パネルで読みこんだもの)。
// ファイルに書けるのは決まった項目だけ。プログラム・場所(フォルダ)・URL は書けない
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { APP_ROOT } from '../config.js';
import { createLogger } from '../util/log.js';

const log = createLogger('ゲーム');
const DIR = path.join(APP_ROOT, 'games');
const MAX_BYTES = 4000;
const MAX_FILES = 500;
const KEYS = ['name', 'category', 'exe', 'genre', 'by', 'checked', 'note'];
const ID = /^[a-z0-9-]{1,60}$/;
// eslint-disable-next-line no-control-regex
const LINE = /^[^\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069]+$/;
const EXE = /^[^\\/:*?"<>|]{1,100}\.exe$/i;

const text = (v, max) => typeof v === 'string' && v.trim() !== '' && v.length <= max && LINE.test(v);
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

// Windows の部品や、いつも動いているもの。これをゲームとして足すと、いつもそのゲームになってしまう
const NOT_GAMES = new Set(['explorer.exe', 'svchost.exe', 'dwm.exe', 'csrss.exe', 'system.exe', 'node.exe', 'powershell.exe', 'cmd.exe', 'conhost.exe', 'msedge.exe', 'chrome.exe', 'firefox.exe', 'steam.exe', 'steamwebhelper.exe', 'epicgameslauncher.exe', 'discord.exe', 'obs64.exe']);

// 形を確かめる。まちがいがあれば、理由を書いて投げる
export function checkGame(d) {
  if (d === null || typeof d !== 'object' || Array.isArray(d)) throw new Error('中身が { } の形になっていません');
  const extra = Object.keys(d).find((k) => !KEYS.includes(k));
  if (extra !== undefined) throw new Error(`知らない項目「${extra.slice(0, 40)}」があります`);
  if (!text(d.name, 40)) throw new Error('name(タイトルに入れる短い名前)がないか、長すぎます');
  if (!text(d.category, 140)) throw new Error('category(Twitch のカテゴリーの名前)がないか、長すぎます');
  if (!Array.isArray(d.exe) || !d.exe.length || d.exe.length > 10) throw new Error('exe は、プログラムの名前を10個までの [ ] で書いてください');
  for (const e of d.exe) {
    if (!text(e, 104) || !EXE.test(e)) throw new Error('exe は、「Game.exe」のような名前だけを書いてください(フォルダは書けません)');
    if (NOT_GAMES.has(e.toLowerCase())) throw new Error(`「${e}」は、ゲームではないので使えません`);
  }
  if (d.genre !== undefined && !(typeof d.genre === 'string' && /^[a-z0-9-]{1,40}$/.test(d.genre))) throw new Error('genre は、layouts/genre にある名前(英小文字)で書いてください');
  if (d.by !== undefined && !text(d.by, 40)) throw new Error('by(作った人の名前)が長すぎます');
  if (d.note !== undefined && !text(d.note, 200)) throw new Error('note(ひとこと)が長すぎます');
  if (d.checked !== undefined && d.checked !== null && !(/^\d{4}-\d{2}-\d{2}$/.test(d.checked) && !Number.isNaN(Date.parse(d.checked)))) throw new Error('checked は、確かめた日を「2026-12-30」の形で書いてください。確かめていなければ null にします');
  return d;
}

function parse(textValue) {
  if (Buffer.byteLength(textValue) > MAX_BYTES) throw new Error('ファイルが大きすぎます');
  try {
    return checkGame(JSON.parse(textValue.replace(/^\ufeff/, '')));
  } catch (err) {
    throw err instanceof SyntaxError ? new Error('JSON の書き方がまちがっています') : err;
  }
}

function readDir(dir) {
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((n) => n.endsWith('.json') && ID.test(n.slice(0, -5))).sort().slice(0, MAX_FILES);
  } catch {
    return []; // まだ1つもない
  }
  return files.flatMap((n) => {
    try {
      const file = path.join(dir, n);
      if (fs.statSync(file).size > MAX_BYTES) throw new Error('ファイルが大きすぎます');
      return [{ id: n.slice(0, -5), ...parse(fs.readFileSync(file, 'utf8')) }];
    } catch (err) {
      log.warn(`${n} は使いません: ${err.message}`);
      return [];
    }
  });
}

// 1つの exe に1行の形にする(見分けるときに使う)
const flat = (list) => list.flatMap((g) => g.exe.map((exe) => ({ exe, name: g.name, category: g.category, ...(g.genre ? { genre: g.genre } : {}) })));

let builtin = null;
export const builtinGames = () => (builtin ??= readDir(DIR));
export const knownGames = () => flat(builtinGames());

export class Games {
  // userDir: パネルで読みこんだ分の置き場所。null なら使わない(お試し用)
  constructor({ config, userDir = null }) {
    Object.assign(this, { config, userDir });
    this.mine = userDir ? readDir(userDir) : [];
  }

  // 見分ける順。パネルの表 → 読みこんだファイル → 本体
  own() {
    return [...(this.config.settings.game.mappings || []), ...flat(this.mine)];
  }

  all() {
    return [...this.own(), ...knownGames()];
  }

  genreOf(category) {
    return this.all().find((g) => g.genre && same(g.category || g.name, category))?.genre || null;
  }

  // パネルの「ファイルで足す」。同じカテゴリーのものがあれば置きかえる
  add(textValue, genres = []) {
    if (!this.userDir) throw new Error('お試しでは使えません');
    const g = parse(String(textValue || ''));
    if (g.genre && !genres.includes(g.genre)) throw new Error(`知らないジャンル「${g.genre}」です`);
    const plain = g.category.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50).replace(/-$/, '');
    const hash = createHash('sha256').update(g.category.toLowerCase()).digest('hex').slice(0, 8);
    const id = this.mine.find((x) => same(x.category, g.category))?.id || `${plain || 'g'}-${hash}`; // 番号つきなので、Windows で使えない名前(con など)にならない
    if (!this.mine.some((x) => x.id === id) && this.mine.length >= MAX_FILES) throw new Error('読みこめる数をこえています');
    fs.mkdirSync(this.userDir, { recursive: true });
    fs.writeFileSync(path.join(this.userDir, `${id}.json`), `${JSON.stringify(g, null, 2)}\n`);
    this.mine = readDir(this.userDir);
    return { id, ...g };
  }

  remove(id) {
    if (!this.userDir || !this.mine.some((g) => g.id === id)) throw new Error('そのゲームは見つかりません');
    fs.renameSync(path.join(this.userDir, `${id}.json`), path.join(this.userDir, `${id}.json.bak`));
    this.mine = readDir(this.userDir);
  }
}
