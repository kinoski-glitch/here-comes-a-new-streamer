// 場面とラウンド全体を、動画と小さな画像にする。音は録画のまま入れ、AI に送るときだけ外す。
// ラウンド全体は見るだけなので、録画の大きさのまま、なめらかに残す。
import fs from 'node:fs';
import { runFfmpeg, placeRect } from './health.js';

// 対戦している2人の名前が出る所(ゲームを 1440×810 にそろえたとき)。黒くぬる
const NAMES = [[116, 76, 300, 30], [1026, 76, 298, 30], [238, 6, 180, 36], [1022, 6, 180, 36]];
// このツールの画面では、ゲームの下の入力表示まで入れる。右のチャットは入れない
const VIEW = {
  hub: { x: -2, y: -4, w: 1444, h: 1036, out: [1004, 720] },
  full: { x: 0, y: 0, w: 1440, h: 810, out: [1280, 720] },
};

const MAX_HEIGHT = 1080; // ラウンド全体の動画の高さの上限

export function clipFilter(place, info, { whole = false, fps = whole ? 60 : 30, height = 720 } = {}) {
  const rect = placeRect(place, info);
  const k = rect.w / 1440;
  const at = (x, y, w, h) => [Math.floor(rect.x + x * k), Math.floor(rect.y + y * k), Math.ceil(w * k), Math.ceil(h * k)];
  const boxes = NAMES.map((b) => {
    const [x, y, w, h] = at(...b);
    return `drawbox=x=${x}:y=${y}:w=${w}:h=${h}:color=black:t=fill`;
  });
  const v = VIEW[place.id];
  const [x, y, w, h] = at(v.x, v.y, v.w, v.h);
  const [cw, ch] = [Math.min(w, info.width - x), Math.min(h, info.height - y)];
  const shrink = Math.min(1, MAX_HEIGHT / ch);
  const out = (whole ? [cw, ch].map((n) => n * shrink) : v.out.map((n) => (n * height) / 720)).map((n) => Math.round(n / 2) * 2).join(':');
  return [...boxes, `crop=${cw}:${ch}:${x}:${y}`, `scale=${out}`, `fps=${fps}`].join(',');
}

export async function makeClip(ffmpegPath, { file, place, info, scene, video, image }, { signal } = {}) {
  const whole = scene.hitAt === undefined; // ラウンド全体
  const length = (scene.to - scene.from).toFixed(1);
  await runFfmpeg(ffmpegPath, [
    '-ss', String(scene.from), '-t', length, '-i', file,
    '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn', '-map_metadata', '-1', '-vf', clipFilter(place, info, { whole }),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', whole ? '23' : '25', '-pix_fmt', 'yuv420p', '-threads', '4', '-c:a', 'aac', '-b:a', '160k', '-ac', '2', '-movflags', '+faststart', video,
  ], { signal });
  await runFfmpeg(ffmpegPath, ['-ss', String(whole ? length / 2 : Math.min(scene.hitAt, length - 0.2)), '-i', video, '-frames:v', '1', '-vf', whole ? 'scale=1280:-2' : 'scale=480:-2', '-q:v', '5', image], { signal });
}

// AI に送る分: 音(自分や通話の相手の声)を外した動画の中身。映像は圧縮し直さない
export async function silentVideo(ffmpegPath, video) {
  const out = video.replace(/\.mp4$/, '') + '-silent.mp4';
  try {
    await runFfmpeg(ffmpegPath, ['-i', video, '-map', '0:v:0', '-c', 'copy', '-an', '-map_metadata', '-1', '-movflags', '+faststart', out]);
    return fs.readFileSync(out);
  } finally {
    fs.rmSync(out, { force: true });
  }
}
