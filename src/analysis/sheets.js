// 動画を読めない AI に渡す画像。続けて撮った写真を、左上から順に1枚に並べる
import fs from 'node:fs';
import path from 'node:path';
import { runFfmpeg } from '../game/scenes/health.js';

const CELL = [640, 360];
// 体力が減った所の、前後の写真。lead は、減り始めの何秒前からか
export const EVENT_SHEETS = {
  standard: { fps: 5, cols: 3, rows: 2, lead: 0.9 },
  high: { fps: 10, cols: 3, rows: 4, lead: 1 },
};
// 1つの場面をまるごと
export const SCENE_SHEET = { fps: 5, cols: 3, rows: 3 };

export const sheetSize = ({ cols, rows }) => [CELL[0] * cols, CELL[1] * rows];
export const sceneSheets = (seconds) => Math.max(1, Math.ceil((seconds * SCENE_SHEET.fps) / (SCENE_SHEET.cols * SCENE_SHEET.rows)));

const filterOf = ({ fps, cols, rows }) => `fps=${fps},scale=${CELL[0]}:${CELL[1]}:force_original_aspect_ratio=decrease,pad=${CELL[0]}:${CELL[1]}:-1:-1,tile=${cols}x${rows}`;

// clip は、clip.js が作った1試合の動画(名前は黒くぬってある)。番号ごとに1枚
export async function makeEventSheets(ffmpegPath, { clip, events, detail, dir }, { signal } = {}) {
  const shape = EVENT_SHEETS[detail];
  const out = [];
  for (const e of events) {
    const file = path.join(dir, `sheet-${path.basename(clip, '.mp4')}-${e.no}.jpg`);
    const from = Math.max(0, e.video - shape.lead);
    await runFfmpeg(ffmpegPath, ['-ss', from.toFixed(2), '-t', ((shape.cols * shape.rows) / shape.fps + 0.05).toFixed(2), '-i', clip, '-vf', filterOf(shape), '-frames:v', '1', '-q:v', '4', file], { signal });
    out.push({ label: `${e.no}番`, jpeg: fs.readFileSync(file) });
    fs.rmSync(file, { force: true });
  }
  return out;
}

export async function makeSceneSheets(ffmpegPath, { video, dir }, { signal } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  try {
    await runFfmpeg(ffmpegPath, ['-i', video, '-vf', filterOf(SCENE_SHEET), '-q:v', '4', path.join(dir, 'sheet-%03d.jpg')], { signal });
    const step = (SCENE_SHEET.cols * SCENE_SHEET.rows) / SCENE_SHEET.fps;
    return fs.readdirSync(dir).filter((n) => /^sheet-\d+\.jpg$/.test(n)).sort().map((n, i) => ({ label: `${i + 1}枚目(場面の ${(i * step).toFixed(1)} 秒から)`, jpeg: fs.readFileSync(path.join(dir, n)) }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
