// 使う人の行動を数える。押したボタンと、ドライブゲージの減り方・カメラの動き・体力の減りを合わせて決める。計算だけ。
// kind: abare(小技の暴れ)・special(無敵技の暴れ)・rush(ドライブラッシュ)・cancel(キャンセルラッシュ)・impact・parry・dreversal(ドライブリバーサル)・od・jump(自分のジャンプ)・antiair(相手のジャンプ)・throw(投げに来られた)。
// foeimpact は相手のドライブインパクトで、how に使う人の対応が入る: back(インパクトで返した)・beat(技や投げ、跳んでからの攻撃で反撃した)・safe(ガードした・かわした)・wall(ガードしたが、壁に当たって追撃された)・hit(受けた)。
// ok は、うまくいった(true)・やられた(false)・どちらでもない(null)。cost は使ったゲージの本数

const near = (list, a, b) => list.some((h) => h.from <= b && h.to >= a);
const has = (keys, ...want) => want.every((k) => keys.includes(k));
const side = (dir) => ([1, 4, 7].includes(dir) ? 'L' : [3, 6, 9].includes(dir) ? 'R' : '');

// 相手の打撃が COUNTER・PUNISH COUNTER で当たった字
const struckAt = (round) => (round.signs || []).filter((s) => s.who === 'foe' && (s.kind === 'counter' || s.kind === 'punish'));

// ---- ゲージ ----
const DROP = 0.3; // これより小さい減りは、読みのぶれのことがある

// 前後2コマとくらべたまん中の値。前を何かが通って、一瞬ちがって見えた所をならす
function smooth(levels) {
  const rows = levels.filter((x) => x.level !== null);
  return rows.map(({ t }, i) => {
    const list = rows.slice(Math.max(0, i - 2), i + 3).map((x) => x.level).sort((a, b) => a - b);
    return { t, level: list[Math.floor(list.length / 2)] };
  });
}

// 続けて減った所 [{ t, size, before, after }]。levels: [{ t, level: 本数 か null }](1秒に10回)
export function findDrops(levels) {
  const rows = smooth(levels);
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    if (rows[i - 1].level - rows[i].level < 0.15) continue;
    const before = rows[i - 1].level;
    let k = i;
    while (k + 1 < rows.length && rows[k + 1].t - rows[i].t <= 0.6 && rows.slice(k + 1, k + 4).some((x) => rows[k].level - x.level >= 0.15)) k++;
    const after = rows[k].level;
    const later = rows.filter((x) => x.t > rows[k].t + 0.2 && x.t <= rows[k].t + 1.2).map((x) => x.level).sort((a, b) => a - b);
    const size = Math.round((before - after) * 10) / 10;
    // 大きく減ったのにすぐもどるのは、演出などで見えなかっただけ
    const real = size < 1.9 || !later.length || later[Math.floor(later.length / 2)] < before - size * 0.5;
    if (size >= DROP && real) out.push({ t: rows[i].t, size, before, after });
    i = k;
  }
  return out;
}

// ---- ボタン ----
// 押したボタンのまとまり [{ t, dir, keys, held }]。0.05秒以内は同時押し。held は、そのとき押さえていたボタン全部
function presses(changes) {
  const out = [];
  changes.forEach((c, i) => {
    const fresh = c.keys.filter((k) => !changes[i - 1]?.keys.includes(k));
    if (!fresh.length) return;
    const last = out.at(-1);
    if (last && c.t - last.t <= 0.05) {
      last.keys.push(...fresh);
      last.held = c.keys;
    } else out.push({ t: c.t, dir: c.dir, keys: [...fresh], held: c.keys });
  });
  return out;
}

const isImpact = (p) => has(p.keys, 'DI') || has(p.keys, 'HP', 'HK');
const isParry = (p) => has(p.keys, 'DP') || has(p.keys, 'MP', 'MK');
const easyOd = (p) => has(p.held, 'AUTO', 'SP') && (has(p.keys, 'SP') || has(p.keys, 'AUTO')); // モダンの、アシスト+必殺技
const isAttack = (p) => !isParry(p) && !isImpact(p) && p.keys.some((k) => /^[LMH][PK]?$|^SP$/.test(k));
const isOd = (p) => easyOd(p) || ['P', 'K'].some((x) => p.keys.filter((k) => ['L', 'M', 'H'].includes(k[0]) && k[1] === x).length >= 2);

