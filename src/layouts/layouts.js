// ゲームごとのレイアウト。layouts/ の設定ファイルを「型 → ジャンル → タイトル」の順に重ねる。
// パネルで直した分は data/layouts/ に置き、同じ名前のファイルのすぐ上に重ねる。
// 第三者が書いたファイルも読むので、決まった名前と、画面の中におさまる数字だけを受け取る。
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { createLogger } from '../util/log.js';
import { knownGames } from '../game/games.js';

const log = createLogger('レイアウト');
const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'layouts');

export const DISPLAYS = { horizontal: [1920, 1080], vertical: [1080, 1920] };
const SLOTS = ['game', 'avatar', 'heart']; // 配信ソフトが置くもの
export const PARTS = ['title', 'input', 'clock', 'mr', 'viewers', 'chat', 'alerts', 'note', 'cover']; // このツールのページが置くもの
const PLAY_ONLY = { input: null, note: null, cover: null }; // 離席中は、書かなければ出さないもの
const KINDS = ['type', 'genre', 'title'];
const PARENT = { genre: 'type', title: 'genre' };
const BASE_TYPE = 'framed';
const builtinGenre = (category) => knownGames().find((g) => g.genre && sameName(g.category, category))?.genre;
const ID = /^[a-z0-9-]{1,40}$/;
const MAX_BYTES = 20000;
const MIN_SIDE = 16;
const MAX_CATEGORIES = 100;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isText = (v, max) => typeof v === 'string' && v.trim() !== '' && v.length <= max;

function onlyKeys(obj, allowed, where) {
  const extra = Object.keys(obj).find((k) => !allowed.includes(k));
  if (extra !== undefined) throw new Error(`${where}に、知らない項目「${extra.slice(0, 40)}」があります`);
}

function checkRect(r, [w, h], where) {
  if (!Array.isArray(r) || r.length !== 4 || !r.every(Number.isInteger)) throw new Error(`${where}は、[左, 上, 幅, 高さ] の4つの整数で書いてください`);
  if (r[0] < 0 || r[1] < 0 || r[2] < MIN_SIDE || r[3] < MIN_SIDE || r[0] + r[2] > w || r[1] + r[3] > h) {
    throw new Error(`${where}が、${w}×${h} の画面からはみ出しているか、小さすぎます`);
  }
}

// 見せ方。部品ごとに、下地・濃さ・字の大きさ・消えるまでの秒数・文。null は「パネルの設定のまま」
const whole = (min, max) => [(v) => Number.isInteger(v) && v >= min && v <= max, `${min}〜${max} の整数`];
const LOOKS = {
  clear: [(v) => typeof v === 'boolean', 'true か false'],
  opacity: whole(10, 100),
  size: whole(12, 60),
  sec: whole(0, 600),
  text: [(v) => typeof v === 'string' && v.length <= 60, '60字までの文'],
};
const LOOK_OF = { chat: ['clear', 'opacity', 'size', 'sec'], note: ['clear', 'opacity', 'text'], cover: ['text'], input: ['opacity'], alerts: ['opacity'] };

function checkLook(look, where) {
  if (!isObject(look)) throw new Error(`${where} が { } の形になっていません`);
  onlyKeys(look, PARTS, where);
  for (const [part, v] of Object.entries(look)) {
    if (!isObject(v)) throw new Error(`${where} の ${part} が { } の形になっていません`);
    onlyKeys(v, LOOK_OF[part] || ['clear', 'opacity'], `${where} の ${part}`);
    for (const [k, x] of Object.entries(v)) if (x !== null && !LOOKS[k][0](x)) throw new Error(`${where} の ${part} の ${k} は、${LOOKS[k][1]}で書いてください`);
  }
}

function checkPlaces({ frames, parts, look }, size, where) {
  if (look !== undefined) checkLook(look, `${where} の look`);
  if (frames !== undefined) {
    if (!Array.isArray(frames) || frames.length > 12) throw new Error(`${where} の frames は、枠を12個までの [ ] で書いてください`);
    frames.forEach((r, i) => checkRect(r, size, `${where} の frames の${i + 1}つ目`));
  }
  if (parts !== undefined) {
    if (!isObject(parts)) throw new Error(`${where} の parts が { } の形になっていません`);
    onlyKeys(parts, PARTS, `${where} の parts`);
    for (const [k, r] of Object.entries(parts)) if (r !== null) checkRect(r, size, `${where} の parts の ${k}`);
  }
}

