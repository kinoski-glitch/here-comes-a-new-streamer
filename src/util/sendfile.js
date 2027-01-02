// 大きな動画を、頼まれた所だけ送る(HTTP の Range)。全部は読みこまない
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

const TYPE = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/mp4', '.webm': 'video/webm', '.mkv': 'video/x-matroska' };

// "bytes=始まり-終わり" を読む。1か所だけ。ないときや読めないときは null、外れているときは 'bad'
export function readRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header || '');
  if (!m || (!m[1] && !m[2])) return null;
  const from = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const to = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return from > to || from >= size ? 'bad' : { from, to };
}

export async function sendFile(req, res, file) {
  const handle = await fs.promises.open(file, 'r').catch((err) => {
    throw err.code === 'ENOENT' ? new Error('その動画は、もうありません。一覧を読み直してください') : err;
  });
  try {
    const { size } = await handle.stat();
    const range = readRange(req.headers.range, size);
    res.setHeader('Accept-Ranges', 'bytes');
    if (range === 'bad') {
      res.statusCode = 416;
      res.setHeader('Content-Range', `bytes */${size}`);
      return void res.end();
    }
    const { from, to } = range || { from: 0, to: size - 1 };
    res.statusCode = range ? 206 : 200;
    if (range) res.setHeader('Content-Range', `bytes ${from}-${to}/${size}`);
    res.setHeader('Content-Type', TYPE[path.extname(file).toLowerCase()] || 'application/octet-stream');
    res.setHeader('Content-Length', size ? to - from + 1 : 0);
    if (!size) return void res.end();
    // 見る人が閉じたり、別の所へ飛んだりすると途中で切れる。ふつうのことなので、知らせない
    await pipeline(handle.createReadStream({ start: from, end: to, autoClose: false }), res).catch(() => {});
  } finally {
    await handle.close();
  }
}
