// グラフィックボードの重さを、NVIDIA のドライバーに付いてくる nvidia-smi で読む。
// 1つを動かしたままにして、2秒ごとに1行もらう。NVIDIA でない PC では、GPU の欄が空になるだけ。
import os from 'node:os';
import { spawn } from 'node:child_process';
import { createLogger } from '../util/log.js';

const log = createLogger('PC の重さ');
const FIELDS = { gpu: 'utilization.gpu', enc: 'utilization.encoder', vram: 'memory.used', vramTotal: 'memory.total', clock: 'clocks.gr', temp: 'temperature.gpu' };
const MORE = { power: 'power.draw', slow: 'clocks_event_reasons.active' }; // 古いドライバーでは読めないことがある
const EMPTY = Object.fromEntries(Object.keys({ ...FIELDS, ...MORE }).map((k) => [k, null]));
const OLD_MS = 7000; // これより古い値は使わない

// GPU が自分で速さを落とした理由。p: 電力の上限、t: 温度、h: 保護(電源や熱のきけん)。なければ「-」
function slowOf(cell) {
  if (!/^0x[0-9a-f]+$/i.test(cell ?? '')) return null;
  const bits = Number(cell);
  return [[0x4, 'p'], [0x20, 't'], [0x8 | 0x40 | 0x80, 'h']].filter(([b]) => bits & b).map(([, c]) => c).join('') || '-';
}

export function parseGpuLine(line) {
  const cells = line.split(',').map((c) => c.trim());
  const keys = Object.keys(FIELDS);
  if (cells.length !== keys.length && cells.length !== keys.length + 2) return null;
  const number = (c) => (/^\d+(\.\d+)?$/.test(c ?? '') ? Math.round(Number(c)) : null);
  return { ...Object.fromEntries(keys.map((k, i) => [k, number(cells[i])])), power: number(cells[keys.length]), slow: slowOf(cells[keys.length + 1]) };
}

export function startGpu({ command = 'nvidia-smi', run = spawn, now = Date.now } = {}) {
  let last = null;
  let at = 0;
  let rest = '';
  let stopped = false;
  let child;
  const open = (fields) => {
    let missing = false;
    rest = '';
    child = run(command, [`--query-gpu=${Object.values(fields).join(',')}`, '--format=csv,noheader,nounits', '-i', '0', '-l', '2'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    child.on('error', () => {
      missing = true;
      log.info('NVIDIA のグラフィックボードが見つからないので、CPU だけを記録します');
    });
    child.on('close', () => {
      if (stopped || missing) return;
      if (last) log.warn('グラフィックボードの重さを読めなくなりました');
      else if (fields !== FIELDS) open(FIELDS); // 知らない欄があると何も返らないので、前からの欄だけで読み直す
    });
    child.stdout.on('data', (d) => {
      const lines = (rest + d).split(/\r?\n/);
      rest = lines.pop().slice(-1000);
      for (const line of lines) {
        const v = parseGpuLine(line);
        if (v) [last, at] = [v, now()];
      }
    });
    try {
      if (child.pid) os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
    } catch {
      // 優先度を下げられなくても、軽いので続ける
    }
  };
  open({ ...FIELDS, ...MORE });
  return {
    latest: () => (last && now() - at < OLD_MS ? last : EMPTY),
    stop() {
      stopped = true;
      child.kill();
    },
  };
}
