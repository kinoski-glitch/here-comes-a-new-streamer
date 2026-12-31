// OBS の設定ファイルから、録画のフォルダだけを読む(書きかえない)。
// 配信キーが入る service.json は開かない。
import fs from 'node:fs';
import path from 'node:path';
import { parseIni, parseRecordDir } from '../streamlabs/files.js';

const home = (env) => path.join(env.APPDATA || '', 'obs-studio');
const read = (file) => fs.promises.readFile(file, 'utf8').catch(() => '');

export async function obsRecordDir(env = process.env) {
  if (!env.APPDATA) return null;
  // 今のプロファイルの名前は、OBS 31 から user.ini、それより前は global.ini にある
  for (const name of ['user.ini', 'global.ini']) {
    const dir = parseIni(await read(path.join(home(env), name)))['Basic.ProfileDir'];
    if (!dir || path.basename(dir) !== dir) continue;
    const found = parseRecordDir(await read(path.join(home(env), 'basic', 'profiles', dir, 'basic.ini')));
    if (found) return found;
  }
  return null;
}

// シーンの保存ファイルを、丸ごと写す(読むだけ)。鍵入りの URL が入っていることがあるので、data/ の外に出さない
export async function backupObsScenes(dataDir, env = process.env, now = new Date()) {
  const from = path.join(home(env), 'basic', 'scenes');
  const names = env.APPDATA ? await fs.promises.readdir(from).catch(() => []) : [];
  const files = names.filter((n) => n.endsWith('.json'));
  if (!files.length) throw new Error('今のシーンの保存ファイルが見つからず、バックアップを取れないので、やめました');
  const to = path.join(dataDir, 'backups', `obs-${now.toISOString().replace(/\D/g, '').slice(0, 14)}`);
  await fs.promises.mkdir(to, { recursive: true });
  for (const n of files) await fs.promises.copyFile(path.join(from, n), path.join(to, n));
  return to;
}