// 形を確かめる。まちがいがあれば、理由を書いて投げる
export function checkLayout(data, kind) {
  if (!isObject(data)) throw new Error('中身が { } の形になっていません');
  onlyKeys(data, ['name', 'horizontal', 'vertical', ...(kind === 'type' ? [] : ['categories', PARENT[kind]])], 'ファイル');
  if (!isText(data.name, 60)) throw new Error('name(名前)がないか、長すぎます');
  if (kind === 'title') {
    if (!data.categories?.length) throw new Error('categories に、Twitch のカテゴリーの名前を1つは書いてください');
  }
  const up = PARENT[kind];
  if (data[up] !== undefined && !ID.test(data[up])) throw new Error(`${up} は、英小文字・数字・- で書いてください`);
  const c = data.categories;
  if (c !== undefined && (!Array.isArray(c) || c.length > MAX_CATEGORIES || !c.every((x) => isText(x, 140)))) throw new Error(`categories は、Twitch のカテゴリーの名前を${MAX_CATEGORIES}個までの [ ] で書いてください`);
  for (const [display, size] of Object.entries(DISPLAYS)) {
    const d = data[display];
    if (d === undefined) continue;
    if (!isObject(d)) throw new Error(`${display} が { } の形になっていません`);
    onlyKeys(d, [...SLOTS, 'frames', 'parts', 'afk', 'look'], display);
    for (const k of SLOTS) if (d[k] !== undefined && d[k] !== null) checkRect(d[k], size, `${display} の ${k}`);
    checkPlaces(d, size, display);
    if (d.afk === undefined) continue;
    if (!isObject(d.afk)) throw new Error(`${display} の afk が { } の形になっていません`);
    onlyKeys(d.afk, ['away', 'frames', 'parts', 'look'], `${display} の afk`);
    if (d.afk.away !== undefined) checkRect(d.afk.away, size, `${display} の afk の away`);
    checkPlaces(d.afk, size, `${display} の afk`);
  }
  return data;
}

const shown = (parts) => Object.fromEntries(PARTS.filter((k) => parts[k]).map((k) => [k, parts[k]]));
const filled = (look) => Object.fromEntries(Object.entries(look).map(([k, v]) => [k, Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null))]).filter(([, v]) => Object.keys(v).length));

// 下の段に書いてある所だけを置きかえる。null は「出さない」。
// 離席中(afk)は、それを書いた段までの並びから入力表示などを外し、ちがう所だけを置きかえたもの。
// あとの段が離席を書いていなければ、そのまま使う(ふだんの場所だけを動かしても、離席はずれない)
export function mergeLayouts(list) {
  const out = {};
  for (const [display, [w, h]] of Object.entries(DISPLAYS)) {
    const d = { game: null, avatar: null, heart: null, frames: [], parts: {}, look: {} };
    const away = (afk = {}) => ({ away: afk.away || d.game || [0, 0, w, h], frames: afk.frames || d.frames, parts: shown({ ...d.parts, ...PLAY_ONLY, ...afk.parts }), look: filled(afk.look || {}) });
    let afk = null;
    for (const layer of list) {
      if (!layer?.[display]) continue;
      const { parts, look, afk: a, ...rest } = layer[display];
      Object.assign(d, rest);
      Object.assign(d.parts, parts);
      for (const [k, v] of Object.entries(look || {})) d.look[k] = { ...d.look[k], ...v };
      if (a) afk = away(a);
    }
    out[display] = { ...d, parts: shown(d.parts), look: filled(d.look), afk: afk || away() };
  }
  return out;
}

