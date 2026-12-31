// グラフィックボードのドライバーがエラーを出した時刻を、Windows の記録から読む。
// 読むのは、NVIDIA のドライバーのエラーと、「ディスプレイ ドライバーが止まって回復した」(4101)だけ
import { execFile } from 'node:child_process';
import { createLogger } from '../util/log.js';

const log = createLogger('PC の重さ');
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_STARTS_AT = 5; // 1日の区切り(朝5時)
const SAME_MS = 10000; // 1回の不調で続けて出たものは、1回と数える

const run = (args) => new Promise((resolve, reject) => {
  execFile('wevtutil', args, { windowsHide: true, timeout: 8000, maxBuffer: 4 * 1024 * 1024 }, (err, out) => (err ? reject(err) : resolve(out)));
});

export function parseEvents(xml) {
  const times = [...String(xml).matchAll(/<Event[ >].*?<TimeCreated SystemTime=['"]([^'"]+)['"]/gs)].map((m) => Date.parse(m[1])).filter(Number.isFinite).sort((a, b) => a - b);
  return times.filter((t, i) => i === 0 || t - times[i - 1] > SAME_MS);
}

export async function driverErrors(day, { read = run, platform = process.platform } = {}) {
  const m = DAY.exec(day);
  if (!m) throw new Error('日付の形が正しくありません');
  if (platform !== 'win32') return [];
  const at = (add) => new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + add, DAY_STARTS_AT).toISOString();
  const query = `*[System[((Provider[@Name='nvlddmkm'] and (Level=1 or Level=2)) or (Provider[@Name='Display'] and EventID=4101)) and TimeCreated[@SystemTime>='${at(0)}' and @SystemTime<'${at(1)}']]]`;
  try {
    return parseEvents(await read(['qe', 'System', `/q:${query}`, '/f:xml', '/c:200']));
  } catch (err) {
    log.warn('ドライバーのエラーの記録を読めませんでした', err.code || '');
    return [];
  }
}
