// 使う人の行動の数え方: ボタンとゲージの両方がそろったときだけ数える。ジャンプと対空、投げ
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findActions, findDrops, throwActions } from '../src/game/scenes/actions.js';
import { GROUND, Ground, findHumps } from '../src/game/scenes/ground.js';
import { toCommands } from '../src/game/scenes/inputs.js';

// ゲージの読み。steps: [[秒, 本数], …]。その時刻から、その本数になる
const gauge = (...steps) => Array.from({ length: 100 }, (_, i) => ({ t: i / 10, level: steps.findLast(([t]) => t <= i / 10 + 1e-6)[1] }));
const drive = (...steps) => gauge(...steps).map(({ t, level }) => ({ t, level: level === null ? null : [level, 6] }));
// 押し方。[秒, 向き, ボタン]
const input = (list, humps = []) => {
  const changes = [[0, 5, ''], ...list].map(([t, dir, keys]) => ({ t, dir, keys: keys ? keys.split('+') : [] }));
  return { changes, commands: toCommands(changes), humps };
};
const round = (over = {}) => ({ from: 0, to: 10, side: 'left', mine: [], foe: [], signs: [], burnout: { mine: [], foe: [] }, ...over });
const hit = (from, before, after, to = from + 0.1) => ({ parts: [{ from, to, before, after }] });
const kinds = (list) => list.map((a) => a.kind + (a.ok === true ? '○' : a.ok === false ? '×' : ''));

test('ゲージの減り: 一瞬の見まちがいや、演出で隠れた所は数えない', () => {
  assert.deepEqual(findDrops(gauge([0, 6], [2, 3])).map((d) => [d.t, d.size]), [[2, 3]]);
  assert.deepEqual(findDrops(gauge([0, 6], [2, 0.2], [2.1, 6])), []);
  assert.deepEqual(findDrops(gauge([0, 6], [2, 2], [2.5, 6])), [], '大きく減ってすぐもどる');
  assert.deepEqual(findDrops(gauge([0, 6], [2, null], [3, 5])).map((d) => d.size), [1]);
});

test('ドライブゲージの行動: ボタンと減り方の両方で決める', () => {
  const act = (keys, drop, over = {}) => kinds(findActions(round(over), input(keys), drive([0, 6], [2, 6 - drop])));
  assert.deepEqual(act([[1.9, 5, 'DP'], [2.1, 5, '']], 3), ['cancel']);
  assert.deepEqual(act([[1.7, 6, 'DP'], [1.8, 5, 'DP'], [1.9, 6, 'DP'], [2.1, 5, '']], 1.5), ['rush']);
  assert.deepEqual(act([[1.7, 4, 'DP'], [2.1, 6, '']], 1.8), ['rush'], 'ダッシュが1回しか読めなくても、減り方でわかる');
  assert.deepEqual(act([[1.7, 1, 'DP'], [1.9, 1, '']], 1.8), ['parry'], '長いパリィ');
  assert.deepEqual(act([[1.9, 5, 'MP+MK'], [2.4, 5, '']], 0.6), ['parry']);
  assert.deepEqual(act([[1.9, 5, 'DP'], [2.1, 5, '']], 0.3), [], 'ガードで減っただけ');
  const last = (keys) => kinds(findActions(round({ burnout: { mine: [[2.6, 9]], foe: [] } }), input(keys), drive([0, 2], [2, 0.8], [2.6, 0])));
  assert.deepEqual(last([[1.6, 2, 'HP'], [1.7, 2, ''], [1.9, 5, 'DP'], [2.1, 5, '']]), ['cancel'], '3本ないときは、残り全部を使う');
  assert.deepEqual(last([[1, 2, 'HP'], [1.1, 2, ''], [1.7, 6, 'DP'], [1.8, 5, 'DP'], [1.9, 6, 'DP'], [2.1, 5, '']]), ['rush'], '直前に技を出していなければ、ふつうのラッシュ');
  assert.deepEqual(act([[1.9, 5, 'DI'], [2.1, 5, '']], 1), ['impact×']);
  assert.deepEqual(act([[1.9, 5, 'HP+HK'], [2.1, 5, '']], 1, { foe: [hit(2.6, 1, 0.9)] }), ['impact○']);
  assert.deepEqual(act([[1.9, 5, 'DI'], [2.1, 5, '']], 1, { signs: [{ t: 1.95, who: 'foe', kind: 'punish' }] }), [], '先に打たれて出なかった');
  assert.deepEqual(act([[1.9, 5, 'DI'], [2.1, 5, '']], 1, { signs: [{ t: 2, who: 'foe', kind: 'counter' }] }), ['impact×'], '出がかりを止められた');
  assert.deepEqual(act([[1.9, 6, 'DI'], [2.1, 5, '']], 2), ['dreversal']);
  assert.deepEqual(act([[1.9, 6, 'DI'], [2.1, 5, '']], 1, { signs: [{ t: 2, who: 'mine', kind: 'reversal' }] }), ['dreversal'], '起き上がりは1本で出る');
  assert.deepEqual(act([[1.7, 2, ''], [1.8, 3, ''], [1.85, 6, ''], [1.9, 6, 'LP+MP'], [2.1, 5, '']], 2), ['od']);
  assert.deepEqual(act([[1.7, 5, 'AUTO'], [1.9, 5, 'AUTO+SP'], [2.1, 5, '']], 2), ['od'], 'モダンの、アシスト+必殺技');
  assert.deepEqual(act([[1.9, 5, 'LP+MP'], [2.1, 5, '']], 2), [], 'コマンドのない同時押し');
  assert.deepEqual(act([[1.9, 5, 'DI'], [2.1, 5, '']], 0), [], '押しただけで、出ていない');
  assert.deepEqual(act([], 1), [], '相手に減らされた');
  assert.deepEqual(act([[1.9, 5, 'DI'], [2.1, 5, '']], 1, { burnout: { mine: [[1, 5]], foe: [] } }), [], 'バーンアウト中');
  assert.deepEqual(kinds(findActions(round({ side: 'right' }), input([[1.9, 5, 'DI'], [2.1, 5, '']]), drive([0, 6], [2, 5]))), [], '相手のゲージ');
});

