// AI への聞き方。数・キャラ・時刻はこちらから渡し、AI には「何が起きていたか」だけを書かせる。
import { DETAILS, planClip } from './clip.js';
import { commandsBetween } from '../game/scenes/inputs.js';

export const PROMPT_VERSION = 6; // 聞き方を変えたら増やす(前の答えと混ぜないため)
const PER_ROUND = 4; // 1ラウンド・片側につき、体力が大きく減った所をいくつ渡すか
const SMALL = 0.05; // これより小さい減りは、読みのぶれのこともあるので渡さない

export const clock = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
const percent = (v) => Math.round(v * 100);

// キャラごとの、見まちがえやすい動き(試した録画で確かめたものだけ。自分の言葉で書く)
const MOVES = {
  リリー: '相手の方向への「↓・斜め下・前」+K は、頭から水平に飛んでいく突進技(少し跳ねるが、ジャンプ攻撃ではない)。「↓・斜め下・後ろ」+P は、その場で風をまとう動きで、攻撃ではない。レバー1回転+P は、つかむコマンド投げ。空中で P を2つ以上押すと、急降下する攻撃。',
};
// 入力だけで、どの技か決まるもの。どちら向きでも、もう片方の向きのコマンドの K の技はない
const KNOWN = {
  リリー: [{ re: /^(↓↘→|↓↙←)\+.*K$/, name: '突進技' }],
};
const KNOWN_SEC = 0.6; // 押してから当たるまでが、これより長ければ決めつけない
const KO_LATE = 1.3; // 体力がなくなってから K.O. の文字まで、これより長ければ、倒れた時刻も渡す

// 相手に当たる直前の、最後に押した技の名前。決められなければ null
function moveOf(me, inputs) {
  const last = inputs?.findLast((c) => !c.jump);
  return (last && last.ago <= KNOWN_SEC && KNOWN[me]?.find((k) => k.re.test(last.text))?.name) || null;
}

const BEFORE = { mine: 2.6, foe: 1.6 }; // 体力が減る何秒前からの入力を渡すか(投げや超必殺技は、当たってから減るまでが長い)
// 切り返しの技は、演出やガードのあとに反撃されて減るので、もっと前から渡す(ドライブリバーサルと超必殺技)
const REVERSAL_SEC = 5;
const REVERSAL = /^[→←]\+ドライブ|^↓[^+]*[→←][^+]*↓[^+]*[→←]\+/;

// 画面の端の文字。COUNTER は、当てた側に当たったその時に出たものだけ、ほかは少し前のものも渡す(起き上がりかどうかの手がかり)
const SIGN = { reversal: 'REVERSAL', counter: 'COUNTER', punish: 'PUNISH COUNTER', stun: 'STUN', down: 'HARD KNOCKDOWN', escape: 'THROW ESCAPE' };
const SIGN_SEC = { reversal: 4, counter: 1.5, punish: 1.5, stun: 5, down: 4, escape: 2 };
const SIGN_LATE = 0.6; // 文字は、体力が減り始めるより少し遅れて出ることがある

const signsOf = (signs, side, at) => signs?.filter((s) => !(s.who === side && (s.kind === 'counter' || s.kind === 'punish')) && s.t <= at + SIGN_LATE && at - s.t <= SIGN_SEC[s.kind]).map((s) => ({ who: s.who, kind: s.kind, ago: Math.max(0, at - s.t) })) ?? null;
const burning = (list, at) => Boolean(list?.some(([from, to]) => from <= at && at <= to));

function inputsOf(commands, side, at) {
  if (!commands) return null;
  return commandsBetween(commands.filter((c) => at - c.t <= BEFORE[side] || (side === 'mine' && REVERSAL.test(c.text))), at - Math.max(BEFORE[side], REVERSAL_SEC), at).map((c) => ({ ago: Math.max(0, at - c.t), text: c.count > 1 ? `${c.text}を${c.count}回` : c.text, keys: c.keys, jump: c.jump }));
}

