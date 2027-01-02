// 今プレイしているゲームを、動いているプログラム(exe)の名前から見つける。
// 見つけたゲームの名前は、配信タイトルと Twitch のカテゴリーに使う。
import { execFile } from 'node:child_process';
import { knownGames } from './games.js';

// Windows の tasklist の CSV("名前","PID",...)から exe 名を取り出す
export function parseTasklistCsv(text) {
  const names = new Set();
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(/^"([^"]+)"/);
    if (m) names.add(m[1].toLowerCase());
  }
  return names;
}

export function parsePsOutput(text) {
  const names = new Set();
  for (const line of String(text).split(/\r?\n/)) {
    const name = line.trim().split('/').pop();
    if (name) names.add(name.toLowerCase());
  }
  return names;
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 8 * 1024 * 1024, timeout: 10000 }, (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout);
    });
  });
}

export async function listProcesses() {
  const names = process.platform === 'win32' ? parseTasklistCsv(await run('tasklist', ['/fo', 'csv', '/nh'])) : parsePsOutput(await run('ps', ['-A', '-o', 'comm=']));
  if (!names.size) throw new Error('動いているプログラムの一覧が読めませんでした'); // 空のはずはない。「ゲームなし」と取りちがえない
  return names;
}

// Unreal Engine のゲームは、「名前.exe」から「名前-Win64-Shipping.exe」が動くことが多いので、どちらでも同じゲームとみなす
const shipping = (exe) => exe.replace(/\.exe$/i, '-Win64-Shipping.exe');
const runs = (names, exe) => names.has(exe) || names.has(shipping(exe).toLowerCase());

// 自分で足した見分け方を先に調べる(本体が知っているゲームは games/)
export function findGame(processNames, userMappings = []) {
  for (const g of [...userMappings, ...knownGames()]) {
    if (g?.exe && runs(processNames, String(g.exe).toLowerCase())) {
      const body = shipping(g.exe); // 画面を出しているほうの名前(配信ソフトで映す窓を決めるのに使う)
      return { exe: g.exe, name: g.name || g.category || g.exe, category: g.category || g.name || '', ...(body !== g.exe && processNames.has(body.toLowerCase()) ? { process: body } : {}) };
    }
  }
  return null;
}

// いつも調べているもの同士で、数秒以内の一覧を使い回す(tasklist を何度も動かさない)
let recent = { at: -Infinity, list: null };
export function recentProcesses(now = Date.now(), read = listProcesses) {
  if (now - recent.at > 5000) {
    const list = read();
    recent = { at: now, list };
    list.catch(() => (recent = { at: -Infinity, list: null }));
  }
  return recent.list;
}

export async function detectGame(userMappings = [], lister = listProcesses) {
  return findGame(await lister(), userMappings);
}
