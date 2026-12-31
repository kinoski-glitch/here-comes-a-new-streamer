// ランクマッチ以外の、人との対戦を、試合中の画面から数える。
// 文字は読まず、体力の棒・回線の印・取ったラウンドの印の、色と形だけを見る。時刻(ミリ秒)は呼ぶ側が渡す。
import { offset } from './image.js';
import { isMark, markLook } from './hud.js';
import { KindMemory } from './title.js';
import { BARS, readBars } from '../scenes/health.js';

const RULES = {
  endMs: 20000, // 決着のあと、これだけ次のラウンドが始まらなければ、試合の終わり
  longGapMs: 120000, // これだけ間があけば、印が残って見えても、別の試合
  minRows: 12, // ラウンドとみなす、いちばん少ない枚数(3秒)
  blankRows: 3, // 試合の画面が、続けてこれだけ消えたら、ラウンドの切れ目かもしれない
  nextRows: 6, // 画面が消えたあと、これだけ見ても両方の体力が多くなければ、次のラウンドではない
  timeUpMs: 80000, // 体力が残って終わったとき、これより短ければ、途中で切れた試合とみなす
  sameMr: 3, // MR の値を信じるのに要る回数
  sameScore: 3, // リザルト画面の答えを信じるのに要る、続けて同じだった枚数
  scoreMs: 40000, // 最後に試合の画面を見てから、これより後のリザルト画面は、その試合のものとみなさない
};
const WINS = 2;
const ONLINE = 0.4; // 回線の印が見えていたコマの割合が、これより多ければ、人との対戦

// ---- 1枚の画面から読む ----

// 時計の下の、回線の印。黒い四角の中に、緑のアンテナか扇の形
const ICON = { x: 946, y: 133, size: 28 };
export function hasLine(frame) {
  let dark = 0;
  let green = 0;
  for (let y = 0; y < ICON.size; y++) {
    let p = offset(ICON.x, ICON.y + y);
    for (let x = 0; x < ICON.size; x++, p += 3) {
      const [b, g, r] = [frame[p], frame[p + 1], frame[p + 2]];
      if (Math.max(b, g, r) < 70) dark++;
      else if (g > 90 && g - r > 35 && g - b > 35) green++;
    }
  }
  const all = ICON.size ** 2;
  return dark / all > 0.4 && green / all > 0.025;
}

// 体力の棒の所を、録画の読み取り(scenes/health.js)と同じ大きさにそろえる
const SCALE = 1920 / 1440;
const AT = Array.from({ length: BARS.h }, (_, y) => Array.from({ length: BARS.w }, (_, x) => offset(Math.round((BARS.x + x) * SCALE), Math.round((BARS.y + y) * SCALE)))).flat();
const strip = Buffer.alloc(AT.length * 3);
function barsOf(frame) {
  for (let i = 0; i < AT.length; i++) {
    const p = AT[i];
    strip[i * 3] = frame[p + 2];
    strip[i * 3 + 1] = frame[p + 1];
    strip[i * 3 + 2] = frame[p];
  }
  return readBars(strip);
}

const written = (v) => v > 0.05 && v < 0.4;
// 試合の画面なら { side, hp: [左, 右], line, marks }。体力の棒の中の字が、片方だけに出ているとき
export function readFight(frame) {
  const { hp, you } = barsOf(frame);
  const side = [0, 1].filter((s) => written(you[s]));
  if (side.length !== 1) return null;
  return { side: side[0], hp, line: hasLine(frame), marks: [markLook(frame, 'left'), markLook(frame, 'right')] };
}

// ---- ラウンドと試合にまとめる ----

const middle = (list) => list.toSorted((a, b) => a - b)[list.length >> 1];
const share = (list, test) => list.filter(test).length / list.length;
const NONE = 0.03; // 体力がない
const CLOSE = 0.1; // 両方ともこれより少なければ、どちらが先に空になったか、体力の棒からは決めきれない

// ラウンドの終わりの、両方の体力。1コマだけの欠けにだまされないよう、最後の何枚かの真ん中の値
const lastHp = (rows) => [0, 1].map((s) => middle(rows.slice(-4).map((r) => r.hp[s])));

// 終わったラウンドを取った側(0 左、1 右)。わからなければ null
function winnerOf(rows, rules) {
  const last = lastHp(rows);
  const low = last[0] <= last[1] ? 0 : 1;
  const timeUp = rows.at(-1).t - rows[0].t >= rules.timeUpMs && last[1 - low] - last[low] > 0.05;
  return (last[low] <= NONE && last[1 - low] > NONE) || timeUp ? 1 - low : null;
}

// 決着がついていて、画面が消えたあと両方の体力が多ければ、次のラウンド
const HIGH = 0.7;
const isHigh = (r) => Math.min(...r.hp) > HIGH;

export class RoundCounter {
  constructor({ onMatch, rules = {} }) {
    this.onMatch = onMatch;
    this.rules = { ...RULES, ...rules };
    this.reset();
  }

  reset() {
    this.rows = []; // 今のラウンド
    this.next = null; // 画面が消えたあとのコマ。次のラウンドか、演出のあとの続きか、まだわからない
    this.blank = 0; // 試合の画面が消えている、続いたコマの数
    this.match = null; // 今の試合
    this.readings = []; // 読めた MR と、その時刻
    this.isRanked = false; // 今の試合を、MR の動きでランクマッチと数えた
    this.held = null; // MR が出ていて、次の試合の MR を待っている試合
    this.score = null; // リザルト画面で読めた { winner, count, points }
    this.kinds = new KindMemory();
  }

  // 試合の前の「○○ MATCH」の画面。title は readTitle の答え
  seeTitle(title, t) {
    return this.kinds.see(title, t / 1000);
  }

