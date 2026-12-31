// SF6 の画面を撮り続ける。撮るのは ffmpeg に任せ、使う帯だけを受け取る(ファイルには残さない)。
// ゲームの上には何も重ねない(重ねると G-SYNC が壊れる。)。
import { spawn } from 'node:child_process';
import { W, FRAME_BYTES, BANDS } from './image.js';

export const FPS = 4;

const SOURCES = {
  // 窓だけを撮る。display_border=0 は、撮っている窓のまわりに Windows が付ける枠を出さないため
  window: `gfxcapture=window_exe='(?i)^StreetFighter6\\.exe$':max_framerate=${FPS}:capture_cursor=0:display_border=0:width=${W}:height=1080:resize_mode=scale,hwdownload,format=bgra`,
  screen: `ddagrab=framerate=${FPS}:draw_mouse=0,hwdownload,format=bgra,scale=${W}:1080`,
};

export function captureArgs(mode) {
  return ['-hide_banner', '-loglevel', 'error', '-nostdin', '-filter_complex', `${SOURCES[mode] || SOURCES.window},${BANDS}[o]`, '-map', '[o]', '-f', 'rawvideo', '-pix_fmt', 'bgr24', '-'];
}

// 届いたデータを1枚ずつに分ける。読むのが間に合わないときは、いちばん新しい1枚だけを残す
export class Frames {
  constructor(onFrame) {
    this.onFrame = onFrame;
    this.part = Buffer.allocUnsafe(FRAME_BYTES);
    this.filled = 0;
    this.next = null;
    this.busy = false;
  }

  push(chunk) {
    let at = 0;
    while (at < chunk.length) {
      const n = Math.min(chunk.length - at, FRAME_BYTES - this.filled);
      chunk.copy(this.part, this.filled, at, at + n);
      this.filled += n;
      at += n;
      if (this.filled < FRAME_BYTES) continue;
      this.next = this.part;
      this.part = Buffer.allocUnsafe(FRAME_BYTES);
      this.filled = 0;
      this.pump();
    }
  }

  async pump() {
    if (this.busy) return;
    this.busy = true;
    while (this.next) {
      const frame = this.next;
      this.next = null;
      await this.onFrame(frame);
    }
    this.busy = false;
  }
}

// 撮り始める。止まったら onEnd(理由) を呼ぶ
export function startCapture({ mode, ffmpeg = 'ffmpeg', onFrame, onEnd, spawnImpl = spawn }) {
  const child = spawnImpl(ffmpeg, captureArgs(mode), { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const frames = new Frames(onFrame);
  let note = '';
  let ended = false;
  const end = (reason) => {
    if (ended) return;
    ended = true;
    onEnd(reason);
  };
  child.stdout.on('data', (d) => ended || frames.push(d));
  child.stderr.on('data', (d) => {
    note = (note + d).slice(-2000);
  });
  child.once('error', (err) => end(err.code === 'ENOENT' ? 'ffmpeg が見つかりません(手順書の「必要なもの」を見て入れてください)' : err.message));
  child.once('close', () => end(/No such filter|Error initializing|not found/i.test(note) ? 'ffmpeg が画面を撮れませんでした(古い ffmpeg では使えません)' : '画面を撮るのが止まりました'));
  return {
    stop() {
      ended = true;
      child.kill();
    },
  };
}
