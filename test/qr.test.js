// QR コード: 作ったものを、別の道具(ffmpeg の quirc)で読んで確かめる
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { qrMatrix } from '../public/panel/qr.js';

const hasQuirc = / quirc /.test(spawnSync('ffmpeg', ['-hide_banner', '-filters'], { encoding: 'utf8' }).stdout || '');

function read(text) {
  const m = qrMatrix(text);
  const size = (m.length + 8) * 6;
  const pixels = Buffer.alloc(size * size, 255);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (m[Math.floor(y / 6) - 4]?.[Math.floor(x / 6) - 4]) pixels[y * size + x] = 0;
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${size}x${size}`, '-i', '-', '-vf', 'quirc,metadata=print:file=-', '-f', 'null', '-'], { input: pixels, encoding: 'utf8' });
  return r.stdout.match(/lavfi\.quirc\.0\.payload=(.*)/)?.[1]?.trim();
}

test('QR コード: どの大きさでも、入れた文字がそのまま読める', { skip: !hasQuirc && 'ffmpeg に QR を読む機能がない' }, () => {
  const sizes = new Set();
  // ffmpeg の読み取りは、104 文字あたりから先が化ける(ffmpeg が作った QR でも同じ)ので、103 文字まで
  for (const length of [2, 14, 15, 26, 27, 42, 43, 62, 63, 80, 84, 85, 103]) {
    const text = `http://192.168.0.10:8910/panel/?k=${'aB3-_xYz9Q'.repeat(10)}`.slice(0, length);
    sizes.add(qrMatrix(text).length);
    assert.equal(read(text), text, `${length} 文字`);
  }
  assert.deepEqual([...sizes], [21, 25, 29, 33, 37, 41]);
});

test('QR コード: 形の決まり(大きさ・角の印)と、長すぎるとき', () => {
  const m = qrMatrix('http://192.168.0.10:8910/panel/phone.html?k=0123456789abcdef0123456789abcdef');
  assert.equal((m.length - 17) % 4, 0);
  for (const [x, y] of [[0, 0], [m.length - 7, 0], [0, m.length - 7]]) assert.equal(m[y + 3].slice(x, x + 7).map(Number).join(''), '1011101');
  qrMatrix('x'.repeat(106));
  assert.throws(() => qrMatrix('x'.repeat(107)), /長すぎて/);
});
