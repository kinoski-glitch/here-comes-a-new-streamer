// 回線の様子: Windows に付いてくる ping で、家のルーターと家の外に小さな合図を送り、返事の速さを見る。
// 家の中(Wi-Fi など)と外のどちらでゆれたかを分けるため、2か所に送る。
import { execFile, spawn } from 'node:child_process';

export const OUTSIDE = '1.1.1.1'; // Cloudflare の、だれでも使える窓口
const NONE = { ping: null, lost: null, home: null, homeLost: null };
const COUNT = 60; // 1回の起動で送る数。このツールが急に終わっても、ping は1分で止まる
const AGAIN_MS = 30000; // すぐ終わってしまうときに、起動し直すまで

// ping の文を読む。言葉は PC の言語でちがうので、空の行と「TTL=」だけを手がかりにする。返事がなければ null
export function pingReader(onReply) {
  let rest = '';
  let part = 'before';
  return (chunk) => {
    rest += chunk;
    const lines = rest.split(/\r?\n/);
    rest = lines.pop();
    for (const line of lines) {
      if (!line.trim()) {
        if (part === 'replies') part = 'summary';
      } else if (part === 'before') part = 'replies'; // 見出しの行
      else if (part === 'replies') {
        const m = /[=<]\s*(\d+)\s*ms\s+TTL=/i.exec(line);
        onReply(m ? Number(m[1]) : null);
      }
    }
  };
}

// 家のルーターのアドレス(外へ出るときの、いちばん優先の出口)。「route print」の文から読む
export function routerOf(text) {
  const found = String(text).split(/\r?\n/)
    .map((l) => /^\s*0\.0\.0\.0\s+0\.0\.0\.0\s+(\d+(?:\.\d+){3})\s+\d+(?:\.\d+){3}\s+(\d+)\s*$/.exec(l))
    .filter(Boolean)
    .sort((a, b) => a[2] - b[2]);
  return found[0]?.[1] || null;
}

const findRouter = () => new Promise((resolve) => {
  execFile('route.exe', ['PRINT', '-4', '0.0.0.0'], { windowsHide: true, encoding: 'latin1', timeout: 5000 }, (err, out) => resolve(err ? null : routerOf(out)));
});

// 1か所に送り続ける。take() は、前に聞いてからの、いちばん遅い返事(ms)と、返事がなかった数
function watch(getHost, run, againMs) {
  let replies = [];
  let answered = false; // 1度も返事がない相手は、返事をしない決まりかもしれないので数えない
  let child = null;
  let timer = null;
  let stopped = false;
  const start = async () => {
    const host = await getHost();
    if (stopped) return;
    const from = Date.now();
    let done = false;
    const again = () => {
      if (done || stopped) return;
      done = true;
      timer = setTimeout(start, Date.now() - from < againMs ? againMs : 0);
      timer.unref?.();
    };
    if (!host) return again();
    child = run('ping.exe', ['-n', String(COUNT), '-w', '1000', host], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const read = pingReader((ms) => {
      answered ||= ms !== null;
      replies.push(ms);
      if (replies.length > 100) replies.shift();
    });
    child.stdout.on('data', (d) => read(d.toString('latin1')));
    child.on('error', again);
    child.on('close', again);
  };
  start();
  return {
    take() {
      const list = answered ? replies : [];
      replies = [];
      const got = list.filter((ms) => ms !== null);
      return [got.length ? Math.max(...got) : null, list.length ? list.length - got.length : null];
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      child?.kill();
    },
  };
}

export function startNet({ run = spawn, router = findRouter, platform = process.platform, againMs = AGAIN_MS } = {}) {
  if (platform !== 'win32') return { take: () => ({ ...NONE }), stop() {} };
  const [outside, home] = [watch(async () => OUTSIDE, run, againMs), watch(router, run, againMs)];
  return {
    take() {
      const [[ping, lost], [near, homeLost]] = [outside.take(), home.take()];
      return { ping, lost, home: near, homeLost };
    },
    stop() {
      outside.stop();
      home.stop();
    },
  };
}
