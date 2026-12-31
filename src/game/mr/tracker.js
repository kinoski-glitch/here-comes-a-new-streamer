// 読んだ MR から、まちがいを除いて、試合の勝ち負けを決める。
// 画面にも時計にも触らない。時刻(ミリ秒)は呼ぶ側が渡す。
const RULES = {
  resultRepeat: 2, // リザルトの数字と増減の色が、続けて同じに読めた回数
  oddRepeat: 6, // MR の動きと色が合わないとき(数字が動いている途中か、前の試合を数えそこねた)に、信じるのに要る回数
  resultGapMs: 8000, // これだけリザルトが見えなければ、次は別の試合
  hudRepeat: 3, // 試合中の MR が、続けて同じに読めた回数
  maxChange: 40, // 1試合でこれより大きくは動かない(動いたらキャラを替えた)
};

export class MrTracker {
  // current: 今わかっている MR を返す関数(パネルで手で直した値も、ここから入る)
  constructor({ current, onChange, rules = {} }) {
    this.current = current;
    this.onChange = onChange;
    this.rules = { ...RULES, ...rules };
    this.reset();
  }

  // 見始めたとき。見ていないあいだの試合を数えないよう、最初の値は基準にするだけにする
  reset() {
    this.synced = false;
    this.swapped = false;
    this.result = { value: null, sign: null, count: 0, seenAt: -Infinity, done: false };
    this.hud = { value: null, count: 0 };
    this.resultSinceHud = false;
    this.lastResult = null; // 最後に数えたリザルトの、前と後の MR
  }

  // 自分のキャラが替わったとき。MR はキャラごとに別なので、次の値は基準にするだけにする
  swap() {
    this.synced = false;
    this.swapped = true;
    this.hud = { value: null, count: 0 };
  }

  // リザルト画面の MR。sign: 増えた 1 / 減った -1 / 増減がまだ出ていない null
  seeResult(mr, sign, t) {
    const r = this.result;
    if (t - r.seenAt > this.rules.resultGapMs) Object.assign(r, { value: null, count: 0, done: false });
    r.seenAt = t;
    if (r.done || mr === null) return;
    r.count = sign === null ? 0 : mr === r.value && sign === r.sign ? r.count + 1 : 1;
    r.value = mr;
    r.sign = sign;
    const last = this.current();
    const jumped = last === null || this.swapped || Math.abs(mr - last) > this.rules.maxChange;
    const odd = this.synced && !jumped && Math.sign(mr - last) !== sign;
    if (r.count < (odd ? this.rules.oddRepeat : this.rules.resultRepeat)) return;
    r.done = true;
    this.resultSinceHud = true;
    this.hud = { value: null, count: 0 };
    this.lastResult = this.synced && !jumped ? { before: last, mr } : null;
    this.emit({ mr, outcome: sign > 0 ? 'win' : 'lose', restart: jumped, from: 'result', t });
  }

  // 試合中の画面の、自分の側の MR。値が決まったら true を返す
  seeHud(mr, t) {
    if (mr === null) return false;
    const h = this.hud;
    h.count = mr === h.value ? h.count + 1 : 1;
    h.value = mr;
    if (h.count !== this.rules.hudRepeat) return h.count > this.rules.hudRepeat;
    const last = this.current();
    const known = last !== null;
    const diff = known ? mr - last : 0;
    const jumped = !known || this.swapped || Math.abs(diff) > this.rules.maxChange;
    // 前の試合のリザルトを飛ばしていて、MR だけが変わっていた
    const missed = this.synced && !this.resultSinceHud && !jumped && diff !== 0;
    // 数字が動ききる前のリザルトを読んでいた: 同じ向きに、もう少し進んだ値だった
    const was = this.resultSinceHud && !jumped ? this.lastResult : null;
    const fix = Boolean(was && was.mr === last && diff !== 0 && Math.sign(diff) === Math.sign(last - was.before));
    this.resultSinceHud = false;
    if (known && diff === 0 && !this.swapped) this.synced = true;
    else this.emit({ mr, outcome: missed ? (diff > 0 ? 'win' : 'lose') : null, restart: jumped, from: 'hud', fix, t });
    return true;
  }

  emit(e) {
    const first = !this.synced;
    this.synced = true;
    this.swapped = false;
    this.onChange({ ...e, first });
  }
}
