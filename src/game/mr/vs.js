// 試合の前の「VS」の画面から、両方のキャラの名前を読む。
import { BOX, darkest, enlarge, hasText, whiteness } from './image.js';

// 画面に出る名前(英語)と、記録に使う名前。日本語版と英語版で呼び名がちがうキャラは、両方を入れる。
// 新しいキャラが出たら、ここに足す(ないキャラは「不明」になる)
const ROSTER = [
  ['リュウ', 'RYU'], ['ルーク', 'LUKE'], ['ジェイミー', 'JAMIE'], ['春麗', 'CHUN-LI'], ['ガイル', 'GUILE'], ['キンバリー', 'KIMBERLY'],
  ['ジュリ', 'JURI'], ['ケン', 'KEN'], ['ブランカ', 'BLANKA'], ['ダルシム', 'DHALSIM'], ['E.本田', 'E.HONDA'], ['ディージェイ', 'DEE JAY'],
  ['マノン', 'MANON'], ['マリーザ', 'MARISA'], ['JP', 'JP'], ['ザンギエフ', 'ZANGIEF'], ['リリー', 'LILY'], ['キャミィ', 'CAMMY'],
  ['ラシード', 'RASHID'], ['A.K.I.', 'A.K.I.'], ['エド', 'ED'], ['豪鬼', 'GOUKI', 'AKUMA'], ['ベガ', 'VEGA', 'M.BISON'], ['テリー', 'TERRY'],
  ['舞', 'MAI'], ['エレナ', 'ELENA'], ['サガット', 'SAGAT'], ['C.ヴァイパー', 'C.VIPER'], ['アレックス', 'ALEX'], ['イングリッド', 'INGRID'],
  ['ヤスミン', 'YASMINE'], ['アルジュン', 'ARJUN'], ['ティファ', 'TIFA'], ['ボシュ', 'BOSCH'],
];
export const CHARACTERS = ROSTER.map(([name]) => name);

// 見た目が似ていて読みまちがえやすい字を、同じ字にそろえる(この字の形では、A が R や fl や 日 に、Y が V に、G が 6 に、I が ー に見える)
function fold(text) {
  return String(text || '').normalize('NFKC').replace(/fl/g, 'A').replace(/[lー]/g, 'I').replace(/日/g, 'A').replace(/6/g, 'G').toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .replace(/A/g, 'R').replace(/V/g, 'Y').replace(/0/g, 'O').replace(/1/g, 'I').replace(/5/g, 'S').replace(/8/g, 'B');
}
const SPELLINGS = ROSTER.flatMap(([name, ...en]) => en.map((e) => ({ name, key: fold(e) })));

function distance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const keep = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = keep;
    }
  }
  return row[b.length];
}

// 読んだ文字から、キャラを1人に決める。短い名前ほど、ぴったり合わないと認めない
export function matchCharacter(text) {
  const t = fold(text);
  if (t.length < 2) return null;
  const near = SPELLINGS.map((s) => ({ ...s, d: distance(t, s.key) })).sort((a, b) => a.d - b.d);
  const [best] = near;
  const second = near.find((s) => s.name !== best.name);
  const allow = best.key.length >= 6 ? 2 : best.key.length >= 4 ? 1 : 0;
  return best.d <= allow && second.d > best.d ? best.name : null;
}

// 最後の1つは、くっついて見える字(ALEX の AL など)を離すため
const LOOKS = [{ scale: 2, cut: 170, gain: 4 }, { scale: 2, cut: 140, gain: 3 }, { scale: 2, cut: 195, gain: 5 }, { scale: 2, cut: 210, gain: 6 }];
const SIDES = ['left', 'right'];
const RULES = {
  depth: 4, // 重ねる枚数(1秒に4枚なので、約1秒ぶん)
  quietMs: 2500, // これだけ名前が見えなければ、VS の画面が終わったとみなす
  alone: 3, // 片方しか読めないとき、信じるのに要る回数(もう片方は一覧にないキャラかもしれない)
};

export class VsReader {
  constructor(rules = {}) {
    this.rules = { ...RULES, ...rules };
    this.reset();
  }

  reset() {
    this.past = { left: [], right: [] };
    this.votes = null;
    this.seenAt = -Infinity;
  }

  // 1枚見る。VS の画面が終わったところで { left, right } を1回だけ返す(読めなかった側は null)
  async look(frame, ocr, t) {
    const now = {};
    const seen = {};
    for (const side of SIDES) {
      now[side] = whiteness(frame, BOX.name[side]);
      this.past[side].push(now[side]);
      if (this.past[side].length > this.rules.depth) this.past[side].shift();
      seen[side] = await this.read(side, darkest(this.past[side]), ocr, LOOKS.slice(0, 1));
    }
    // どちらかが名前に見えたときと、少し前に見えていたあいだだけ、念入りに読む
    const active = seen.left || seen.right || t - this.seenAt < this.rules.quietMs;
    if (active) {
      for (const side of SIDES) {
        seen[side] ||= (await this.read(side, darkest(this.past[side]), ocr, LOOKS.slice(1))) || (await this.read(side, now[side], ocr, LOOKS));
      }
    }
    if (seen.left || seen.right) {
      this.seenAt = t;
      this.votes ||= { left: new Map(), right: new Map() };
      for (const side of SIDES) if (seen[side]) this.votes[side].set(seen[side], (this.votes[side].get(seen[side]) || 0) + 1);
      return null;
    }
    return this.votes && !active ? this.finish() : null;
  }

  async read(side, img, ocr, looks) {
    if (!hasText(img, 170)) return null;
    for (const look of looks) {
      const name = matchCharacter(await ocr.read(enlarge(img, BOX.name[side], look)));
      if (name) return name;
    }
    return null;
  }

  // 読めた回数のいちばん多い名前に決める。試合が始まったときにも、ここを呼ぶ
  finish() {
    const votes = this.votes;
    this.reset();
    if (!votes) return null;
    const [left, right] = SIDES.map((s) => [...votes[s]].sort((a, b) => b[1] - a[1])[0] || [null, 0]);
    if ((!left[0] || !right[0]) && Math.max(left[1], right[1]) < this.rules.alone) return null;
    return { left: left[0], right: right[0] };
  }
}
