// Windows のごみ箱。入らない大きさのものは、そのまま完全に消えてしまうので、先に大きさを調べる。
import path from 'node:path';
import { execFile } from 'node:child_process';

const SCRIPT = path.join(import.meta.dirname, 'trash.ps1');

function run(target, what) {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT],
      { windowsHide: true, timeout: 60000, env: { ...process.env, HUB_PATH: path.win32.normalize(target), HUB_DO: what } },
      (err, stdout) => {
        try {
          if (err) throw err;
          resolve(JSON.parse(stdout));
        } catch {
          reject(new Error('Windows のごみ箱を使えませんでした'));
        }
      },
    );
  });
}

// そのファイルのドライブのごみ箱。max: 入る量(わからないときと、ごみ箱を使わない設定のときは null)/ used: いま入っている量
export async function binInfo(target) {
  if (process.platform !== 'win32') return { max: null, used: null };
  const r = await run(target, 'info');
  return { max: r.off || !r.max ? null : r.max, used: r.used ?? null };
}

export async function putInBin(target) {
  const r = await run(target, 'put');
  if (r.left) throw new Error('ごみ箱に入れられませんでした。ほかのソフトが使っていないか確かめてください');
}