  // 1枚ごとに呼ぶ。row は readFight の答え(試合の画面でなければ null)
  see(row, t) {
    // 演出や切りかわりで棒が隠れているあいだは、両方とも空に見える
    if (!row || Math.max(...row.hp) <= NONE) {
      this.blank++;
      if (this.rows.length && t - this.rows.at(-1).t > this.rules.endMs) this.flush();
      return;
    }
    if (this.blank >= this.rules.blankRows && this.rows.length) this.next = [];
    this.blank = 0;
    this.score = null;
    const x = { ...row, t };
    if (!this.next) this.rows.push(x);
    else this.decide([...this.next, x]);
  }

  // 画面が消えたあとのコマが、次のラウンドか、今のラウンドの続きか
  decide(next) {
    this.next = next;
    const over = winnerOf(this.rows, this.rules) !== null;
    const isNew = next.filter(isHigh).length >= 2 && (over || Math.min(...lastHp(this.rows)) < HIGH - 0.1);
    if (!isNew && next.length < this.rules.nextRows) return;
    this.next = null;
    if (isNew) {
      this.endRound(this.rows);
      this.rows = next;
    } else if (!over || share(next, (r) => r.line) > ONLINE) this.rows.push(...next);
    // 決着のあとの、別の画面(リザルトなど)の見まちがいは捨てる
  }

  // リザルト画面の1枚。winner は勝った側(0 左、1 右)、points は LP・MR が横に出ているか(ランクマッチ)
  seeScore({ winner, points }, t) {
    const was = this.score?.winner === winner ? this.score : { winner, count: 0, points: false };
    this.score = { winner, count: was.count + 1, points: was.points || points };
    if (this.score.count !== this.rules.sameScore || this.score.points) return;
    if (this.rows.length) this.endRound(this.rows);
    this.rows = [];
    this.next = null;
    const m = this.match;
    if (!m || t - m.to > this.rules.scoreMs) return;
    this.match = null;
    const ranked = this.isRanked;
    this.isRanked = false;
    if (!ranked) this.onMatch({ outcome: m.side === winner ? 'win' : 'lose', kind: m.kind });
  }

  // 試合中の、自分の側の MR
  seeMr(mr, t) {
    this.readings.push({ mr, t });
  }

  // MR の動きで、ランクマッチを1つ数えた。result は終わったばかりの試合、hud はその前の試合
  ranked(from) {
    if (from === 'result' && (this.rows.length || this.match)) this.isRanked = true;
    else this.held = null;
  }

  // 試合が終わったとき・見るのをやめるとき
  flush() {
    this.endRound(this.rows);
    this.closeMatch();
    this.rows = [];
    this.next = null;
  }

  endRound(rows) {
    const until = rows.at(-1)?.t ?? 0;
    const readings = this.readings.filter((r) => r.t <= until);
    this.readings = this.readings.filter((r) => r.t > until);
    if (rows.length < this.rules.minRows || share(rows, (r) => r.line) < ONLINE) return;
    const marks = [0, 1].map((s) => isMark(rows.map((r) => r.marks[s])));
    const first = !marks[0] && !marks[1];
    if (this.match && (first || rows[0].t - this.match.to > this.rules.longGapMs)) this.closeMatch();
    this.match ??= { won: [0, 0], mr: {}, kind: this.kinds.of(rows[0].t / 1000) };
    this.kinds.ended(until / 1000);
    const m = this.match;
    // 印のほうが確か。見始めたのが途中なら、印の分だけ取ったことにする
    m.won = m.won.map((n, s) => (marks[s] ? Math.max(1, n) : 0));
    const winner = winnerOf(rows, this.rules);
    // 両方ともわずかで終わったとき、ここで試合が終わったのなら、先に1本取っていた側の勝ち
    m.ahead = Math.max(...lastHp(rows)) < CLOSE && Math.max(...m.won) === 1 && Math.min(...m.won) === 0 ? m.won.indexOf(1) : null;
    m.unsure = winner === null;
    if (winner !== null) m.won[winner]++;
    m.side = share(rows, (r) => r.side === 1) > 0.5 ? 1 : 0;
    m.to = until;
    for (const { mr } of readings) m.mr[mr] = (m.mr[mr] || 0) + 1;
    this.release(m);
  }

  // いちばん多く読めた MR。seen は、1回でも読めたか
  mrOf(m) {
    const [mr, count] = Object.entries(m.mr).sort((a, b) => b[1] - a[1])[0] || [null, 0];
    return { seen: mr !== null, value: count >= this.rules.sameMr ? mr : null };
  }

  // 待っていた試合: 次の試合でも MR が同じなら、ランクマッチではない
  release(m) {
    const { value } = this.mrOf(m);
    if (!this.held || value === null) return;
    const { mr, outcome, kind } = this.held;
    this.held = null;
    if (mr === value) this.onMatch({ outcome, kind });
  }

  closeMatch() {
    const m = this.match;
    this.match = null;
    const ranked = this.isRanked;
    this.isRanked = false;
    if (!m) return;
    const { seen, value } = this.mrOf(m);
    const [mine, foe] = [m.won[m.side], m.won[1 - m.side]];
    if (ranked || (m.ahead === null && (m.unsure || Math.max(mine, foe) < WINS || mine === foe))) return;
    const outcome = (m.ahead === null ? mine > foe : m.ahead === m.side) ? 'win' : 'lose';
    if (!seen || m.kind === 'casual' || m.kind === 'battlehub') this.onMatch({ outcome, kind: m.kind });
    else if (value !== null) this.held = { mr: value, outcome, kind: m.kind };
  }
}
