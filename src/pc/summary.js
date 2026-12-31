// PC の重さと回線の記録を、パネルに出す形にまとめる
const GAP_MS = 5 * 60000; // これより長くあいたら、別の回とみなす
const MAX_POINTS = 240; // グラフの横の点の数
export const BUSY = 95; // これ以上を「めいっぱい」とみなす(%)
const SHAKY = { lost: 2, more: 50 }; // 返事がこれだけなかったか、ふだんよりこれだけ(ms)遅ければ「ゆれていた」

const STATES = [
  ['', 'ゲームだけ'],
  ['r', 'ゲーム + 録画'],
  ['s', 'ゲーム + 配信'],
  ['sr', 'ゲーム + 配信 + 録画'],
];
const stateOf = (flags) => ['s', 'r'].filter((c) => flags.includes(c)).join('');

const values = (list, key) => list.map((s) => s[key]).filter((v) => v !== null && v !== undefined);
const avg = (v) => (v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null);
const max = (v) => (v.length ? v.reduce((a, b) => Math.max(a, b)) : null);
const sum = (v) => (v.length ? v.reduce((a, b) => a + b, 0) : null);
const share = (v) => (v.length ? Math.round((v.filter((x) => x >= BUSY).length / v.length) * 100) : null);

export function summarize(samples, sampleMs = 2000) {
  const sorted = [...samples].sort((a, b) => a.time - b.time);
  const runs = [];
  for (const s of sorted) {
    const run = runs.at(-1);
    if (run && s.time - run.at(-1).time <= GAP_MS) run.push(s);
    else runs.push([s]);
  }
  // くらべるのはゲーム中だけ。場面探しが動いていたあいだは、その重さが混ざるので外す
  const playing = sorted.filter((s) => s.flags.includes('g') && !s.flags.includes('f'));
  const groups = STATES.map(([key, name]) => {
    const list = playing.filter((s) => stateOf(s.flags) === key);
    const [gpu, enc, cpu] = ['gpu', 'enc', 'cpu'].map((k) => values(list, k));
    return {
      name,
      minutes: Math.round((list.length * sampleMs) / 60000),
      count: list.length,
      gpu: { avg: avg(gpu), busy: share(gpu) },
      enc: { avg: avg(enc), busy: share(enc) },
      cpu: { avg: avg(cpu), busy: share(cpu) },
      vram: max(values(list, 'vram')),
      temp: max(values(list, 'temp')),
      ping: { avg: avg(values(list, 'ping')), max: max(values(list, 'ping')), lost: sum(values(list, 'lost')) },
    };
  }).filter((g) => g.count);
  return { vramTotal: max(values(sorted, 'vramTotal')), groups, runs: runs.map((r) => chart(r, sampleMs)) };
}

// from から to までの重さを、同じ日の同じ状態のときの平均(ふだん)と並べる。記録がなければ null
export function compare(samples, from, to) {
  const near = samples.filter((s) => s.time >= from && s.time <= to);
  if (!near.length) return null;
  const state = stateOf(near.at(-1).flags);
  const usual = samples.filter((s) => s.flags.includes('g') && !s.flags.includes('f') && stateOf(s.flags) === state && (s.time < from || s.time > to));
  const row = (k) => ({ avg: avg(values(near, k)), max: max(values(near, k)), usual: avg(values(usual, k)) });
  const net = netOf({ ...row('ping'), lost: sum(values(near, 'lost')) }, { ...row('home'), lost: sum(values(near, 'homeLost')) });
  return { name: STATES.find(([key]) => key === state)[1], net, game: near.at(-1).flags.includes('g'), gpu: row('gpu'), enc: row('enc'), cpu: row('cpu'), vram: max(values(near, 'vram')) };
}

// 回線がゆれていたか。at: 'home' 家の中かも / 'outside' 家の外かも / 'somewhere' どちらかわからない / 'calm' ふだんどおり。測っていなければ null
function netOf(ping, home) {
  if (ping.lost === null) return null;
  const shaky = (r) => r.lost >= SHAKY.lost || (r.max !== null && r.max - (r.usual ?? r.avg) >= SHAKY.more);
  const at = !shaky(ping) ? 'calm' : home.lost === null ? 'somewhere' : shaky(home) ? 'home' : 'outside';
  return { ping, home, at };
}

// 1回分を、同じ長さの区切りにまとめる。区切りごとに平均といちばん高い値を残す
function chart(list, sampleMs) {
  const from = list[0].time;
  const to = list.at(-1).time;
  const step = Math.max(sampleMs, Math.ceil((to - from + 1) / MAX_POINTS));
  const points = [...Map.groupBy(list, (s) => Math.floor((s.time - from) / step))].map(([i, b]) => {
    const pair = (k) => [avg(values(b, k)), max(values(b, k))];
    return { t: from + i * step, gpu: pair('gpu'), enc: pair('enc'), cpu: pair('cpu'), ping: pair('ping'), lost: sum(values(b, 'lost')), home: max(values(b, 'home')), core: max(values(b, 'core')), vram: max(values(b, 'vram')), clock: avg(values(b, 'clock')), temp: max(values(b, 'temp')), power: avg(values(b, 'power')), slow: ['p', 't', 'h'].filter((c) => b.some((s) => s.slow?.includes(c))).join(''), flags: ['g', 's', 'r', 'f'].filter((c) => b.some((s) => s.flags.includes(c))).join('') };
  });
  return { from, to, step, points };
}