test('ジャンプと対空: 上を入れていれば自分、いなければ相手。演出と打ち上げは数えない', () => {
  const hump = (over = {}) => [{ t: 3, end: 3.9, rise: 28, err: 11, ...over }];
  const see = (over = {}, humps = hump(), keys = []) => kinds(findActions(round(over), input(keys, humps), drive([0, 6])));
  const up = [[2.9, 9, ''], [3.1, 5, '']];
  assert.deepEqual(see(), ['antiair']);
  assert.deepEqual(see({ foe: [hit(3.5, 1, 0.9)] }), ['antiair○']);
  assert.deepEqual(see({ mine: [hit(3.6, 1, 0.9)] }), ['antiair×']);
  assert.deepEqual(see({ foe: [hit(4.5, 1, 0.9)] }), ['antiair'], '着地したあと');
  assert.deepEqual(see({ foe: [hit(3.5, 1, 0.9)] }, hump(), up), ['jump○']);
  assert.deepEqual(see({}, hump(), [[2, 8, ''], [2.9, 5, '']]), ['jump'], '上を入れっぱなしで待っていた');
  assert.deepEqual(see({ signs: [{ t: 3, who: 'foe', kind: 'punish' }] }), [], 'つかまれた');
  assert.deepEqual(see({ foe: [hit(2, 0.1, 0)] }), [], '倒れたあと');
  assert.deepEqual(see({ foe: [hit(4.5, 1, 0.8)] }, hump(), [[2.8, 5, 'LP+LK'], [2.95, 5, '']]), [], '自分の投げで浮いた');
  assert.deepEqual(see({}, hump({ end: 3.5 })), [], '短い');
  assert.deepEqual(see({}, hump({ err: 18 })), [], '画面が飛んでいる');
  assert.deepEqual(see({ mine: [hit(2.7, 1, 0.9)] }), [], '打ち上げられた');
  assert.deepEqual(see({}, hump(), [[2.7, 6, ''], [2.75, 2, ''], [2.8, 3, ''], [2.85, 3, 'HP'], [3, 5, '']]), [], '自分が浮く技');
});