// 1試合の事実。events の video は動画の中の秒、at は録画の中の秒。ラウンドの inputs(使う人の入力)と signs(画面の文字)は、読めなければ null
export function matchFacts(match, detail) {
  const parts = planClip(match.rounds, DETAILS[detail].fps);
  const events = [];
  const rounds = match.rounds.map((r, i) => {
    const big = (attacks) => {
      const list = attacks.flatMap((a) => a.parts || [a]);
      const lost = (h) => h.before - h.after;
      const top = list.filter((h) => lost(h) >= SMALL).sort((a, b) => lost(b) - lost(a)).slice(0, PER_ROUND);
      return list.filter((h) => top.includes(h) || (h === list.at(-1) && h.after === 0));
    };
    for (const [side, list] of [['mine', big(r.mine)], ['foe', big(r.foe)]]) {
      for (const h of list) {
        const pressed = inputsOf(r.inputs, side, h.from);
        const ko = r.ko && h === list.at(-1) && h.after === 0 && r.to - h.to > KO_LATE ? parts[i].at + r.to - r.from : null;
        events.push({ side, round: i + 1, at: h.from, video: parts[i].at + h.from - r.from, end: parts[i].at + h.to - r.from, before: percent(h.before), after: percent(h.after), inputs: pressed, move: side === 'foe' ? moveOf(match.me, pressed) : null, ko, signs: signsOf(r.signs, side, h.from), burnout: { mine: burning(r.burnout?.mine, h.from), foe: burning(r.burnout?.foe, h.from) } });
      }
    }
    return { from: parts[i].at, to: parts[i].at + parts[i].length, lost: r.lost };
  });
  events.sort((a, b) => a.at - b.at);
  events.forEach((e, i) => (e.no = i + 1));
  return { me: match.me, opp: match.opp, outcome: match.outcome, side: match.rounds[0].side, sides: match.rounds.map((r) => r.side), rounds, events, seconds: parts.reduce((s, p) => s + p.length, 0) };
}

const SIDE = { left: '左側', right: '右側' };

