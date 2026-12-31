// Streamlabs の設定ファイルから、録画のフォルダだけを読む(書きかえない)。
// 配信キーが入る service.json は開かない。
import fs from 'node:fs';
import path from 'node:path';

export function parseIni(iniText) {
  const values = {};
  let section = '';
  for (const raw of String(iniText).replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const head = raw.match(/^\[(.+)\]$/);
    if (head) {
      section = head[1];
      continue;
    }
    const eq = raw.indexOf('=');
    if (eq > 0) values[`${section}.${raw.slice(0, eq)}`] = raw.slice(eq + 1);
  }
  return values;
}

// 録画のフォルダ。Streamlabs は OBS をもとにしているので、OBS の設定も同じ形
export function parseRecordDir(iniText) {
  const values = parseIni(iniText);
  const advanced = values['Output.Mode'] === 'Advanced';
  const dir = advanced ? values['AdvOut.RecFilePath'] : values['SimpleOutput.FilePath'];
  return dir ? dir.replace(/\\\\/g, '\\') : null;
}

export async function streamlabsRecordDir(env = process.env) {
  if (!env.APPDATA) return null;
  try {
    return parseRecordDir(await fs.promises.readFile(path.join(env.APPDATA, 'slobs-client', 'basic.ini'), 'utf8'));
  } catch {
    return null; // Streamlabs が入っていない
  }
}

// シーンの保存ファイルを、丸ごと写す(読むだけ。元のファイルは変えない)。
// アラートボックスなどの鍵入りの URL が入っているので、data/ の外に出さない
export async function backupScenes(dataDir, env = process.env, now = new Date()) {
  const from = path.join(env.APPDATA || '', 'slobs-client', 'SceneCollections');
  const names = env.APPDATA ? await fs.promises.readdir(from).catch(() => []) : [];
  const files = names.filter((n) => n.endsWith('.json'));
  if (!files.includes('manifest.json') || files.length < 2) throw new Error('今のシーンの保存ファイルが見つからず、バックアップを取れないので、やめました');
  const stamp = now.toISOString().replace(/\D/g, '').slice(0, 14);
  const to = path.join(dataDir, 'backups', `streamlabs-${stamp}`);
  await fs.promises.mkdir(to, { recursive: true });
  for (const n of files) await fs.promises.copyFile(path.join(from, n), path.join(to, n));
  return to;
}
