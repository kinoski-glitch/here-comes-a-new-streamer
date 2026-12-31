// ホームの数: 前からある記録を数えるだけ。新しい記録は作らない
import fs from 'node:fs';
import path from 'node:path';
import { MATCH_COUNTS } from './config.js';

// いちばん新しい録画と、それを投稿したか(待ち時間を切った動画を投稿したときも、投稿したと数える)
function newest({ recordings = [], uploads = [], edits = [], posted = [] }) {
  const file = recordings.findLast((f) => fs.existsSync(f));
  if (!file) return null;
  const files = [file, ...edits.filter((e) => e.source === path.basename(file)).map((e) => e.file)];
  return { file, at: fs.statSync(file).mtime.toISOString(), posted: files.some((f) => posted.includes(f) || uploads.some((u) => u.file === f)) };
}

export function homeView({ sessions, matches, videos, scenes }) {
  const ended = sessions.list.filter((s) => s.endedAt);
  const length = (s) => Math.max(0, Date.parse(s.endedAt) - Date.parse(s.startedAt)) || 0;
  let count = 0;
  const days = matches.days();
  for (const day of days) {
    try {
      count += matches.load(day).length;
    } catch {
      // 壊れた日は数えない。直し方は「対戦の一覧」に出る
    }
  }
  const last = ended.at(-1);
  const { recordings = [], uploads = [], edits = [], posted = [] } = videos?.data || {};
  return {
    streams: sessions.list.length,
    minutes: Math.round(ended.reduce((sum, s) => sum + length(s), 0) / 60000),
    recordings: new Set([...recordings, ...sessions.list.flatMap((s) => s.recordings || [])]).size,
    matches: count,
    matchDays: days.length,
    reviews: scenes.all().length,
    videos: edits.length + uploads.filter((u) => u.videoId).length,
    posted: uploads.filter((u) => u.videoId).length + posted.length,
    newest: newest(videos?.data || {}),
    last: last ? { startedAt: last.startedAt, minutes: Math.round(length(last) / 60000), game: gameName(last.game), ...Object.fromEntries(MATCH_COUNTS.map((k) => [k, last[k] ?? null])) } : null,
  };
}

const gameName = (g) => (typeof g === 'string' ? g : g?.name) || null;