test('投げ: 抜けた字と、一度に 12% 減った所。入力やゲージが読めなくても数える', () => {
  const r = round({ to: 60, mine: [hit(10, 1, 0.88), hit(20, 0.88, 0.7), hit(30, 0.7, 0.65), hit(30.5, 0.65, 0.53), hit(40, 0.5, 0.38, 41.5)], signs: [{ t: 15, who: 'mine', kind: 'escape' }, { t: 16, who: 'foe', kind: 'escape' }] });
  assert.deepEqual(throwActions(r).map((a) => [a.t, a.ok]), [[15, true], [10, false]]);
  assert.deepEqual(kinds(findActions(r, null, null)).sort(), ['throw×', 'throw○'].sort());
  assert.deepEqual(throwActions({ ...r, signs: null }), []);
  assert.deepEqual(throwActions({ ...r, signs: [{ t: 10.1, who: 'foe', kind: 'punish' }] }), [], '打撃の反撃を受けた');
  // 入力も読めるときは、つかまれている間にボタンを連打していたかも見る
  const strong = round({ to: 60, mine: [hit(5, 1, 0.8)] });
  const see = (keys, level = 6) => kinds(findActions(strong, input(keys), drive([0, 6], [4.2, level], [5.5, 6])));
  assert.deepEqual(see([[4.7, 5, 'LP+LK'], [4.8, 5, '']]), ['throw×'], 'PUNISH COUNTER の投げは 20%');
  assert.deepEqual(see([[4.7, 5, 'LP'], [4.8, 5, '']]), [], '連打がない');
  assert.deepEqual(see([[4.7, 5, 'LP+LK'], [4.8, 5, '']], null), [], '超必殺技の演出');
});

test('小技の暴れ: 受けたあとに押した弱攻撃のうち、当たったか、COUNTER でつぶされたものだけ', () => {
  const jab = [[3, 2, 'LP'], [3.1, 5, '']];
  const see = (over = {}, keys = jab, levels = [[0, 6]]) => kinds(findActions(round({ mine: [hit(2.4, 1, 0.9)], ...over }), input(keys), drive(...levels))).filter((k) => k.startsWith('abare'));
  const [win, foe] = [{ foe: [hit(3.2, 1, 0.97)] }, (kind) => [{ t: 3.3, who: 'foe', kind }]];
  const beaten = [hit(2.4, 1, 0.9), hit(3.2, 0.9, 0.8)];
  assert.deepEqual(see(win), ['abare○']);
  assert.deepEqual(see({ mine: beaten, signs: foe('counter') }), ['abare×'], '字は、体力が減ったあとに読めることがある');
  assert.deepEqual(see({ mine: beaten, signs: foe('punish') }), ['abare×']);
  assert.deepEqual(see({ mine: beaten }), [], '字がなければ、やられている間に押しただけ');
  assert.deepEqual(see(), [], '空振りか、ガードされた');
  assert.deepEqual(see({ foe: [hit(4.2, 1, 0.9)] }), [], '遅いものは、別の攻防');
  assert.deepEqual(see({ ...win, mine: [] }), [], '受けたあとではない');
  assert.deepEqual(see({ ...win, mine: [] }, jab, [[0, 6], [2.6, 5.7]]), ['abare○'], 'ガードのあと');
  assert.deepEqual(see({ foe: [hit(3.4, 1, 0.97)] }, jab, [[0, 6], [3.2, 5.7]]), [], 'まだガードしていた');
  assert.deepEqual(see({ ...win, signs: [{ t: 3.2, who: 'mine', kind: 'punish' }] }), [], '確定反撃');
  assert.deepEqual(see({ foe: [hit(2.7, 1, 0.97), hit(3.2, 0.97, 0.9)] }), [], 'もう攻めている');
  const over = (t) => kinds(findActions(round({ mine: [hit(1.2, 1, 0.9)], ...win }), input(jab, [{ t, end: t + 0.6, rise: 30, err: 11 }]), drive([0, 6]))).filter((k) => k.startsWith('abare'));
  assert.deepEqual([over(2.6), over(1.8)], [[], ['abare○']], '跳んできた相手を落とした');
  assert.deepEqual(see({ foe: [hit(3.2, 0.03, 0)], mine: [hit(2.4, 1, 0.9), hit(4.9, 0.9, 0.8)], signs: foe('counter') }), ['abare×'], '投げでつぶされた。相手の残り少ない体力は、0 と読みちがえただけ');
  const up = [[2.2, 9, ''], [2.3, 5, ''], ...jab];
  const leap = (t) => kinds(findActions(round({ mine: [hit(1.2, 1, 0.9)], ...win }), input(up, [{ t, end: t + 0.6, rise: 30, err: 11 }]), drive([0, 6]))).filter((k) => k.startsWith('abare'));
  assert.deepEqual(leap(2.3), [], '自分の跳びこみの続き');
  assert.deepEqual(see({ mine: [hit(1.2, 1, 0.9)], ...win }, up), ['abare○'], '起き上がりを待つ間に、上を入れていただけ');
  assert.deepEqual(see({ foe: [hit(3.1, 1, 0.97)], mine: [hit(2.4, 1, 0.9), hit(3.1, 0.9, 0.8)], signs: foe('counter') }), [], '相打ち');
  assert.deepEqual(see(win, [[2.5, 2, 'LP+HP'], [2.6, 5, ''], ...jab]), ['abare○'], '受け身の連打は、攻めの技ではない');
  assert.deepEqual(see({ foe: [hit(3.4, 1, 0.9)] }, [...jab, [3.2, 2, 'HK'], [3.3, 5, '']]), [], 'あとから押したほかの技が当たった');
  assert.deepEqual(see(win, [[2.7, 2, 'HK'], [2.8, 5, ''], ...jab]), [], 'ほかの技の続き');
  assert.deepEqual(see(win, [[3, 2, 'HP'], [3.1, 5, '']]), [], '小技ではない');
  // つかまれている間の連打は手ぐせで、技は出ていない
  assert.deepEqual(see({ mine: [hit(1, 1, 0.95), hit(2.6, 0.95, 0.83)], foe: [hit(3.2, 1, 0.97)] }, [[2.4, 5, 'LP+LK'], [2.5, 5, ''], ...jab]), []);
});

