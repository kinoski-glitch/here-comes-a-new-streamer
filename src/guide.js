// はじめの案内: この PC に入っているものと、録画のありそうなフォルダを調べる。入れるのは、ボタンを押したときの ffmpeg だけ
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { FfmpegInstaller } from './ffmpeg.js';
import { findBrowser } from './studio/windows.js';
import { findObs, checkExePath } from './launch/windows.js';

const VIDEO = /\.(mkv|mp4|mov|flv|ts|webm)$/i;
const NEED_FFMPEG = 9; // これより古いと、試合中の MR を読めない

function programVersion(file) {
  return new Promise((resolve) => {
    execFile(file, ['-version'], { windowsHide: true, timeout: 10000, encoding: 'utf8' }, (err, out) => resolve(err ? null : String(out)));
  });
}

// { ok, text }。版の番号が読めないもの(開発中の版など)は、使えるものとみる
export async function checkFfmpeg({ ffmpegPath, ffprobePath }, version = programVersion) {
  const [a, b] = await Promise.all([version(ffmpegPath), version(ffprobePath)]);
  if (!a || !b) return { ok: false, text: 'ffmpeg(動画を扱う道具)が見つかりません' };
  const major = Number(a.match(/^ffmpeg version n?(\d+)\./)?.[1] || NaN);
  if (major < NEED_FFMPEG) return { ok: false, text: `ffmpeg が古いです(今 ${major}、要るのは ${NEED_FFMPEG} 以上)` };
  return { ok: true, text: 'ffmpeg があります' };
}

function countVideos(dir) {
  try {
    const names = fs.readdirSync(dir).filter((n) => VIDEO.test(n));
    return { count: names.length, newest: Math.max(0, ...names.map((n) => fs.statSync(path.join(dir, n), { throwIfNoEntry: false })?.mtimeMs || 0)) };
  } catch {
    return { count: 0, newest: 0 };
  }
}

// 「ビデオ」と、その1つ下のフォルダ、いまの録画の場所から、動画のあるものを新しい順に
export function videoFolders({ home = os.homedir(), extra = [] } = {}) {
  const top = path.join(home, 'Videos');
  let subs = [];
  try {
    subs = fs.readdirSync(top, { withFileTypes: true }).filter((d) => d.isDirectory()).slice(0, 100).map((d) => path.join(top, d.name));
  } catch {
    // 「ビデオ」がなくても続ける
  }
  return [...new Set([...extra, top, ...subs].map((d) => path.normalize(d)))].map((dir) => ({ dir, ...countVideos(dir) })).filter((f) => f.count).sort((a, b) => b.newest - a.newest).slice(0, 8);
}

export class Guide {
  constructor({ config, recordDirs = async () => [], ffmpeg = new FfmpegInstaller(), tools = {} }) {
    this.ffmpeg = ffmpeg;
    this.config = config;
    this.recordDirs = recordDirs;
    this.tools = { checkFfmpeg, videoFolders, findBrowser, findObs, ...tools };
  }

  async view() {
    const { analysis, launch } = this.config.settings;
    let streamlabs = true;
    try {
      checkExePath(launch.streamlabsPath, 'Streamlabs OBS.exe');
    } catch {
      streamlabs = false;
    }
    return {
      software: { studio: Boolean(this.tools.findBrowser()), streamlabs, obs: Boolean(this.tools.findObs()) },
      ffmpeg: { ...(await this.tools.checkFfmpeg(analysis)), installing: this.ffmpeg.busy, error: this.ffmpeg.error },
      folders: this.tools.videoFolders({ extra: await this.recordDirs() }),
    };
  }
}