// from から to にするために、書いておく所だけを取り出す
function changes(from, to) {
  const out = {};
  for (const k of [...SLOTS, 'frames']) if (!isDeepStrictEqual(from[k], to[k] ?? null)) out[k] = to[k] ?? null;
  const parts = {};
  for (const k of PARTS) if (!isDeepStrictEqual(from.parts[k] ?? null, to.parts[k] ?? null)) parts[k] = to.parts[k] ?? null;
  if (Object.keys(parts).length) out.parts = parts;
  const look = {};
  for (const k of PARTS) {
    const [a, b] = [from.look[k] || {}, to.look[k] || {}];
    for (const f of Object.keys(LOOKS)) if ((a[f] ?? null) !== (b[f] ?? null)) (look[k] ??= {})[f] = b[f] ?? null;
  }
  if (Object.keys(look).length) out.look = look;
  // 離席は、1か所でもちがえば丸ごと書く
  if (!isDeepStrictEqual(from.afk, to.afk)) out.afk = { ...to.afk, parts: Object.fromEntries(PARTS.map((k) => [k, to.afk.parts[k] ?? null])) };
  return Object.keys(out).length ? out : null;
}

const isCategory = (v) => isText(v, 140);
const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();

// 録画だけの人: ゲームを画面いっぱいに。顔は右下に小さく。だれも書かないチャットの欄などは出さない
export function gameOnly(view) {
  const h = view.horizontal;
  if (!h.game) return view; // 雑談など、ゲームのない並び
  const [W, H] = DISPLAYS.horizontal;
  const full = [0, 0, W, H];
  const bare = { frames: [], parts: {}, look: {} };
  return { ...view, horizontal: { ...bare, game: full, avatar: h.avatar && [W - 320, H - 320, 320, 320], heart: null, afk: { ...bare, away: full } } };
}

// かんたん配信の画面に出す並び。使い方と、顔の所に映すものに合わせる
export function studioView(view, { guide, studio }) {
  const v = guide.use === 'record' && studio.recordView === 'game' ? gameOnly(view) : view;
  return studio.face === 'none' ? withoutFace(v) : v;
}

// 顔の所に何も映さないとき: チャットが上か下にとなり合っていれば、そこまで広げる
export function withoutFace(view) {
  const widen = (d) => {
    const { avatar: a } = d;
    const c = d.parts?.chat;
    if (!a) return d;
    const out = { ...d, avatar: null };
    if (!c || Math.abs(c[0] + c[2] / 2 - (a[0] + a[2] / 2)) > 60) return out;
    const top = Math.min(c[1], a[1]);
    const bottom = Math.max(c[1] + c[3], a[1] + a[3]);
    const gap = bottom - top - c[3] - a[3];
    if (gap < 0 || gap > 60) return out;
    return { ...out, parts: { ...d.parts, chat: [c[0], top, c[2], bottom - top] } };
  };
  return { ...view, horizontal: widen(view.horizontal) };
}

// いまの並びを決めるもの。手で選んだ並びは、選んだときのゲームのあいだだけ使う。画面の共有中は、専用の並び
export function layoutWant({ layoutPick: p, game, screenShare }) {
  const category = game?.current?.category;
  return p && p.category === (category || '') ? { [p.kind]: p.id, category } : screenShare ? { genre: 'screen', category } : { category };
}

export class Layouts {
  // userDir: パネルで直した分の置き場所。null なら、覚えておくだけでファイルに書かない(お試し用)
  // genreOf: ゲームのファイル(games/)に書いてあるジャンル
  constructor({ dir = DIR, userDir = null, genreOf = builtinGenre } = {}) {
    this.dir = dir;
    this.genreOf = genreOf;
    this.userDir = userDir;
    this.memory = new Map();
    this.told = new Map(); // 同じまちがいを何度も記録しない
  }

