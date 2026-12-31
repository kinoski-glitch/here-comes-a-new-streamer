// YouTube に投稿するときの、題名・説明・試合の頭出しの下書き
import { formatDuration, renderTemplate } from '../util/text.js';

export const TITLE_MAX = 100;
export const DESCRIPTION_MAX = 5000;
const CHAPTER_MIN = 10; // YouTube の決まり: 頭出しは、それぞれ10秒以上・3つ以上・0:00 から
const CHAPTERS_MIN = 3;
const PRACTICE = { cpu: '練習(CPU 戦)', manemon: '練習(まねもん)' };

// YouTube は < と > を受けつけない
const clean = (s) => String(s || '').replace(/</g, '＜').replace(/>/g, '＞');

export function checkText({ title, description }) {
  const t = clean(title).replace(/\s+/g, ' ').trim();
  const d = clean(description).trim();
  if (!t) throw new Error('題名を入れてください');
  if ([...t].length > TITLE_MAX) throw new Error(`題名は ${TITLE_MAX} 文字までです(いま ${[...t].length} 文字)`);
  if ([...d].length > DESCRIPTION_MAX) throw new Error(`説明は ${DESCRIPTION_MAX} 文字までです(いま ${[...d].length} 文字)`);
  return { title: t, description: d };
}

// 「リリー 対 ケン」。相手の名前は入れない
export const whoOf = (m) => PRACTICE[m.kind] || (m.opp ? `${m.me ? `${m.me} ` : ''}対 ${m.opp}` : '対戦');
export const resultOf = (m) => (m.outcome === 'win' ? '○ 勝ち' : '× 負け');

// 試合の頭出し。「0:52 1. リリー 対 ケン ○」。相手の名前は入れない
export function chapterLines(matches, { results = true } = {}) {
  const list = [];
  for (const [i, m] of matches.entries()) {
    const at = Math.max(0, Math.floor(m.from));
    if (list.length && at - list.at(-1).at < CHAPTER_MIN) continue;
    const mark = results && m.outcome ? ` ${resultOf(m)}` : '';
    list.push({ at, text: `${i + 1}. ${whoOf(m)}${PRACTICE[m.kind] ? '' : mark}` });
  }
  if (list[0]?.at >= CHAPTER_MIN) list.unshift({ at: 0, text: 'はじめ' });
  else if (list.length) list[0].at = 0;
  return list.length < CHAPTERS_MIN ? [] : list.map((c) => `${formatDuration(c.at * 1000)} ${c.text}`);
}

// matches が null なら、まだ試合に分けていない録画
export function makeDraft({ template, title, game, startedAt, matches, results, voice, hashtags }) {
  const d = new Date(startedAt);
  const day = `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
  const name = renderTemplate(template || '{title}', { game: game || '', gameFull: game || '', title: title || '', date: `${d.getMonth() + 1}/${d.getDate()}` }).replace(/【】/g, '').replace(/\s+/g, ' ').trim() || 'ゲームの録画';
  const chapters = matches ? chapterLines(matches, { results }) : [];
  // 長すぎるときは、後ろの試合から外す
  const build = (lines) => clean([lines.join('\n'), voice ? `読み上げの声: ${voice}` : '', String(hashtags || '').trim()].filter(Boolean).join('\n\n'));
  const fits = [...chapters];
  while (fits.length && [...build(fits)].length > DESCRIPTION_MAX) fits.pop();
  return {
    title: clean([...name].slice(0, TITLE_MAX - day.length - 1).join('') + ` ${day}`).trim(),
    description: build(fits),
    chapters: fits.length,
    read: Boolean(matches),
  };
}