// sheets: 動画でなく、番号ごとに並べた写真(sheets.js)を渡すとき、その形
export function buildMatchQuestion(facts, { place, detail, sheets = null }) {
  const me = facts.me || '教える人';
  const opp = facts.opp || '相手';
  const known = facts.events.some((e) => e.inputs);
  const pressed = (e) => (!e.inputs ? '' : `。${me}の直前の入力: ${e.inputs.map((c) => `${c.ago.toFixed(1)}秒前 ${c.text}`).join('、') || 'なし'}`);
  const late = (e) => (e.ko ? `(倒れて「K.O.」が出たのは ${clock(e.ko)}。演出で体力の棒が隠れていたので、とどめの攻撃はそこまでの映像で確かめる)` : '');
  const move = (e) => (e.move ? `(当たったのは${me}の${e.move})` : '');
  const who = { mine: me, foe: opp };
  const signs = (e) => (e.signs?.length ? `。画面の文字: ${e.signs.map((s) => `${s.ago < 0.3 ? '当たった時' : `${s.ago.toFixed(1)}秒前`} ${who[s.who]}に ${SIGN[s.kind]}`).join('、')}` : '');
  const burnout = (e) => ['mine', 'foe'].filter((w) => e.burnout[w]).map((w) => `。${who[w]}はバーンアウト中`).join('');
  const readable = facts.events.some((e) => e.signs);
  const lines = facts.rounds.map((r, i) => {
    const list = facts.events.filter((e) => e.round === i + 1).map((e) => `  ${e.no}番 ${clock(e.video)}〜${clock(e.end)} ${e.side === 'mine' ? `${me}(教える人)` : `${opp}(相手)`}の体力が ${e.before}%→${e.after}%${late(e)}${signs(e)}${burnout(e)}${pressed(e)}${move(e)}`);
    return [`- ラウンド${i + 1}(動画の ${clock(r.from)}〜${clock(r.to)}): ${r.lost ? '落とした' : '取った'}`, ...list].join('\n');
  });
  return `あなたはストリートファイター6のコーチです。${sheets ? `渡した画像は、対戦の1試合で体力が大きく減った所の、続けて撮った写真です。「1番」の画像は下の1番のもので、左上から右へ、上の段から下の段へ進みます(${sheets.cols * sheets.rows}枚、${(1 / sheets.fps).toFixed(1)}秒おき)。体力が減り始めるのは、始めから${sheets.lead}秒のころです。写真のない時間のことは、わかっていることだけから書き、想像で足さないでください。下の「映像」は、この写真のことです。` : `映像は、対戦の1試合から、対戦しているところだけをつないだものです(1秒に${DETAILS[detail].fps}枚、音なし)。`}

わかっていること(録画から機械で読んだ、正しい事実です。映像と合わないと感じても、こちらを信じてください):
- 教える人は${me}で、画面の${SIDE[facts.side]}(体力の棒に「YOU」と出ている側)。相手は${facts.opp || '名前を読めなかったキャラ'}。
- 試合の結果: ${facts.outcome === 'win' ? '勝ち' : facts.outcome === 'lose' ? '負け' : '不明'}
- 体力が大きく減った所に、番号をつけてあります。
${lines.join('\n')}
${known ? `- 「直前の入力」は、${me}が実際に押したボタンです(「押した」だけで、技が出なかったこともあります)。矢印は画面の向きのままです(→ は画面の右)。↗ と ↖ のジャンプは、相手がいる側へなら前ジャンプ、反対なら後ろジャンプです。${me}が何をしようとしていたかは、見た目よりこれを信じてください。画面の下にも出ていますが、そちらの DI と DP の印は逆のことがあるので読まないでください。\n` : ''}${MOVES[facts.me] ? `- ${me}の動き: ${MOVES[facts.me]}\n` : ''}- 画面の中ほどより下に出る青や赤の文は、ゲームの自動の実況です。技の名前の手がかりになります。
- ${readable ? '「画面の文字」は、画面の端に出た英語の文字を機械で読んだものです(書いていなければ、出ていません)。' : '画面の左の端に出る英語の文字は左側の、右の端に出る文字は右側のキャラのことです。'}REVERSAL=起き上がりやガードの直後に、すぐ技を出した。COUNTER=相手が技を出しかけた所に当てた。PUNISH COUNTER=相手の技のすきに当てた。STUN と HARD KNOCKDOWN は、出た側がスタンした・大きくダウンした。THROW ESCAPE=投げ抜けした。
- ドライブインパクトは、絵の具のような色のしぶきが広がる技です。体が金色に光るだけの技は、強化した必殺技で、ドライブインパクトではありません。
- 黒い四角は、名前を隠したものです。無視してください。

ゲームの決まり:
- 投げ、コマンド投げ、投げの超必殺技は、ガードでは防げない。通常の投げは投げ抜けできるが、コマンド投げは投げ抜けもできない。
- 下段は立ちガードでは防げない。中段とジャンプ攻撃はしゃがみガードでは防げない。

書いてほしいこと(日本語で。専門用語は短く説明を添える):
- events: 番号ごとに、体力が**減り始めた瞬間**に当たった攻撃を30字以内で(そのあとの連続技は書かない)。前の番号の連続技や超必殺技の続きなら「続き」とだけ書く。誰の、どんな攻撃か(地上の打撃、ジャンプ攻撃、投げ、飛び道具、ドライブインパクト、超必殺技など)。映像で見分けられなければ「わからない」。
- flow: 試合の流れを100字以内で。
- good: 良かった点を2つまで。相手の体力が減った番号を1つ選び、何がうまくいったかを書く。
- issues: 課題を${facts.outcome === 'win' ? '2' : '3'}つまで。${me}の体力が減った番号を1つ選ぶ。title は15字以内の見出し、text は当たる直前に${me}が何をしていて、何が当たったか、option はその場面で選べた別の行動と、それが負ける相手の行動(「○○。ただし××には負ける」の形)。

守ること:
- 映像と入力で確かめられたことだけを書く。無敵・有利不利・技の速さは、映像ではわからないので書かない。技の名前に自信がなければ、名前を書かずに見た目で書く。
- 数・時刻・MR・勝敗は書かない(番号で伝わる)。ほかのキャラの名前を出さない。
- 読み合いに絶対の正解はない。「こうすべきだった」「正解」とは書かない。選んだ行動が悪くなく、読み負けただけなら、そう書く。
- 「起き上がり」「空振り」「バーンアウト」「スタン」「カウンター」は、確かなときだけ書く。スタンは STUN、カウンターは COUNTER の文字が出たときだけ。バーンアウトは上に書いてある所だけ。「起き上がり」は、直前に倒れていたのが見えたときだけ(ガードを固めていた、歩いていた、などと区別する)。
- 「対空」は、当てた瞬間に相手が空中にいたときだけ書く。着地したあとや、地上の技のすきに当てたのなら、そう書く。
- 似た内容をくり返さない。`;
}

