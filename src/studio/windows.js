// かんたん配信で使う Windows の部品: ブラウザを探して開く・窓の一覧・1つのソフトの音
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const AUDIO = fileURLToPath(new URL('./app-audio.ps1', import.meta.url));
const ASK = fileURLToPath(new URL('./ask.ps1', import.meta.url));
const PAD = fileURLToPath(new URL('./pad.ps1', import.meta.url));

export function browserPaths(env = process.env) {
  const roots = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean);
  return ['Microsoft\\Edge\\Application\\msedge.exe', 'Google\\Chrome\\Application\\chrome.exe'].flatMap((p) => roots.map((r) => path.win32.join(r, p)));
}

export const findBrowser = (env = process.env, exists = fs.existsSync) => browserPaths(env).find((p) => exists(p)) || null;

// title: 選んでおくゲームの窓の題名(ふくんでいれば合う)
export function browserArgs({ url, profile, title }) {
  return [
    `--app=${url}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-sync',
    '--window-size=1296,768',
    '--autoplay-policy=no-user-gesture-required', // 読み上げの声を、押さなくても鳴らす
    '--auto-accept-this-tab-capture', // 自分のページだけを取りこむ
    // 最小化しているあいだも、止めずに動かす
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    ...(title ? [`--auto-select-window-capture-source-by-title=${title}`] : []),
  ];
}

export function openBrowser({ url, profile, title, browser = findBrowser(), run = spawn }) {
  if (!browser) throw new Error('Edge も Chrome も見つかりません。どちらかを入れてください');
  return run(browser, browserArgs({ url, profile, title }), { stdio: 'ignore', windowsHide: false });
}

const LIST = '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Process | Where-Object { $_.MainWindowTitle } | ForEach-Object { [pscustomobject]@{ pid=$_.Id; exe="$($_.ProcessName).exe"; title=$_.MainWindowTitle } } | ConvertTo-Json -Compress';
// 窓を出しているソフトの一覧
export function listWindows({ run = execFile } = {}) {
  return new Promise((resolve) => {
    run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', LIST], { windowsHide: true, timeout: 15000, maxBuffer: 1e7, encoding: 'utf8' }, (err, out) => {
      if (err) return resolve([]);
      try {
        const v = JSON.parse(out || '[]');
        return resolve((Array.isArray(v) ? v : [v]).filter((w) => w && Number.isInteger(w.pid) && typeof w.title === 'string'));
      } catch {
        return resolve([]);
      }
    });
  });
}

// 窓を最小化する。前にあった窓(ゲーム)に戻る
export function minimize(pid, { run = execFile } = {}) {
  const script = `Add-Type -Namespace W -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int n);'; [void][W.U]::ShowWindowAsync((Get-Process -Id ${Number(pid)}).MainWindowHandle, 6)`;
  return new Promise((resolve) => {
    run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 15000 }, () => resolve());
  });
}

// 小さな窓で聞く。action のほうが押されたら、番号 ASKED で終わる
export const ASKED = 10;
export function ask({ title, text, close, action }, { run = spawn } = {}) {
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ASK, '-Title', title, '-Text', text, '-Close', close, '-Action', action];
  return run('powershell.exe', args, { windowsHide: true, stdio: 'ignore' });
}

// コントローラーのボタンを、変わるたびに1行ずつ流す
export function padInput({ run = spawn } = {}) {
  return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', PAD], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
}

// 1つのソフトの音(48kHz・16bit・ステレオ)を流し続ける
export function appAudio(pid, { run = spawn } = {}) {
  return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', AUDIO, '-TargetPid', String(pid)], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
}
