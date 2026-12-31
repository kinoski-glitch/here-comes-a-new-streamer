// 画面(コンソール)と操作パネルに出す記録。
// 鍵やトークンを書かないよう、呼び出し側でも気をつけること。
import { EventEmitter } from 'node:events';

export const logEvents = new EventEmitter();
const recent = [];
const MAX_RECENT = 300;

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
  const line = `[${new Date(entry.time).toTimeString().slice(0, 8)}] ${level === 'error' ? 'エラー' : level === 'warn' ? '注意' : '情報'} ${scope}: ${entry.message}` +
    (entry.extra !== undefined ? ` (${typeof entry.extra === 'string' ? entry.extra : JSON.stringify(entry.extra)})` : '');
  if (!process.env.HUB_QUIET) {
    if (level === 'error') console.error(line);
    else if (level === 'warn') console.warn(line);
    else console.log(line);
  }
  logEvents.emit('log', entry);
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