test('無敵技の暴れ: REVERSAL の字が出たコマンド技。結果は、超必殺技の演出のあとまで待つ', () => {
  const dp = [[2.7, 6, ''], [2.8, 2, ''], [2.85, 3, 'HP'], [3, 5, '']];
  const see = (over = {}, keys = dp, levels = [[0, 6]]) => kinds(findActions(round({ signs: [{ t: 2.9, who: 'mine', kind: 'reversal' }], ...over }), input(keys), drive(...levels))).filter((k) => k.startsWith('special'));
  assert.deepEqual(see(), ['special']);
  assert.deepEqual(see({ foe: [hit(6.2, 1, 0.7)] }), ['special○']);
  assert.deepEqual(see({ foe: [hit(6.5, 1, 0.7)] }), ['special']);
  assert.deepEqual(see({ mine: [hit(3.6, 1, 0.8)], foe: [hit(5, 1, 0.9)] }), ['special×']);
  assert.deepEqual(see({ mine: [hit(7, 1, 0.8)], signs: [{ t: 2.9, who: 'mine', kind: 'reversal' }, { t: 6.9, who: 'foe', kind: 'punish' }] }), ['special×'], 'ガードされて、演出のあとに反撃を受けた');
  assert.deepEqual(see({ foe: [hit(2, 1, 0.6, 5)] }), ['special○'], '前の攻撃の減りとつながっている');
  assert.deepEqual(see({ foe: [hit(4, 0.3, 0.24)], burnout: { mine: [], foe: [[1, 9]] } }), ['special'], 'バーンアウトした相手がガードして、けずられただけ');
  assert.deepEqual(see({ signs: [] }), []);
  assert.deepEqual(see({}, [[2.85, 2, 'LP'], [3, 5, '']]), [], '通常技');
  assert.deepEqual(see({}, [[2.85, 5, 'SP'], [3, 5, '']]), ['special'], 'モダンの必殺技');
  assert.deepEqual(see({}, [[2.85, 6, 'DI'], [3, 5, '']], [[0, 6], [2.95, 4]]), [], 'ドライブリバーサル');
  assert.deepEqual(see({}, [[2.5, 6, ''], [2.6, 2, ''], [2.7, 4, ''], [2.8, 8, ''], [2.85, 8, 'HP'], [3, 5, '']]), [], '1回転の投げ');
});

