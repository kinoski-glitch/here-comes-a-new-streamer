// AI の答えを、わかっている事実とくらべて、合わないものを使わないようにする。計算だけ。
import { CHARACTERS } from '../game/mr/vs.js';

// 名前がほかの言葉の一部になっているときは数えない(ケンカ、振る舞い など)
const KANA = '[ァ-ヴー]';
const NAME_RE = new Map(CHARACTERS.map((name) => {
  if (name === '舞') return [name, /(?<![るり仕])舞(?![いうっ台踊])/];
  const safe = name.replace(/\./g, '\\.');
  if (/^[ァ-ヴー]+$/.test(name)) return [name, new RegExp(`(?<!${KANA})${safe}(?!${KANA})`)];
  if (/^[A-Z.]+$/.test(name)) return [name, new RegExp(`(?<![A-Za-z])${safe}(?![A-Za-z])`)];
  return [name, new RegExp(safe)];
}));

// 使えない理由。問題がなければ null。allowed: 出てきてよいキャラ、score: 本当の勝敗(なければ、勝敗の数は書いてはいけない)
export function problem(text, { allowed = [], score = null } = {}) {
  const t = String(text || '').trim();
  if (!t) return '空';
  if (/https?:|www\./i.test(t)) return 'URL';
  for (const [name, re] of NAME_RE) if (!allowed.includes(name) && re.test(t)) return `いないキャラ(${name})`;
  for (const [, w, l] of t.matchAll(/(\d+)\s*勝\s*(\d+)\s*敗/g)) if (!score || Number(w) !== score.wins || Number(l) !== score.losses) return '勝敗の数';
  if (/\d+\s*(連勝|連敗|試合)|勝率\s*\d|MR\D{0,4}\d/.test(t)) return '数字';
  if (/\d+:\d\d/.test(t)) return '時刻';
  if (/べきだった|べきでした|正解は/.test(t)) return '決めつけ';
  if (/無敵|フレーム/.test(t)) return '映像でわからないこと';
  return null;
}

const clean = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

// 1試合の答え。番号(no)は、こちらが渡した「体力が減った所」の番号
export function checkMatch(answer, facts) {
  const allowed = [facts.me, facts.opp].filter(Boolean);
  const dropped = [];
  const ok = (text, what) => {
    const why = problem(text, { allowed });
    if (why) dropped.push(`${what}: ${why}`);
    return !why;
  };
  const events = new Map(facts.events.map((e) => [e.no, e]));
  const list = (v) => (Array.isArray(v) ? v : []);
  // side: 自分が減った所(mine)か、相手が減った所(foe)か。逆のものを指していたら使わない
  const at = (no, side, what) => {
    const e = events.get(no);
    if (e?.side === side && !rest.has(no)) return e;
    dropped.push(`${what}: 番号`);
    return null;
  };
  // 自分の攻撃の話なのに、押していないドライブインパクトが出てきたら使わない
  const pressed = (no, text, what) => {
    const e = events.get(no);
    if (e?.side !== 'foe' || !e.inputs || !/インパクト/.test(text) || e.inputs.some((c) => c.keys.includes('DI') || (c.keys.includes('HP') && c.keys.includes('HK')))) return true;
    dropped.push(`${what}: 入力とちがう`);
    return false;
  };
  // 入力で技が決まっているのに、ちがう当て方の話なら使わない
  const same = (no, text, what) => {
    const move = events.get(no)?.move;
    if (!move || text.includes(move) || !/ジャンプ|急降下|飛び込み|投げ|しゃがみ/.test(text)) return true;
    dropped.push(`${what}: 入力とちがう`);
    return false;
  };
  // 画面に出ていないことを書いていたら使わない。list: 話している番号(流れの話なら、全部の番号)
  const shown = (text, list, what) => {
    const has = (...kinds) => list.some((e) => e.signs?.some((s) => kinds.includes(s.kind)));
    const why = (/スタン(?!ス|ダ|ド)|気絶/.test(text) && !has('stun') && 'スタンしていない')
      || (/パニッシュ/.test(text) && !has('punish') && 'パニッシュカウンターではない')
      || (/カウンター/.test(text) && !has('counter', 'punish') && 'カウンターではない')
      || (/バーンアウト/.test(text) && !list.some((e) => e.burnout.mine || e.burnout.foe) && 'バーンアウトしていない');
    if (!why || !facts.events.some((e) => e.signs)) return true;
    dropped.push(`${what}: ${why}`);
    return false;
  };
  const fits = (g, what) => shown(`${g.title || ''} ${g.text}`, [events.get(g.no)], what);
  const how = {};
  const rest = new Set(); // 前の番号の続き。良かった点や課題の「きっかけ」にはならない
  for (const e of list(answer?.events)) {
    const text = clean(e.how, 80);
    if (/^続き/.test(text)) {
      rest.add(e.no);
      continue;
    }
    if (events.has(e.no) && !(e.no in how) && !/^わからない/.test(text) && ok(text, 'できごと') && pressed(e.no, text, 'できごと') && shown(text, [events.get(e.no)], 'できごと')) how[e.no] = text;
  }
  // 入力で決まる技は、AI の答えより入力を信じる
  for (const e of facts.events) if (e.move && !rest.has(e.no) && !how[e.no]?.includes(e.move)) how[e.no] = `${facts.me}の${e.move}`;
  const flow = clean(answer?.flow, 240);
  return {
    flow: ok(flow, '流れ') && shown(flow, facts.events, '流れ') ? flow : '',
    how,
    good: list(answer?.good).slice(0, 2).map((g) => ({ no: g.no, at: at(g.no, 'foe', '良かった点')?.at, text: clean(g.text, 160) })).filter((g) => g.at !== undefined && ok(g.text, '良かった点') && pressed(g.no, g.text, '良かった点') && same(g.no, g.text, '良かった点') && fits(g, '良かった点')),
    issues: list(answer?.issues).slice(0, 3).map((g) => ({ no: g.no, at: at(g.no, 'mine', '課題')?.at, title: clean(g.title, 30).replace(/無敵の?/g, ''), text: clean(g.text, 200), option: clean(g.option, 200) }))
      .filter((g) => g.at !== undefined && ok(g.title, '課題') && ok(g.text, '課題') && (!g.option || ok(g.option, '課題')) && fits(g, '課題')),
    dropped,
  };
}

// 全体のまとめの答え
export function checkSummary(answer, { characters, numbers, score }) {
  const dropped = [];
  const use = (v, max, what) => {
    const text = clean(v, max);
    const why = problem(text, { allowed: characters, score });
    if (why && why !== '空') dropped.push(`${what}: ${why}`);
    return why ? '' : text;
  };
  const nos = (v) => [...new Set(Array.isArray(v) ? v : [])].filter((n) => numbers.includes(n)).sort((a, b) => a - b);
  const list = (v) => (Array.isArray(v) ? v : []);
  return {
    headline: use(answer?.headline, 30, '見出し'),
    summary: use(answer?.summary, 400, 'まとめ'),
    comment: use(answer?.comment, 60, 'ひとこと'),
    topIssues: list(answer?.topIssues).slice(0, 3).map((t) => ({ title: use(t.title, 40, '課題'), why: use(t.why, 200, '課題'), practice: use(t.practice, 200, '課題'), matches: nos(t.matches) })).filter((t) => t.title && t.matches.length),
    goodPoints: list(answer?.goodPoints).slice(0, 3).map((g) => ({ text: use(g.text, 80, '良かった点'), matches: nos(g.matches) })).filter((g) => g.text && g.matches.length),
    dropped,
  };
}
