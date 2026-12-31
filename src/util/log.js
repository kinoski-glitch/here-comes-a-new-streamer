// 画面(コンソール)と操作パネルに出す記録。
// 鍵やトークンを書かないよう、呼び出し側でも気をつけること。
import { EventEmitter } from 'node:events';

export const logEvents = new EventEmitter();
const recent = [];
const MAX_RECENT = 300;
const LEVEL = { info: '情報', warn: '注意', error: 'エラー' };

export const logLine = (entry) => `[${new Date(entry.time).toTimeString().slice(0, 8)}] ${LEVEL[entry.level]} ${entry.scope}: ${entry.message}${entry.extra !== undefined ? ` (${typeof entry.extra === 'string' ? entry.extra : JSON.stringify(entry.extra)})` : ''}`;

function write(level, scope, message, extra) {
  const entry = {
    time: new Date().toISOString(),
    level,
    scope,
    message: String(message),
  };
  if (extra !== undefined) entry.extra = extra instanceof Error ? extra.message : extra;
  recent.push(entry);
  if (recent.length > MAX_RECENT) recent.shift();
  const line = logLine(entry);
  if (!process.env.HUB_QUIET) {
    if (level === 'error') console.error(line);
    else if (level === 'warn') console.warn(line);
    else console.log(line);
  }
  // プログラムのどこで起きたか。画面には出さず、ファイルにだけ残す
  const stack = level === 'error' && extra instanceof Error ? String(extra.stack || '').split('\n').slice(1, 6).join('\n') : '';
  logEvents.emit('log', entry, stack);
}

export function createLogger(scope) {
  return {
    info: (m, x) => write('info', scope, m, x),
    warn: (m, x) => write('warn', scope, m, x),
    error: (m, x) => write('error', scope, m, x),
  };
}

export function recentLogs() {
  return recent.slice();
}
