// 圧縮のしかたの選び直しと、時刻の合わせ方。画面の部品は使わない(テストからも読む)

const SOON_MS = 10000; // これより早く止まったら、そのやり方はこの PC では動かないとみる
const REST_MS = 5000; // 全部だめだったとき、はじめから試し直すまで

// グラフィックボード → ブラウザに任せる → CPU の順に試す。「使える」と答えても、動かすと失敗する PC がある
export class Ways {
  constructor() {
    this.all = ['prefer-hardware', 'no-preference', 'prefer-software'];
    this.bad = new Set();
  }

  get left() {
    return this.all.filter((w) => !this.bad.has(w));
  }

  // やり方が原因で止まった。次に試すまでのミリ秒を返す。長く動いていたなら、同じやり方でやり直す
  fail(way, aliveMs) {
    if (aliveMs >= SOON_MS) return 1000;
    this.bad.add(way);
    return this.left.length ? 100 : this.none();
  }

  // どれも使えなかった
  none() {
    this.bad.clear();
    return REST_MS;
  }
}

// 音の圧縮(AudioEncoder)は、入れた音の時刻に間があいても、すき間をつめて出す。PC が重くて音が抜けると、そのあとの音が先に進んだままになる。
// だから、入れた音の長さと時刻をくらべて、抜けた分は無音を入れる。届く時刻は 20 ミリ秒ほどぶれるので、ずれが続いたときだけ直す。時刻はマイクロ秒
export class SoundPace {
  constructor({ rate = 48000, allowUs = 60000, look = 30 } = {}) {
    Object.assign(this, { rate, allowUs, look, next: null, leads: [] });
  }

  // 次に入れる音の時刻と長さ(サンプルの数)。返すのは、先に入れる無音の長さ。-1 なら、音が余っているので、これは入れない
  step(ts, frames) {
    this.next ??= ts;
    const lead = ts - this.next;
    this.leads = [...this.leads, lead].slice(-this.look);
    let silence = 0;
    if (this.leads.length === this.look) {
      if (Math.max(...this.leads) < -this.allowUs) return -1;
      const least = Math.min(...this.leads);
      if (least > this.allowUs) {
        silence = Math.round((least * this.rate) / 1e6);
        this.leads = [];
      }
    }
    this.next += ((silence + frames) * 1e6) / this.rate;
    return silence;
  }
}

// 届いた映像・音の時刻を、手もとの時計に合わせる。
// 止まった画面では、はじめの1枚に、少し前(0.25 秒ほど)の絵が届く。それを基準にすると、映像だけがずっと先の時刻になり、音とずれる。
// だから、はじめの少しのあいだは null を返し(送らない)、いちばん遅れずに届いたものを基準にする。時刻はマイクロ秒
export function learnBase(clock, learnUs = 600000) {
  const from = clock();
  let base = Infinity;
  return (timestamp) => {
    const learning = clock() - from < learnUs;
    if (learning || base === Infinity) base = Math.min(base, clock() - timestamp);
    return learning ? null : base;
  };
}