// 同じ横の向きを2回、続けて入れたか(ダッシュ)
function dashed(changes, from, to) {
  let [last, at] = ['', -Infinity];
  return changes.some((c, i) => {
    const now = side(c.dir);
    if (!now || side(changes[i - 1]?.dir) === now) return false;
    const twice = now === last && c.t - at <= 0.35 && c.t >= from && c.t <= to;
    [last, at] = [now, c.t];
    return twice;
  });
}

// 横の向きを新しく入れたか(大きく減っているなら、これだけでもラッシュとわかる)
const stepped = (changes, from, to) => changes.some((c, i) => c.t > from && c.t <= to && side(c.dir) && side(changes[i - 1]?.dir) !== side(c.dir));

const MOTION = /^(レバー1回転|[←↑→↓↖↗↘↙]{2,})\+/; // コマンド技
const CANCEL = [0.1, 0.55]; // キャンセルラッシュの前に、技のボタンを押してからの秒
const LAG = { DP: 0.7, now: 0.2, guard: 0.4 }; // 押してからゲージが減るまで。ラッシュは、当たった技の止まりのあとに出るので長い

// ゲージが減った所ごとに、直前のボタンから、何をしたかを決める。押していないのに減ったものは、相手に減らされた分
function driveActions({ changes, commands }, levels, mine, { facing, reversals, struck, burnout }) {
  const list = presses(changes);
  const uses = new Map(); // 押したボタン → その分の減り(2段に見えたら足す)
  for (const d of findDrops(levels)) {
    if (burnout.some(([a, b]) => d.t > a + 0.3 && d.t < b - 0.3)) continue; // ゲージがないときに、色が見えただけ
    const pressed = (f, lag) => list.findLast((p) => f(p) && p.t >= d.t - lag && p.t <= d.t + 0.1);
    const parry = pressed(isParry, LAG.DP);
    const other = pressed((p) => isImpact(p) || isOd(p), LAG.now) || pressed((p) => isImpact(p) && side(p.dir), LAG.guard);
    const p = parry && (!other || d.size >= 2.5) ? parry : other;
    if (!p) continue;
    const u = uses.get(p);
    if (u) Object.assign(u, { size: Math.round((u.size + d.size) * 10) / 10, after: d.after });
    else uses.set(p, { ...d });
  }
  const out = [];
  for (const [p, { t, size, before, after }] of uses) {
    const add = (kind) => out.push({ t: p.t, kind, cost: size, ok: null });
    const enough = (cost) => size >= Math.min(cost, before) * 0.75; // 足りないときは、残り全部を使って出る
    if (isParry(p) && !isImpact(p)) {
      // 3本ないときのキャンセルラッシュは、残り全部を使ってバーンアウトする。直前に出した技がなければ、キャンセルではない
      const emptied = before > 0.7 && before <= 3 && (after <= 0.1 || burnout.some(([a]) => a >= p.t - 0.1 && a <= p.t + 1.3));
      const move = list.some((x) => isAttack(x) && p.t - x.t >= CANCEL[0] && p.t - x.t <= CANCEL[1]);
      if (size >= 2.5 || (move && (emptied || size >= 1.9))) add('cancel');
      else if ((size >= 1.6 && stepped(changes, p.t, t + 0.5)) || (size >= 0.7 && dashed(changes, p.t - 0.3, t + 0.5))) add('rush');
      else if (size >= 0.45 && !near(mine, p.t - 0.3, t + 0.05)) add('parry');
    } else if (isImpact(p)) {
      if (!enough(1) || size > 2.4) continue;
      const wake = reversals.some((r) => Math.abs(r - p.t) <= 0.25) && side(p.dir) === facing; // 起き上がりは1本で出る
      const kind = size >= 1.5 || wake ? 'dreversal' : 'impact';
      // 先に打撃を受けて、出なかったもの。インパクトの出がかりを止められた COUNTER は、出したうちに入れる
      if (!struck.some((x) => Math.abs(x.t - p.t) <= 0.2 && (kind === 'dreversal' || x.kind === 'punish'))) add(kind);
    } else if (enough(2) && size >= 0.8 && size <= 2.4 && !near(mine, t - 0.25, t + 0.05) && (easyOd(p) || commands.some((c) => c.t >= p.t - 0.5 && c.t <= p.t + 0.06 && MOTION.test(c.text)))) add('od');
  }
  return out;
}

