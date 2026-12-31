// AI に見せる、1試合ぶんの動画を作る。対戦しているところだけをつなぎ、名前は黒くぬり、音は入れない。
import fs from 'node:fs';
import { runFfmpeg } from '../game/scenes/health.js';
import { clipFilter } from '../game/scenes/clip.js';

// 細かさ。tokens は、1枚あたりの量(公式の説明では 70。本物では 63 だった)。
// 大きい画像(high、280)は、4倍の料金なのに正確にならなかったので使わない
export const DETAILS = {
  standard: { fps: 5, height: 360, resolution: 'low', tokens: 70 },
  high: { fps: 15, height: 360, resolution: 'low', tokens: 70 },
};
const AFTER = 1; // 決着の何秒あとまで入れるか
const MAX_BYTES = 13 * 1024 * 1024; // 文字に直すと 20MB 近くになり、これより大きいと受けつけられない

// それぞれのラウンドが、録画のどこからどこまでで、つないだ動画の何秒から始まるか
export function planClip(rounds, fps) {
  let at = 0;
  return rounds.map((r) => {
    const length = Math.round((r.to + AFTER - r.from) * fps) / fps;
    const part = { from: r.from, length, at };
    at = Math.round((at + length) * 10) / 10;
    return part;
  });
}
export const clipSeconds = (rounds, fps = DETAILS.standard.fps) => planClip(rounds, fps).reduce((sum, p) => sum + p.length, 0);

export async function makeMatchClip(ffmpegPath, { file, place, info, rounds, detail, output }, { signal } = {}) {
  const { fps, height } = DETAILS[detail];
  const parts = planClip(rounds, fps);
  const seconds = parts.reduce((sum, p) => sum + p.length, 0);
  const rate = Math.floor((MAX_BYTES * 0.9 * 8) / seconds / 1000);
  const filter = clipFilter(place, info, { fps, height });
  const graph = [...parts.map((_, i) => `[${i}:v:0]${filter},setpts=PTS-STARTPTS[v${i}]`), `${parts.map((_, i) => `[v${i}]`).join('')}concat=n=${parts.length}:v=1:a=0[out]`].join(';');
  await runFfmpeg(ffmpegPath, [
    ...parts.flatMap((p) => ['-ss', String(p.from), '-t', String(p.length), '-i', file]),
    '-filter_complex', graph, '-map', '[out]', '-map_metadata', '-1',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-maxrate', `${rate}k`, '-bufsize', `${rate}k`, '-pix_fmt', 'yuv420p', '-threads', '4', '-movflags', '+faststart', output,
  ], { signal });
  if (fs.statSync(output).size > MAX_BYTES) throw new Error('試合の動画が大きすぎて送れません');
}