  // 1つの段。user は、パネルで直した分
  read(kind, id, user = false) {
    if (!KINDS.includes(kind) || !ID.test(id)) return null;
    const rel = `${kind}/${id}.json`;
    if (user && !this.userDir) return this.memory.get(rel) || null;
    const name = `${user ? 'data/' : ''}layouts/${rel}`;
    let text;
    try {
      const file = path.join(user ? this.userDir : this.dir, rel);
      if (fs.statSync(file).size > MAX_BYTES) throw new Error('ファイルが大きすぎます');
      text = fs.readFileSync(file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      return this.refuse(name, err.message);
    }
    try {
      const data = checkLayout(JSON.parse(text), kind);
      this.told.delete(name);
      return data;
    } catch (err) {
      return this.refuse(name, err instanceof SyntaxError ? 'JSON の書き方がまちがっています' : err.message);
    }
  }

  refuse(name, reason) {
    if (this.told.get(name) !== reason) log.warn(`${name} は使いません: ${reason}`);
    this.told.set(name, reason);
    return null;
  }

  ids(kind) {
    const found = [...this.memory.keys()].filter((k) => k.startsWith(`${kind}/`)).map((k) => k.slice(kind.length + 1));
    for (const dir of [this.dir, this.userDir]) {
      try {
        if (dir) found.push(...fs.readdirSync(path.join(dir, kind)));
      } catch {
        // まだ1つもない
      }
    }
    return [...new Set(found.filter((n) => n.endsWith('.json')).map((n) => n.slice(0, -5)).filter((n) => ID.test(n)))].sort();
  }

  find(kind, category) {
    if (!category) return null;
    return this.ids(kind).find((id) => [this.read(kind, id), this.read(kind, id, true)].some((x) => x?.categories?.some((c) => sameName(c, category)))) || null;
  }

  genreFor(category) {
    const id = category && this.genreOf(category);
    return id && this.read('genre', id) ? id : this.find('genre', category);
  }

  // 重ねる順の段。title・genre・type は見本と編集用。どれもなければ、category(今のゲーム)から選ぶ。
  // up は、編集中に選びなおした、もとの段(ジャンルか型)
  stack({ title, genre, type, category, up } = {}) {
    const titleId = title || (genre || type ? null : this.find('title', category));
    const t = titleId ? [this.read('title', titleId), this.read('title', titleId, true)] : [];
    const own = t[1] || t[0];
    const genreId = genre || (type ? null : up || t[1]?.genre || t[0]?.genre || this.genreFor(own?.categories[0] || category)) || null;
    const g = genreId ? [this.read('genre', genreId), this.read('genre', genreId, true)] : [];
    const wanted = type || (genre && up) || g[1]?.type || g[0]?.type || BASE_TYPE;
    const typeId = this.read('type', wanted) ? wanted : BASE_TYPE;
    return {
      title: own ? titleId : null,
      genre: g[0] || g[1] ? genreId : null,
      type: typeId,
      layers: [['type', [this.read('type', typeId), this.read('type', typeId, true)]], ['genre', g], ['title', t]],
    };
  }

  resolve(want) {
    const { layers, ...ids } = this.stack(want);
    return { names: layers.map(([, l]) => l.find(Boolean)?.name).filter(Boolean), ...ids, ...mergeLayouts(layers.flatMap(([, l]) => l)) };
  }

  // パネルの一覧。games: 知っているゲーム [{ name, category }]
  list(games = []) {
    const entry = (kind) => (id) => {
      const [base, mine] = [this.read(kind, id), this.read(kind, id, true)];
      const x = mine || base;
      return x && { id, name: (base || mine).name, edited: Boolean(mine), categories: x.categories || [] };
    };
    const [types, genres, titles] = KINDS.map((k) => this.ids(k).map(entry(k)).filter(Boolean));
    const out = new Map();
    for (const { name, category } of [...titles.flatMap((t) => t.categories.map((category) => ({ name: t.name, category }))), ...games]) {
      if (!isCategory(category) || out.has(category.toLowerCase())) continue;
      const t = titles.find((x) => x.categories.some((c) => sameName(c, category)));
      out.set(category.toLowerCase(), { id: t?.id || null, name: name || category, category, edited: Boolean(t?.edited) });
    }
    const brief = ({ id, name, edited }) => ({ id, name, edited });
    return { types: types.map(brief), genres: genres.map(brief), games: [...out.values()] };
  }

  // 直すもの1つ。start は直す前(はじめの並び)、now はいまの並び。up で、もとの段を選びなおせる
  one({ kind, id, category, up }) {
    if (!KINDS.includes(kind)) throw new Error('直すものを選んでください');
    const have = id ? this.read(kind, id, true) || this.read(kind, id) : null;
    if (id && !have) throw new Error('そのレイアウトは見つかりません');
    if (!have && !(kind === 'title' && isCategory(category))) throw new Error('直すものを選んでください');
    if (!have && this.find('title', category)) return this.one({ kind, id: this.find('title', category), up });
    const parent = PARENT[kind];
    if (up && up !== 'none' && !(parent && this.read(parent, up))) throw new Error('もとにするものが見つかりません');
    // 自分の名前で引かず、上の段からたどる(ファイルのないゲームは、カテゴリーからジャンルを探す)
    const { layers, ...ids } = this.stack(have ? { [kind]: id, up } : { category, up });
    const mine = have && !up ? this.read(kind, id, true) : null;
    const below = layers.flatMap(([k, l]) => (k === kind ? l.slice(0, 1) : l));
    return {
      kind,
      id: have ? id : null,
      name: have?.name || category,
      category: have?.categories?.[0] || category || null,
      up: parent ? ids[parent] || 'none' : null,
      edited: Boolean(have && this.read(kind, id, true)),
      start: mergeLayouts(below),
      now: mergeLayouts([...below, mine]),
    };
  }

  // 新しいゲームのファイルの名前。日本語だけの名前や、Windows で使えない名前は、記号にする
  newId(category) {
    const plain = category.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40).replace(/-$/, '');
    const taken = plain.length < 3 || /^(con|prn|aux|nul|com\d|lpt\d)$/.test(plain) || this.ids('title').includes(plain);
    return taken ? `g-${createHash('sha256').update(category.toLowerCase()).digest('hex').slice(0, 12)}` : plain;
  }