// ---- ジャンプ ----
const OWN_JUMP = [-0.15, 0.75]; // 上を入れてから、カメラが動き始めるまで
const AIR_SEC = 0.85; // カメラが動き始めてから、着地するまで
const THROWN = 0.5; // 攻撃を受けてからこれより短ければ、打ち上げられている
const FOE_JUMP = { sec: 0.7, rise: [18, 40], err: 16.2 }; // これから外れるものは、投げや超必殺技の演出

function jumpActions({ commands, changes, humps }, mine, foe, struck) {
  const ups = commands.filter((c) => c.jump);
  const rising = commands.filter((c) => /^(→↓↘|←↓↙|↘↓↘|↙↓↙)\+.*P/.test(c.text)); // 昇竜拳のような、自分が浮く技
  const raised = (t) => changes.some((c, i) => c.dir >= 7 && !(changes[i - 1]?.dir >= 7) && t >= c.t + OWN_JUMP[0] && t <= c.t + OWN_JUMP[1]);
  // 動けるようになるのを待って、上を入れっぱなしにしていた
  const holding = (t) => changes.some((c, i) => {
    if (c.dir < 7 || changes[i - 1]?.dir >= 7) return false;
    const end = changes.slice(i).find((x) => x.dir < 7)?.t ?? c.t;
    return end - c.t >= 0.3 && c.t <= t + 0.1 && end >= t - 0.3;
  });
  // 自分の投げで、相手と一緒に浮いた(入力のあとに浮き、下りたころに相手の体力が減る)
  const threw = (t) => commands.some((c) => /^通常投げ|の入力\(投げ|^レバー1回転/.test(c.text) && c.t >= t - 0.6 && c.t <= t + 0.1) && near(foe, t + 0.9, t + 1.9);
  const over = [...mine, ...foe].find((h) => h.after <= 0.005)?.to ?? Infinity; // 倒れたあとに浮いたもの
  return humps.flatMap(({ t, end, rise, err }) => {
    if (t > over) return [];
    if (near(mine, t - THROWN, t + 0.05) || near(foe, t - 0.4, t + 0.05)) return [];
    const own = ups.some((c) => t >= c.t + OWN_JUMP[0] && t <= c.t + OWN_JUMP[1]) || holding(t);
    if (!own && struck.some((s) => s.t >= t - 0.3 && s.t <= t + 0.15)) return []; // つかまれて、体力が減る前に浮いた
    // 1回転の途中の上入力で跳んだものは、どちらのジャンプにも数えない
    if (!own && (raised(t) || threw(t) || end - t < FOE_JUMP.sec || rise < FOE_JUMP.rise[0] || rise > FOE_JUMP.rise[1] || err > FOE_JUMP.err || rising.some((c) => t >= c.t - 0.1 && t <= c.t + 0.5))) return [];
    const first = (list) => list.find((h) => h.from >= t + 0.1 && h.from <= t + AIR_SEC)?.from ?? Infinity;
    const [a, b] = [first(mine), first(foe)];
    return [{ t, kind: own ? 'jump' : 'antiair', cost: 0, ok: a === b ? null : b < a }];
  });
}

// ---- 投げ ----
// 通常投げは体力の 12%、PUNISH COUNTER なら約 20%。つかまれてから減るまで、ほかの減りはなく、減った瞬間に打撃の COUNTER の字も出ない
const THROW = { lost: [[0.11, 0.13], [0.19, 0.21]], sec: 0.6, quiet: 1, sign: 0.35 };
const TECH = [0.6, 0.1]; // つかまれている間に、抜けようとしてボタンを同時に押している(減る前・あとの秒)
const HIDDEN = 1.3; // 減る前のこの間にゲージが見えなければ、超必殺技の演出

// 投げ抜け(THROW ESCAPE の字)と、投げられた所。投げられたかは体力の減り方とボタンからの見こみ
// read: { changes, levels }。なければ体力の減り方だけで、通常投げの分だけを見こむ
export function throwActions(round, read = null) {
  if (!round.signs) return [];
  const mine = round.mine.flatMap((a) => a.parts || [a]);
  const escaped = round.signs.filter((s) => s.who === 'mine' && s.kind === 'escape').map((s) => ({ t: s.t, kind: 'throw', cost: 0, ok: true }));
  const struck = struckAt(round);
  const tech = read && presses(read.changes).filter((p) => has(p.keys, 'TH') || p.keys.filter((k) => /^[LMH][PK]?$/.test(k)).length >= 2).map((p) => p.t);
  const thrown = mine.filter((h, i) => {
    const lost = Math.round((h.before - h.after) * 100) / 100;
    if (!(read ? THROW.lost : THROW.lost.slice(0, 1)).some(([a, b]) => lost >= a && lost <= b)) return false;
    if (h.to - h.from > THROW.sec + 0.01 || h.from - round.from <= 2.5 || (i && h.from - mine[i - 1].to < THROW.quiet)) return false;
    if (struck.some((s) => Math.abs(s.t - h.from) <= THROW.sign)) return false;
    return !read || (tech.some((t) => t >= h.from - TECH[0] && t <= h.from + TECH[1]) && !read.levels.some((x) => x.level === null && x.t >= h.from - HIDDEN && x.t <= h.from));
  }).map((h) => ({ t: h.from, kind: 'throw', cost: 0, ok: false }));
  return [...escaped, ...thrown];
}

// ---- 暴れ ----
const LIGHT = /^(しゃがみ|[←→↙↘↓]\+)?弱[PK]$/;
const STRIKE = /弱|中|強|^SP|インパクト/;
const TECHED = /^(しゃがみ|[←→↙↘↓]\+)?[弱中強]P(\+[弱中強]P)+|投げ/; // 起き上がりの受け身や、投げ抜けの入力。攻めの技ではない
const AFTER = { guard: 0.6, hit: 0.2, wake: 0.8, end: 2.1 }; // ガード・攻撃を受けてから、暴れとみる秒
const REACH = 0.45; // 小技を押してから、当たるまで。これより遅いものは、別の攻防
const BEATEN = 0.6; // 小技を押してから、つぶされるまで
const LIGHT_HIT = 0.015; // 小技1発で減る体力より、少し小さい値
const UP = 1.1; // 倒れてから、起き上がって技を出せるまで
const EARLY = 0.06; // 体力は1秒に10回しか読まないので、押したのと同時か、少し前に減って見えることがある
const PRESSED = 1; // これより短い間の連打は、1回とみる
const SPECIAL_SEC = 3.5; // 無敵技の結果を見る長さ(超必殺技は、演出のあとに体力が減る)
const REAL = 0.02; // これより小さい減りは、読みのぶれのこともある

// ガードして、ゲージが少しけずられた所
function guards(levels, mine, uses, burnout) {
  const rows = levels.filter((x) => x.level !== null);
  return rows.filter(({ t, level }, i) => {
    if (!i || i === rows.length - 1) return false;
    const before = rows[i - 1].level;
    return before - level >= 0.15 && before - level < 1.3 && before - rows[i + 1].level >= 0.12
      && !burnout.some(([a, b]) => t > a && t < b) && !uses.some((a) => t >= a.t - 0.1 && t <= a.t + 1.3) && !near(mine, t - 0.35, t + 0.15);
  }).map((x) => x.t);
}

// 小技の暴れ。字が出ないので、受けたあとに押した弱攻撃のうち、当たったか、COUNTER でつぶされたものだけを数える
function lightActions(round, { commands, humps }, levels, allMine, allFoe, done) {
  // 残りがほとんどない体力は、0 と読みちがえることがある。ラウンドが続いていれば、減っていない
  const real = (h) => h.before - h.after >= LIGHT_HIT && !(h.after <= 0.005 && h.before < 0.05 && round.to - h.to > 3);
  const [mine, foe] = [allMine, allFoe].map((list) => list.filter(real));
  const signs = round.signs || [];
  const burnout = round.burnout?.mine || [];
  const uses = done.filter((a) => a.cost > 0);
  const guarded = guards(levels, mine, uses, burnout);
  const struck = struckAt(round);
  const sign = (kind, a, b) => signs.some((s) => s.who === 'mine' && s.kind === kind && s.t >= a && s.t <= b);
  const attacks = commands.filter((c) => STRIKE.test(c.text) && !LIGHT.test(c.text) && !TECHED.test(c.text));
  const out = [];
  // 上を入れたあとにカメラが上がった、自分のジャンプ。起き上がりを待つ間の上では、上がらない
  const leaps = humps.filter((u) => !near(mine, u.t - 0.15, u.t + 0.05) && commands.some((c) => c.jump && u.t >= c.t - 0.05 && u.t <= c.t + OWN_JUMP[1]));
  const others = humps.filter((u) => !leaps.includes(u) && !near(mine, u.t - 0.3, u.t + 0.1)); // 相手の跳びこみ
  for (const { t, text } of commands) {
    if (!LIGHT.test(text) || (out.length && t - out.at(-1).t < PRESSED)) continue;
    const [byHit, byGuard] = [t - (mine.findLast((h) => h.to <= t)?.to ?? -Infinity), t - (guarded.findLast((x) => x <= t) ?? -Infinity)];
    const guard = byGuard <= AFTER.guard && byGuard < byHit;
    if (!guard && (byHit < AFTER.hit || byHit > AFTER.end)) continue;
    const gap = guard ? byGuard : byHit;
    const wake = !guard && byHit >= AFTER.wake;
    // 自分の攻めの続き
    if (near(foe, t - gap + 0.001, t - EARLY) || done.some((a) => (a.kind === 'jump' || a.cost > 0) && a.t > t - 1.4 && a.t < t + 0.1)) continue;
    if (leaps.some((u) => u.t < t && u.end > t - 0.5) || others.some((u) => u.t < t - 0.2 && u.end > t)) continue;
    if (attacks.some((c) => (wake ? MOTION.test(c.text) && c.t > Math.max(t - 0.9, t - gap + UP) && c.t < t - 0.3 : c.t > t - gap - (guard ? 1 : 0) && c.t < t - 0.2))) continue;
    if (done.some((a) => a.kind === 'antiair' && a.t > t - 0.9 && a.t < t + 0.3)) continue; // 相手の跳びこみを落とした、対空
    // つかまれている間の連打と、字の出た技
    if (done.some((a) => a.kind === 'throw' && a.ok === false && t > a.t - 0.4 && t < a.t + 0.7) || sign('reversal', t - 1, t + 1)) continue;
    const first = (list, sec) => list.find((h) => h.from >= t - EARLY && h.from <= t + sec)?.from ?? Infinity;
    const [won, hurt] = [first(foe, REACH), first(mine, BEATEN)];
    const mark = struck.find((s) => s.t >= t - 0.05 && s.t <= t + BEATEN && near(mine, s.t - 0.4, s.t + 2))?.t ?? Infinity; // 投げは、体力が減るまでに2秒近くかかる
    const lost = mark === Infinity ? Infinity : Math.min(mark, hurt); // 字は、体力が減ったあとに読めることがある
    const at = Math.min(won, lost);
    if (Math.abs(won - lost) <= 0.15 || Math.abs(won - hurt) <= 0.1) continue; // 相打ち
    if (at === Infinity || hurt < at) continue; // 結果がないか、字なしで受けた(技が出ていなかった)
    if (guarded.some((x) => x > t - 0.05 && x < Math.min(at, t + 0.45))) continue; // まだガードしていた
    // 当たったのが、あとから押したほかの技
    if (won < lost && attacks.some((c) => c.t > t + 0.05 && c.t < won - 0.05)) continue;
    if (won < lost && sign('punish', t - 0.1, won + 0.4)) continue; // 相手のすきに当てた、確定反撃
    out.push({ t, kind: 'abare', cost: 0, ok: won < lost });
  }
  return out;
}

// 無敵技の暴れ。REVERSAL の字が出たコマンド技
function specialActions(reversals, commands, mine, foe, done, struck, burnout) {
  return reversals.filter((t) => {
    if (done.some((a) => ['dreversal', 'impact', 'parry'].includes(a.kind) && Math.abs(a.t - t) <= 0.6)) return false;
    const list = commands.filter((c) => c.t >= t - 0.35 && c.t <= t + 0.1);
    return list.some((c) => MOTION.test(c.text) || c.keys?.includes('SP')) && !list.some((c) => c.text.startsWith('レバー1回転'));
  }).map((t) => ({ t, kind: 'special', cost: 0, ok: specialResult(t, mine, foe, struck, burnout) }));
}

const PUNISHED = 4.2; // ガードされた超必殺技が、反撃を受けるまで
const CHIP = 0.08; // バーンアウトした相手は、ガードしていてもこのくらい減る

// 無敵技が通ったか。true・false・null(どちらでもない)
function specialResult(t, mine, foe, { hits, wins }, burnout) {
  const inside = (h) => h.before - h.after >= REAL && h.from >= t && h.from <= t + SPECIAL_SEC;
  const punished = hits.find((s) => s.kind === 'punish' && s.t >= t + 0.3 && s.t <= t + PUNISHED)?.t ?? Infinity;
  const chip = (h) => h.before - h.after < CHIP && burnout.some(([a, b]) => h.from > a && h.from < b) && !wins.some((s) => s >= t - 0.1 && s <= h.to + 0.4);
  const hurt = Math.min(mine.find(inside)?.from ?? Infinity, punished);
  const won = foe.find((h) => inside(h) && !chip(h))?.from ?? Infinity;
  if (hurt < Infinity || won < Infinity) return won <= hurt;
  // 前の攻撃の減りとつながって、1つに見えているもの
  const joined = (list) => list.some((h) => h.from < t && h.to >= t + 0.6);
  return joined(foe) === joined(mine) ? null : joined(foe);
}

const HIT = [0.3, 1.1]; // インパクトを押してから、当たるまで
const PAINTED = [-0.8, 0.85]; // 押してから、体の後ろに塗りが見えるまで。相手のインパクトとぶつかると遅い

// ---- 相手のインパクト ----
const STRIKE_SEC = [0.3, 1.1]; // 相手のインパクトが始まってから、当たるまで
const CLASH = 2.9; // 返したインパクトが当たるまで。相手のインパクトを受け止める間、時間が止まるので長い
const BLOW = 0.055; // インパクト1発で減る体力より、少し小さい値。バーンアウト中のガードは 2% ほど
const WALL = 2.1; // ガードして壁に当たったあと、追撃されるまで
const ANSWERED = 2.2; // 自分のインパクトのあと、これより短い間に来た相手のインパクトは、返そうとしたもの

// times: 相手がインパクトを出した時刻。使う人がどう対応したかを、字・体力・自分のインパクトから決める
function foeImpacts(round, times, { changes }, mine, foe) {
  const signs = round.signs || [];
  const sign = (who, kinds, a, b) => signs.find((s) => s.who === who && kinds.includes(s.kind) && s.t >= a && s.t <= b)?.t ?? Infinity;
  const harm = (list, a, b) => list.find((h) => h.before - h.after >= REAL && h.from >= a && h.from <= b)?.from ?? Infinity;
  const COUNTERS = ['counter', 'punish'];
  const replies = presses(changes).filter(isImpact);
  return times.filter((t) => sign('mine', ['punish'], t - 0.5, t + 0.1) === Infinity).map((t) => { // 自分の攻撃が当たっている最中は、出せない
    const struck = Math.min(sign('foe', COUNTERS, t + 0.1, t + 1.5), mine.find((h) => h.before - h.after >= BLOW && h.to >= t + STRIKE_SEC[0] && h.from <= t + STRIKE_SEC[1])?.to ?? Infinity);
    const reply = replies.find((p) => p.t >= t - 0.3 && p.t <= t + 1.6)?.t ?? Infinity;
    const joined = foe.find((h) => h.from < t && h.to >= t + 0.9)?.to ?? Infinity; // 前の攻撃の減りとつながって、1つに見えているもの
    const won = Math.min(sign('mine', COUNTERS, t + 0.1, t + CLASH), harm(foe, t + 0.3, t + 1.6), joined);
    const stunned = sign('mine', ['stun'], t, t + 1.8) < Infinity;
    const over = round.lost && round.to - t < CLASH && won === Infinity; // 受けて、そのまま負けた
    const how = struck < Infinity && struck <= won ? 'hit'
      : reply < Infinity && won < Infinity ? 'back'
        : won < Infinity ? 'beat'
          : over ? 'hit'
            : stunned || harm(mine, t + 1.25, t + WALL) < Infinity ? 'wall' : 'safe';
    return { t, kind: 'foeimpact', cost: 0, ok: how !== 'hit' && how !== 'wall', how };
  });
}

// ---- まとめ ----
// round: 体力の減り { side, mine, foe }。input: { commands, changes, humps }。drive: [{ t, level: [左, 右] か null }]
// impacts: 相手のインパクトの時刻。painted: 自分のインパクトの塗りが見えた時刻(どちらも、読めないキャラなら null)。入力かゲージが読めなければ、投げだけ
export function findActions(round, input, drive, { impacts, painted } = {}) {
  if (!input || !drive) return throwActions(round);
  const me = round.side === 'right' ? 1 : 0;
  const parts = (list) => list.flatMap((a) => a.parts || [a]);
  const [mine, foe] = [parts(round.mine), parts(round.foe)];
  const levels = drive.map(({ t, level }) => ({ t, level: level ? level[me] : null }));
  const reversals = (round.signs || []).filter((s) => s.who === 'mine' && s.kind === 'reversal').map((s) => s.t);
  // 相手のインパクトを受けたり投げられたりして減ったゲージを、押したボタンのせいにしない
  const shown = (a) => a.kind !== 'impact' || !painted || painted.some((t) => t >= a.t + PAINTED[0] && t <= a.t + PAINTED[1]);
  const list = driveActions(input, levels, mine, { facing: me ? 'L' : 'R', reversals, struck: struckAt(round), burnout: round.burnout?.mine || [] }).filter(shown);
  const wins = (round.signs || []).filter((s) => s.who === 'mine' && (s.kind === 'counter' || s.kind === 'punish')).map((s) => s.t);
  // 当たった: 相手の体力が減ったか、自分の COUNTER の字が出たか、そのまま勝った
  const landed = (t) => near(foe, t + HIT[0], t + HIT[1]) || wins.some((s) => s >= t + 0.1 && s <= t + HIT[1]) || (round.lost === false && round.ko !== false && round.to - t <= HIT[1]);
  for (const a of list) if (a.kind === 'impact') a.ok = landed(a.t);
  const answers = foeImpacts(round, impacts || [], input, mine, foe);
  for (const a of list) {
    if (a.kind !== 'impact') continue;
    if (answers.some((x) => x.how === 'back' && Math.abs(x.t - a.t) <= 1.7)) a.ok = true;
    else if (answers.some((x) => x.how === 'hit' && x.t > a.t && x.t - a.t <= ANSWERED)) Object.assign(a, { ok: false, how: 'back' }); // 返された
  }
  const done = [...throwActions(round, { changes: input.changes, levels }), ...list, ...jumpActions(input, mine, foe, struckAt(round))];
  const replies = [...lightActions(round, input, levels, mine, foe, done), ...specialActions(reversals, input.commands, mine, foe, done, { hits: struckAt(round), wins }, round.burnout?.foe || [])];
  return [...done, ...replies, ...answers].sort((a, b) => a.t - b.t).map((a) => ({ ...a, t: Math.round(a.t * 100) / 100 }));
}
