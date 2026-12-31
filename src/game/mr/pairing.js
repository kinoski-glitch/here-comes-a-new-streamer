// 読んだ試合が、だれとだれの試合かを決める。
// VS の画面は次の試合の前に出るので、「終わった試合」と「これからの試合」を分けて覚えておく。
const WINS_TO_END = 2; // ランクマッチは2本先取。どちらかが2勝したら、同じ相手との再戦はない

// sure: 今の試合の画面から、両方の名前を読めた
const none = () => ({ left: null, right: null, side: null, win: 0, lose: 0, sure: false });

export class Pairing {
  constructor() {
    this.reset();
  }

  reset() {
    this.next = none(); // いちばん新しい VS の画面の組
    this.playing = this.next; // 今している(または終わったばかりの)試合の組
  }

  // VS の画面を読んだ
  seeVs({ left, right }) {
    this.playing = this.next;
    this.next = { ...none(), left, right };
  }

  // 自分がどちら側かわかった。自分のキャラを返す(わからなければ null)
  seeSide(side) {
    const n = this.next;
    if (n.side && n.side !== side) [n.left, n.right] = [n.right, n.left]; // 再戦で側が入れかわった
    n.side = side;
    return n[side];
  }

  // 試合が始まった(前の試合の結果を数え終えたあとに呼ぶ)
  begin() {
    this.playing = this.next;
  }

  // 試合中の画面から、両方の名前を読んだ。VS の画面を読みそこねていても、ここで正しくなる
  seeNames({ left, right }) {
    const n = this.next;
    if ((n.left && n.left !== left) || (n.right && n.right !== right)) this.next = { ...none(), side: n.side };
    Object.assign(this.next, { left, right, sure: true });
    this.playing = this.next;
  }

  // 試合の結果。from: result(リザルト画面=いちばん新しい試合) / hud(次の試合の MR=その前の試合)
  finish(outcome, from, known = null) {
    const p = from === 'result' ? this.next : this.playing;
    const over = !p.sure && Math.max(p.win, p.lose) >= WINS_TO_END;
    p[outcome]++;
    p.sure = false; // 次の試合では、また読む
    // 側がわからないときは、前に知っていた自分のキャラがいる側とみなす
    const side = p.side || (p.left !== p.right && ['left', 'right'].find((s) => p[s] && p[s] === known)) || null;
    // 記録に残す側は、画面で見えた側だけ(キャラから決めた側は、まちがっているかもしれないので残さない)
    if (!side) return { me: known, opp: null, side: null };
    return { me: p[side] || known, opp: over ? null : p[side === 'left' ? 'right' : 'left'], side: p.side };
  }
}