const text = (description) => ({ type: 'string', description });
const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
const array = (items, maxItems) => ({ type: 'array', items, maxItems });

export function matchSchema(facts) {
  const no = (side) => ({ type: 'integer', enum: facts.events.filter((e) => !side || e.side === side).map((e) => e.no) });
  const has = (side) => facts.events.some((e) => e.side === side);
  return object({
    ...(facts.events.length ? { events: array(object({ no: no(), how: text('体力が減ったきっかけの攻撃') }), facts.events.length) } : {}),
    flow: text('試合の流れ'),
    ...(has('foe') ? { good: array(object({ no: no('foe'), text: text('うまくいったこと') }), 2) } : {}),
    ...(has('mine') ? { issues: array(object({ no: no('mine'), title: text('見出し'), text: text('何が起きたか'), option: text('別の選び方と、それが負ける相手の行動') }), 3) } : {}),
  });
}

const RESULT = { win: '勝ち', lose: '負け' };

const COUNTED = {
  burnout: 'バーンアウトした回数', rush: '生ラッシュ', cancel: 'キャンセルラッシュ', impact: 'ドライブインパクト', dreversal: 'ドライブリバーサル', jump: '自分のジャンプ',
  antiair: '対空(先に当てた/当たったジャンプ全部)', escape: '投げ抜け(抜けた/来られた)', special: '無敵技の暴れ(先に相手の体力が減った/全部)', abare: '小技の暴れ(当たった/全部)', punish: 'パニッシュカウンター(自分/両方)',
};
const countedOf = (counts) => (counts ? Object.fromEntries(Object.entries(COUNTED).filter(([k]) => counts[k] !== null && counts[k] !== undefined).map(([k, name]) => [name, Array.isArray(counts[k]) ? counts[k].join('/') : counts[k]])) : undefined);

export function buildSummaryQuestion(matches) {
  const list = matches.map((m) => ({
    番号: m.no, 自分: m.myCharacter, 相手: m.opponentCharacter, 結果: RESULT[m.result] || '不明', 流れ: m.notes || undefined, 録画から数えた回数: countedOf(m.counts),
    良かった点: m.good?.map((g) => g.text), 課題: m.issues?.map((g) => `${g.title}: ${g.text}`),
  }));
  return `あなたはストリートファイター6のコーチです。次は、教える人の対戦を1試合ずつ見たメモです。何試合もに共通することをまとめてください。

${JSON.stringify(list)}

書いてほしいこと(日本語で。専門用語は短く説明を添える):
- headline: 全体を一言で(20字以内)
- summary: 全体のまとめ(150字以内)
- topIssues: 次に練習するとよいことを3つまで。多くの試合に出てきた順。title は15字以内、why はどんな場面で困っていたか、practice はトレーニングモードなどでできる練習、matches はそれが出てきた試合の番号
- goodPoints: 良かった点を3つまで。text は30字以内、matches は試合の番号
- comment: 投稿に添える、本人の言葉のような前向きなひとこと(30字以内)

守ること:
- メモに書いてあることだけを使う。メモにない技や場面を足さない。「録画から数えた回数」は機械で数えた正しい数なので、くり返し起きていることを見つける手がかりにする(数そのものは書かない)。
- 勝敗や試合の数、MR などの数字は書かない(別に正しい数字を出す)。URL も書かない。
- 読み合いに絶対の正解はない。「こうすべきだった」「正解」とは書かない。`;
}

export function summarySchema(numbers) {
  const matches = array({ type: 'integer', enum: numbers }, numbers.length);
  return object({
    headline: text('一言'), summary: text('まとめ'), comment: text('ひとこと'),
    topIssues: array(object({ title: text('見出し'), why: text('どんな場面か'), practice: text('練習'), matches }), 3),
    goodPoints: array(object({ text: text('良かった点'), matches }), 3),
  });
}
