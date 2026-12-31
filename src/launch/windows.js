// まとめて起動するときに使う、Windows とのやりとり(ファイル探し・窓・プログラムの起動)。
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { listProcesses } from '../game/detect.js';

const win = path.win32;

// VOICEVOX 本家のエンジンの番号。ほかの会社の声のエンジンも同じ場所に入るので、これで見分ける
const VOICEVOX_ENGINE_ID = '074fc39e-678b-4c13-8916-ffca8d505d1d';

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function listDir(p) {
  try {
    return fs.readdirSync(p);
  } catch {
    return [];
  }
}

// VOICEVOX のエンジンを探す。0.26 のころに置き場所が変わったので、新しい場所 → 古い場所の順に見る
export function findVoicevoxEngine({ env = process.env, exists = isFile, list = listDir } = {}) {
  const candidates = [];
  if (env.APPDATA) {
    const root = win.join(env.APPDATA, 'voicevox', 'vvpp-engines');
    for (const name of list(root)) {
      if (!name.startsWith('.') && name.toLowerCase().endsWith(VOICEVOX_ENGINE_ID)) candidates.push(win.join(root, name, 'run.exe'));
    }
  }
  if (env.LOCALAPPDATA) candidates.push(win.join(env.LOCALAPPDATA, 'Programs', 'VOICEVOX', 'vv-engine', 'run.exe'));
  return candidates.find((p) => exists(p)) || null;
}

// 起動してよいのは、決まった名前のファイルで、この PC のドライブの中にあるものだけ。
// 場所はパネルから変えられるので、好きなプログラムを動かす抜け道にならないようにする
export function checkExePath(value, exeName, exists = isFile) {
  if (!String(value || '').trim()) throw new Error(`${exeName} の場所がわかりません。「起動の設定」の「ソフトの場所」に入れてください`);
  const p = win.normalize(String(value || '').trim().replace(/^"(.*)"$/, '$1'));
  if (!/^[A-Za-z]:\\/.test(p)) throw new Error(`${exeName} の場所は C:\\ のようなドライブの名前から書いてください`);
  if (win.basename(p).toLowerCase() !== exeName.toLowerCase()) throw new Error(`場所の最後は ${exeName} にしてください`);
  if (!exists(p)) throw new Error(`${exeName} が見つかりません。「起動の設定」で場所を確かめてください`);
  return p;
}

// OBS を探す。32ビットのころから使っている PC では (x86) のほうに入っている
export function findObs({ env = process.env, exists = isFile } = {}) {
  const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], 'C:\\Program Files', 'C:\\Program Files (x86)'];
  return roots.filter(Boolean).map((r) => win.join(r, 'obs-studio', 'bin', '64bit', 'obs64.exe')).find((p) => exists(p)) || null;
}

// 動いている数を数える。名前は環境変数で渡し、命令の文には混ぜない。
// except: 場所にこの文字が入っているものは数えない(Streamlabs も、中で obs64.exe という名前のものを動かしている)
function countProcesses(exeName, { window = false, except = '' } = {}) {
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', '@(Get-Process -Name $env:HUB_PROC -ErrorAction SilentlyContinue | Where-Object { (-not $env:HUB_WINDOW -or $_.MainWindowHandle -ne 0) -and (-not $env:HUB_EXCEPT -or -not "$($_.Path)".Contains($env:HUB_EXCEPT)) }).Count'],
      { windowsHide: true, timeout: 15000, env: { ...process.env, HUB_PROC: exeName.replace(/\.exe$/i, ''), HUB_WINDOW: window ? '1' : '', HUB_EXCEPT: except } },
      (err, stdout) => resolve(err ? 0 : Number(String(stdout).trim()) || 0),
    );
  });
}

// そのプログラムの窓ができているか
export async function hasWindow(exeName, { except } = {}) {
  return (await countProcesses(exeName, { window: true, except })) > 0;
}

export async function isRunning(exeName, { except } = {}) {
  if (except) return (await countProcesses(exeName, { except })) > 0;
  return (await listProcesses()).has(exeName.toLowerCase());
}

// プログラムを起動する。
// keep: true はこのツールが終わっても動き続ける。false はこのツールと一緒に終わる
export function startProgram(file, args, { keep }) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd: win.dirname(file), stdio: 'ignore', detached: keep, windowsHide: !keep });
    child.once('error', reject);
    child.once('spawn', () => {
      if (keep) child.unref();
      resolve(child);
    });
  });
}

export const windowsDeps = {
  platform: process.platform,
  findVoicevoxEngine,
  findObs,
  exists: isFile,
  hasWindow,
  isRunning,
  startProgram,
};
