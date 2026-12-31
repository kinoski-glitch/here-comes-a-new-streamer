// 負けた場面の動画を AI に見せて、やられた理由を聞く。有料。
import { AIS, aiId, aiOf, modelOf } from '../../analysis/ai.js';
import { SCENE_SHEET, sceneSheets, sheetSize } from '../../analysis/sheets.js';
import { checkedOf, costYen, priceOf } from '../../analysis/price.js';

const MAX_OUTPUT = { gemini: 6000 }; // ほかの会社は ai.js の maxOutput
// Gemini の試し(2026-12-27)で測った量。ほかの会社では、まだ測っていない
const TOKENS_PER_SEC = 2750;
const QUESTION_TOKENS = 700;
const ANSWER_TOKENS = 4400; // 考える分も入る。1場面だけ送っても、3場面まとめたとき(約5,200)とあまり変わらなかった
const MAX_INLINE = 14 * 1024 * 1024; // 文字に直すと 20MB 近くになり、これより大きいと受けつけられない
const VIDEO = { resolution: 'high', fps: 10 };

// 負けた場面を聞く AI。settings は、設定の analysis
export function coachOf(settings = {}) {
  const id = aiId(settings);
  const ai = aiOf(settings);
  const model = ai.sceneModel || modelOf(settings);
  return { id, ai, model, checked: checkedOf(model), maxOutput: MAX_OUTPUT[id] || ai.maxOutput };
}
const DEFAULT = coachOf({ ai: 'gemini' });

const yen = (coach, input, output) => {
  const price = priceOf(coach.model);
  return price && costYen(price, { input, output });
};

// 値段のわからないモデルは、どちらも null
export function estimateYen(seconds, coach = DEFAULT) {
  const seen = coach.ai === AIS.gemini ? seconds * TOKENS_PER_SEC : sceneSheets(seconds) * coach.ai.tokensOf(...sheetSize(SCENE_SHEET));
  const up = (v) => (v === null ? null : Math.ceil(v));
  return { yen: up(yen(coach, seen + QUESTION_TOKENS, ANSWER_TOKENS)), maxYen: up(yen(coach, seen + QUESTION_TOKENS, coach.maxOutput)) };
}

const SIDE = { left: '左側', right: '右側' };

export function buildQuestion(scene, { me, opp, place, images = false }) {
  const mine = me || '教える人';
  const inputs = place === 'hub';
  return `あなたはストリートファイター6のコーチです。${images ? `渡した画像は、対戦から切り出した1つの場面(${Math.round(scene.to - scene.from)}秒)を、続けて撮った写真です。1枚に${SCENE_SHEET.cols * SCENE_SHEET.rows}コマ、左上から右へ、上の段から下の段へ、${1 / SCENE_SHEET.fps}秒おきに並んでいます。` : `映像は、対戦から切り出した1つの場面(${Math.round(scene.to - scene.from)}秒、1秒に10枚)です。`}教える人(体力の棒に「YOU」と出ている側)は、このラウンドを落としました。

わかっていること:
- 教える人が使うのは${me || '画面のキャラ'}で、体力の棒は${SIDE[scene.side]}。${opp ? `相手は${opp}。` : ''}
- ${mine}の体力は、この場面の約${scene.hitAt}秒から減り始め、${scene.before}%から${scene.after}%になった。${scene.cut ? '場面が長いので、終わりは切ってある。' : ''}
${inputs ? '- 画面の下は、教える人の入力の記録です。左がいちばん新しく、数字はその入力が続いたフレーム数(60分の1秒)です。左端の丸いボタンは、その瞬間に押しているものです。' : '- 教える人の入力の記録は映っていません。入力は、動きから確かなことだけを書いてください。'}
- 黒い四角は、名前を隠したものです。無視してください。

ゲームの決まり(助言はこれに合わせること):
- 投げ、コマンド投げ、投げの超必殺技は、ガードでは防げない。通常の投げは投げ抜けできるが、コマンド投げは投げ抜けもできない。
- 下段は立ちガードでは防げない。中段とジャンプ攻撃はしゃがみガードでは防げない。

日本語で、専門用語は短く説明を添えて、次の順に書いてください。
1. 起きたこと(順番に。場面の中の何秒かを添える)
2. 攻撃が当たる直前に、${mine}がしていたこと
3. やられた理由と、そう言える根拠(画面の文字、ゲージ、動き、入力のどれか)
4. そのとき見えていたことと、選べた行動。体力がいちばん大きく減った攻撃の直前の、1つの瞬間について書く。
   見えていたこと: その時点で画面からわかったことだけ(距離、ゲージ、どちらが先に動けたかなど)
   選べた行動: 2つか3つ。1つ目は${mine}が実際に選んだ行動。1行に1つずつ「・行動: 勝てる相手の行動 / 負ける相手の行動」の形で書く

守ること:
- 理由にしてよいのは、攻撃が当たる前の動きと入力だけ。当たったあとの入力(連続技を受けているあいだのボタン)は、理由にしない。
- 画面で確かめられたことだけを書く。見えない・自信がないときは「わからない」と書く。
- 読み合いに絶対の正解はない。4では、相手がそのあと何をしたかを知っている前提で書かない。「こうすべきだった」「正解」とは書かず、どの行動にも負ける相手の行動を書く。
- 実際に選んだ行動が悪くなく、読み負けただけなら、そう書く。
- 投げが強い相手(コマンド投げを持つキャラなど)には、選べた行動をガードだけにしない。ジャンプや後ろに下がるなど、投げをよける方法も入れる。
- ほかの場面にも通じるまとめや、心がけは書かない。
- 見出しの記号や太字は使わない。全体で600字まで。`;
}

// 渡す動画(Gemini)
export function videoOf(data) {
  if (data.length > MAX_INLINE) throw new Error('場面の動画が大きすぎて送れません');
  return { data, ...VIDEO };
}

// 答えと、かかった料金
export function readAnswer({ text, complete, input, output, problem = null }, coach = DEFAULT) {
  const paid = yen(coach, input, output);
  return { answer: { text: text.slice(0, 6000), complete, input, output, yen: paid === null ? null : Math.round(paid * 10) / 10 }, problem };
}