test('地面の動き: カメラが上がってもどった山を見つける', () => {
  const stride = GROUND.w;
  const noise = (x, y) => (Math.imul(x * 7919 + y * 104729, 2654435761) >>> 24);
  const frame = (up) => Buffer.from(Array.from({ length: stride * GROUND.h }, (_, i) => noise(i % stride, Math.floor(i / stride) + 200 - up)));
  const g = new Ground();
  for (let i = 0; i < 60; i++) {
    const x = (i - 20) / 18; // 1.0秒から 0.9秒間
    g.add(i / 20, frame(x > 0 && x < 1 ? Math.round(28 * 4 * x * (1 - x)) : 0), stride);
  }
  const humps = findHumps(g.path);
  assert.equal(humps.length, 1);
  assert.ok(Math.abs(humps[0].t - 1) <= 0.15 && Math.abs(humps[0].end - 1.9) <= 0.15 && Math.abs(humps[0].rise - 28) <= 3 && humps[0].err < 1, JSON.stringify(humps));
});

test('相手のインパクト: どう対応したかを、字・体力・自分のインパクトから分ける', () => {
  const answer = (over = {}, keys = [], at = 3) => findActions(round({ to: 60, ...over }), input(keys), drive([0, 6]), { impacts: [at] }).filter((a) => a.kind === 'foeimpact').map((a) => [a.how, a.ok]);
  const sign = (t, who, kind) => ({ signs: [{ t, who, kind }] });
  assert.deepEqual(answer(), [['safe', true]]);
  assert.deepEqual(answer({ mine: [hit(3.6, 1, 0.98)] }), [['safe', true]], 'バーンアウト中のガードで、少しけずられただけ');
  assert.deepEqual(answer({ mine: [hit(3.6, 1, 0.9)] }), [['hit', false]]);
  assert.deepEqual(answer(sign(3.7, 'foe', 'punish')), [['hit', false]]);
  assert.deepEqual(answer({ lost: true, to: 5 }), [['hit', false]], 'そのまま負けた');
  assert.deepEqual(answer({ foe: [hit(3.8, 1, 0.9)] }), [['beat', true]]);
  assert.deepEqual(answer(sign(5, 'mine', 'punish'), [[3.4, 5, 'DI'], [3.5, 5, '']]), [['back', true]]);
  assert.deepEqual(answer(sign(4, 'mine', 'stun')), [['wall', false]]);
  assert.deepEqual(answer({ mine: [hit(4.6, 1, 0.8)] }), [['wall', false]], '壁に当たって追撃された');
  assert.deepEqual(answer(sign(2.9, 'mine', 'punish')), [], '自分の攻撃が当たっている最中は出せない');
});

test('自分のインパクト: 塗りが見えなければ数えない。返されたものを分ける', () => {
  const act = (extra, over = {}) => findActions(round({ to: 60, ...over }), input([[1.9, 5, 'DI'], [2.1, 5, '']]), drive([0, 6], [2, 5]), extra).filter((a) => a.kind === 'impact').map((a) => [a.ok, a.how]);
  assert.deepEqual(act({ painted: [2.1] }), [[false, undefined]]);
  assert.deepEqual(act({ painted: [5] }), [], '相手にゲージを減らされたときに、ボタンを押していただけ');
  assert.deepEqual(act({ painted: null }), [[false, undefined]], '色を知らないキャラは、ボタンとゲージだけで決める');
  assert.deepEqual(act({ impacts: [2.6], painted: [2.1] }, { mine: [hit(3.4, 1, 0.8)] }), [[false, 'back']]);
  assert.deepEqual(act({}, { lost: false, to: 2.7 }), [[true, undefined]], 'KO の瞬間は、体力の減りが読めない');
  assert.deepEqual(act({}, { signs: [{ t: 2.4, who: 'mine', kind: 'counter' }] }), [[true, undefined]]);
});
