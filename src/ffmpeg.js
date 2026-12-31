// ffmpeg(動画を扱う道具)を探して、使えるようにする。入れるのは、パネルのボタンを押したときだけ
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createLogger } from './util/log.js';

const log = createLogger('ffmpeg');
const ID = 'Gyan.FFmpeg'; // Windows の「winget」にある版。winget が、公開元と中身(ハッシュ)を確かめて入れる
const LIMIT_MS = 15 * 60 * 1000;

const has = (dir) => fs.existsSync(path.join(dir, 'ffmpeg.exe'));
const list = (dir) => {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
};

// winget が入れた場所。入れた直後は、動いているプログラムの PATH にはまだ入っていない
export function findWingetFfmpeg(env = process.env) {
  if (!env.LOCALAPPDATA) return null;
  const root = path.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages');
  const major = (dir) => Number(dir.match(/ffmpeg-(\d+)[^\\/]*[\\/]bin$/)?.[1] || 0);
  return list(root).filter((n) => n.startsWith(`${ID}_`)).flatMap((n) => list(path.join(root, n)).map((v) => path.join(root, n, v, 'bin'))).filter(has).sort((a, b) => major(b) - major(a))[0] || null;
}

// PATH に ffmpeg がなければ、winget の場所を足す。newer なら、PATH にあっても前に足す(古いものを新しくしたとき)
export function useFfmpeg({ env = process.env, newer = false } = {}) {
  if (!newer && String(env.PATH || '').split(path.delimiter).filter(Boolean).some(has)) return true;
  const dir = findWingetFfmpeg(env);
  if (!dir) return false;
  env.PATH = `${dir}${path.delimiter}${env.PATH || ''}`;
  return true;
}

export class FfmpegInstaller {
  constructor({ run = spawn, use = () => useFfmpeg({ newer: true }), limitMs = LIMIT_MS } = {}) {
    this.run = run;
    this.use = use;
    this.limitMs = limitMs;
    this.busy = false;
    this.error = null;
  }

  start() {
    if (this.busy) return;
    this.busy = true;
    this.error = null;
    const child = this.run('winget.exe', ['install', '--id', ID, '-e', '--source', 'winget', '--accept-source-agreements', '--accept-package-agreements', '--disable-interactivity'], { windowsHide: true, stdio: 'ignore', timeout: this.limitMs });
    let ended = false;
    const end = (why) => {
      if (ended) return;
      ended = true;
      this.busy = false;
      // もう入っているときも、winget は 0 以外で終わる。見つかれば使えるとみる
      if (this.use()) log.info('ffmpeg を使えるようにしました');
      else {
        this.error = why;
        log.warn(why);
      }
    };
    child.on('error', () => end('Windows の「winget」が見つかりません。Microsoft Store で「アプリ インストーラー」を更新してから、もう一度押してください'));
    child.on('exit', (code) => end(`入れられませんでした(番号 ${code ?? '時間切れ'})。インターネットにつながっているかを見て、もう一度押してください`));
  }
}