  // ちがう所だけを書く。ちがいがなければ、直した分のファイルを外す
  save({ kind, id, category, up, horizontal, vertical }) {
    const was = this.one({ kind, id, category });
    const parent = PARENT[kind];
    const moved = parent && up && up !== was.up;
    const { start } = moved ? this.one({ kind, id: was.id, category, up }) : was;
    const [base, mine] = was.id ? [this.read(kind, was.id), this.read(kind, was.id, true)] : [];
    const data = { name: was.name };
    const cats = base?.categories || mine?.categories || (kind === 'title' ? [was.category] : null);
    if (cats) data.categories = cats;
    const chosen = moved ? up : mine?.[parent];
    if (chosen && chosen !== base?.[parent]) data[parent] = chosen;
    if (!isObject(horizontal) || !isObject(vertical)) throw new Error('並びが空です');
    checkLayout({ ...data, horizontal, vertical }, kind);
    let differs = Boolean(data[parent]);
    for (const [display, to] of Object.entries({ horizontal, vertical })) {
      const full = { frames: [], ...to, parts: shown(to.parts || {}), look: filled(to.look || {}) };
      full.afk = { away: start[display].afk.away, frames: [], ...to.afk, parts: shown(to.afk?.parts || {}), look: filled(to.afk?.look || {}) };
      const d = changes(start[display], full);
      if (d) data[display] = d;
      differs ||= Boolean(d);
    }
    if (!differs) {
      if (was.id) this.reset({ kind, id: was.id });
      return this.one({ kind, id: base ? was.id : null, category: was.category });
    }
    const newId = was.id || this.newId(category);
    this.write(`${kind}/${newId}.json`, checkLayout(data, kind));
    return this.one({ kind, id: newId });
  }

  write(rel, data) {
    if (!this.userDir) return this.memory.set(rel, structuredClone(data));
    const file = path.join(this.userDir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak`);
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(data, null, 2));
    fs.renameSync(`${file}.tmp`, file);
  }

  // 直した分を外す(ファイルは .bak にして残す)
  reset({ kind, id }) {
    if (!KINDS.includes(kind) || !ID.test(id || '')) throw new Error('戻すものを選んでください');
    const rel = `${kind}/${id}.json`;
    if (!this.userDir) return this.memory.delete(rel);
    const file = path.join(this.userDir, rel);
    if (!fs.existsSync(file)) return false;
    fs.renameSync(file, `${file}.bak`);
    return true;
  }
}
