// 1試合ごとの記録と、1日のまとめ。data/matches/日付.json に、1日1つのファイルで残す。
import fs from 'node:fs';
import path from 'node:path';
import { randomId, truncateForX } from '../util/text.js';

const DAY_STARTS_AT = 5; // 夜中をまたいで遊んでも同じ日にまとまるよう、朝5時を区切りにする
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const OUTCOMES = ['win', 'lose'];
const SIDES = ['left', 'right'];

export function dayOf(date) {
  const d = new Date(date);
  d.setHours(d.getHours() - DAY_STARTS_AT);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// 送られてきた値を確かめる。空の文字は「不明」(null)
const CHECK = {
  outcome(v) {
    if (!OUTCOMES.includes(v)) throw new Error('勝ち負けは「勝ち」か「負け」で入れてください');
    return v;
  },
  me: character,
  opp: character,
  mr: rate,
  mrBefore: rate,
};
function character(v) {
  if (v === null || v === '') return null;
  if (typeof v !== 'string') throw new Error('キャラの名前は文字で入れてください');
  return v.slice(0, 20);
}
function rate(v) {
  if (v === null || v === '') return null;
  if (!Number.isInteger(v) || v < 0 || v > 9999) throw new Error('MR は 0〜9999 の数で入れてください');
  return v;
}

export class MatchLog {
  // dir が null なら、ファイルに残さず覚えておくだけ(お試しモード)
  constructor({ dir, bus = null, now = Date.now }) {
    Object.assign(this, { dir, bus, now });
    this.memory = new Map();
  }

  file(day) {
    if (!DAY.test(day)) throw new Error('日付の形が正しくありません');
    return path.join(this.dir, `${day}.json`);
  }

  load(day) {
    if (!this.dir) return structuredClone(this.memory.get(day) || []);
    let text;
    try {
      text = fs.readFileSync(this.file(day), 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
    // 壊れているときに空とみなすと、次の試合で上書きして全部消えるので、止める
    try {
      const list = JSON.parse(text);
      if (Array.isArray(list)) return list;
    } catch {
      // 下で知らせる
    }
    throw new Error(`試合の記録 ${day}.json が読めません(壊れているかもしれません)`);
  }

  save(day, list) {
    if (!this.dir) this.memory.set(day, list);
    else {
      const file = this.file(day);
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(list, null, 1));
      fs.renameSync(`${file}.tmp`, file);
    }
    this.bus?.publish('matches', { day });
  }

  // 記録のある日(新しい順)
  days() {
    if (!this.dir) return [...this.memory.keys()].sort().reverse();
    try {
      return fs.readdirSync(this.dir).filter((f) => f.endsWith('.json') && DAY.test(f.slice(0, -5))).map((f) => f.slice(0, -5)).sort().reverse();
    } catch {
      return [];
    }
  }

  today() {
    return dayOf(this.now());
  }

  // side: 自分が立っていた側(left / right)。わからなければ null
  add({ outcome, mr = null, mrBefore = null, me = null, opp = null, side = null, from, time = new Date(this.now()) }) {
    const day = dayOf(time);
    const m = { id: randomId(6), time: time.toISOString(), outcome: CHECK.outcome(outcome), mrBefore, mr, me, opp, side: SIDES.includes(side) ? side : null, from };
    this.save(day, [...this.load(day), m]);
    return m;
  }

  // byHand: 使う人がパネルで直した。あとから自動で上書きしない
  edit(day, id, patch, { byHand = true } = {}) {
    const list = this.load(day);
    const m = list.find((x) => x.id === id);
    if (!m) throw new Error('その試合は記録にありません');
    for (const [k, v] of Object.entries(patch || {})) if (Object.hasOwn(CHECK, k)) m[k] = CHECK[k](v);
    if (byHand) m.byHand = true;
    this.save(day, list);
    return m;
  }

  remove(day, id) {
    const list = this.load(day);
    const rest = list.filter((x) => x.id !== id);
    if (rest.length === list.length) throw new Error('その試合は記録にありません');
    this.save(day, rest);
    return { ok: true };
  }

  // 今日の、最後のその結果を消す(パネルの「1つ戻す」)
  undo(outcome) {
    const day = this.today();
    const last = this.load(day).findLast((m) => m.outcome === outcome);
    if (last) this.remove(day, last.id);
  }

  review(day = this.today(), { hashtags = '' } = {}) {
    const list = this.load(day);
    const stats = summarize(list);
    return { day, today: this.today(), days: this.days(), matches: list, stats, post: postText(day, stats, hashtags) };
  }
}

const tally = (list) => {
  const wins = list.filter((m) => m.outcome === 'win').length;
  const total = list.length;
  return { total, wins, losses: total - wins, winRate: total ? Math.round((wins / total) * 100) : null };
};

function groupBy(list, key) {
  const map = new Map();
  for (const m of list) map.set(m[key], [...(map.get(m[key]) || []), m]);
  return [...map];
}

export function summarize(list) {
  const sorted = [...list].sort((a, b) => a.time.localeCompare(b.time));
  // MR はキャラごとに別なので、自分のキャラごとに分ける。outcome が null の点は、最初の試合の前の値
  const characters = groupBy(sorted, 'me').map(([name, ms]) => {
    const points = [];
    for (const m of ms) {
      if (m.mr === null) continue;
      if (!points.length && m.mrBefore !== null) points.push({ mr: m.mrBefore, outcome: null });
      points.push({ mr: m.mr, outcome: m.outcome });
    }
    const values = points.map((p) => p.mr);
    const start = values[0] ?? null;
    const end = values.at(-1) ?? null;
    return { name, ...tally(ms), points, start, end, delta: points.length > 1 ? end - start : null, peak: values.length ? Math.max(...values) : null };
  });
  const opponents = groupBy(sorted, 'opp').map(([name, ms]) => ({ name, ...tally(ms) }))
    .sort((a, b) => (a.name === null) - (b.name === null) || b.total - a.total);
  return { ...tally(sorted), characters, opponents };
}

const signed = (n) => (n > 0 ? `+${n}` : n < 0 ? String(n) : '±0');

// 投稿文の、数字の行
export function postLines(day, stats) {
  const [, month, date] = day.split('-').map(Number);
  const lines = [`${month}/${date} のスト6${stats.unranked ? '' : 'ランクマッチ'}`, `${stats.wins}勝${stats.losses}敗(勝率${stats.winRate}%)`];
  for (const c of stats.characters) {
    if (c.end === null) continue;
    lines.push(`${c.name ? `${c.name} ` : ''}MR ${c.delta === null ? c.end : `${c.start} → ${c.end}(${signed(c.delta)})`}`);
  }
  return lines;
}

export function postText(day, stats, hashtags = '') {
  if (!stats.total) return '';
  const lines = postLines(day, stats);
  const tags = hashtags.trim();
  // ハッシュタグが切れないよう、先に本文だけを短くする
  return [truncateForX(lines.join('\n'), 280 - tags.length * 2 - 1), tags].filter(Boolean).join('\n');
}
