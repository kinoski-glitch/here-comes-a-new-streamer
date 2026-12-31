// 困ったときの情報: 作った人に様子を伝えるための文を作る。自動では送らない。使う人が読んで、直してから、自分でコピーする
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { VERSION } from './config.js';
import { APP } from './names.js';
import { logLine, recentLogs } from './util/log.js';
import { hideSecrets } from './util/logfile.js';
import { findBrowser } from './studio/windows.js';

const LOGS = 80;
const WAY = { 'prefer-hardware': 'グラフィックボード', 'no-preference': 'ブラウザに任せる', 'prefer-software': 'CPU' };
const STEP = { start: '始めている', game: 'ゲームの窓を取りこんでいる', pick: '映すものを選ぶのを待っている', self: '重ねた画面を取りこんでいる', press: '「映す画面を選ぶ」を押すのを待っている' };
const yes = (v) => (v ? 'はい' : 'いいえ');

const PC = '[Console]::OutputEncoding=[Text.Encoding]::UTF8; @{ gpus=@(Get-CimInstance Win32_VideoController | ForEach-Object { "$($_.Name) / ドライバー $($_.DriverVersion) / $($_.CurrentHorizontalResolution)x$($_.CurrentVerticalResolution) $($_.CurrentRefreshRate)Hz" }) } | ConvertTo-Json -Compress';
const powershell = (script) => new Promise((resolve) => {
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 8000, encoding: 'utf8' }, (err, out) => resolve(err ? '' : out));
});
async function graphics() {
  try {
    return JSON.parse(await powershell(PC)).gpus;
  } catch {
    return ['わかりませんでした'];
  }
}
const browserVersion = (file) => powershell(`(Get-Item -LiteralPath '${file.replaceAll("'", "''")}').VersionInfo.ProductVersion`).then((v) => v.trim() || '版はわかりませんでした');

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// 人や PC がわかるものを伏せる。names: ログインした人の名前など。長いものから
export function hidePerson(text, { names = [], user = '', home = '', host = '' } = {}) {
  const all = (t, word, to) => (word ? t.replace(new RegExp(escape(word), 'gi'), to) : t);
  let t = all(text, home, '(ユーザーのフォルダ)');
  t = t.replace(/([A-Za-z]:[\\/]+Users[\\/]+)[^\\/:*?"<>|\r\n]+/gi, '$1(ユーザー名)');
  for (const n of names.filter((n) => n && (n.length > 2 || /[^\x00-\x7f]{2}/.test(n))).sort((a, b) => b.length - a.length)) t = all(t, n, '(名前)');
  if (user.length > 2) t = all(t, user, '(ユーザー名)');
  if (host.length > 2) t = all(t, host, '(PC の名前)');
  return t
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '(メールアドレス)')
    .replace(/\b(?!127\.0\.0\.1\b)\d{1,3}(\.\d{1,3}){3}\b(?!\.\d)/g, (ip) => (ip.split('.').every((n) => Number(n) < 256) ? '(IP アドレス)' : ip));
}

export class Reporter {
  constructor({ config, bus, studio, software, guide, installed = false, tools = {} }) {
    Object.assign(this, { config, bus, studio, software, guide, installed });
    this.tools = { graphics, browserVersion, findBrowser, recentLogs, os, ...tools };
  }

  studioLines() {
    const s = this.config.settings.studio;
    const now = this.studio.state();
    const p = now.page;
    return [
      `画質: ${s.quality} / 映像: ${now.ready ? '準備できている' : now.open ? `準備中(${STEP[p?.step] || '不明'}${p?.stepWhy ? `。${p.stepWhy}` : ''})` : '開いていない'}${p ? ` / ゲーム: ${yes(p.video)} / マイク: ${yes(p.mic)} / ゲームの音: ${yes(now.sound)}` : ''}`,
      `圧縮: ${WAY[now.way] || '動いていない'}${now.heavy ? ' / PC が追いついていない' : ''}${now.rate < 1 ? ` / 回線に合わせて ${Math.round(now.rate * 100)}%` : ''}`,
      `送り先: ${now.outs.map((o) => `${o.name} ${o.state}${o.error ? `(${o.error})` : ''}`).join('、') || 'なし'}`,
      ...(p?.error ? [`エラー: ${p.error}`] : []),
      ...(now.recordNote ? [`録画: ${now.recordNote}`] : []),
    ];
  }

  async text() {
    const { os: o, findBrowser: find } = this.tools;
    const { settings, secrets } = this.config;
    const { state } = this.bus;
    const browser = find();
    const [gpus, version, found] = await Promise.all([this.tools.graphics(), browser ? this.tools.browserVersion(browser) : null, this.guide.view()]);
    const GB = (n) => `${Math.round(n / 1024 ** 3)} GB`;
    const lines = [
      `${APP} 版 ${VERSION}(${this.installed ? 'インストーラー' : 'フォルダから'}、Node.js ${process.versions.node})`,
      '',
      '■ したこと・起きたこと(ここに書いてください)',
      '',
      '',
      '■ PC',
      `${o.version()} ${o.release()}`,
      `CPU: ${o.cpus()[0]?.model.trim() || '不明'}(${o.cpus().length} スレッド) / メモリー: ${GB(o.totalmem())}(空き ${GB(o.freemem())})`,
      ...gpus.map((g) => `画面: ${g}`),
      `ブラウザ: ${browser ? `${path.win32.basename(browser)} ${version}` : '見つかりません'} / ${found.ffmpeg.text}`,
      '',
      '■ 使い方',
      `使い方: ${settings.guide.use || '未選択'} / 配信ソフト: ${this.software.name}(${this.software.connected ? 'つながっている' : 'つながっていない'}) / 配信中: ${yes(state.streaming)} / 録画中: ${yes(state.recording)}`,
      `ゲーム: ${state.game?.current?.name || 'なし'} / 読み上げ: ${settings.tts.enabled ? settings.tts.engine : 'オフ'}`,
      ...(this.software.id === 'studio' ? this.studioLines() : []),
      '',
      '■ 直近の記録',
      ...this.tools.recentLogs().slice(-LOGS).map(logLine),
    ];
    let user = '';
    try {
      user = o.userInfo().username;
    } catch {
      // 名前がわからなくても、フォルダの形から伏せる
    }
    const { twitch, youtube, x } = settings;
    return hidePerson(hideSecrets(lines.join('\n'), Object.values(secrets)), { names: [twitch.login, twitch.displayName, youtube.channelTitle, youtube.channelId, x.username], user, home: o.homedir(), host: o.hostname() });
  }
}
