// 試合の種類の呼び名と、勝敗の数の名前。パネルと配信の画面の両方が使う
export const KIND_NAME = { casual: 'カジュアル', battlehub: 'バトルハブ', room: 'カスタムルーム', other: 'ランクマッチ以外', cpu: '練習(CPU 戦)', manemon: '練習(まねもん)' };

const ROWS = [
  ['ranked', 'ランクマ', 'wins', 'losses'],
  ['casual', 'カジュアル', 'casualWins', 'casualLosses'],
  ['hub', 'バトルハブ', 'hubWins', 'hubLosses'],
  ['room', 'カスタムルーム', 'roomWins', 'roomLosses'],
  ['other', 'ほか', 'otherWins', 'otherLosses'],
];
// 種類ごとの勝敗。ランクマは 0 勝 0 敗でも入れ、ほかの種類は、1 試合でもあるときだけ入れる
export function scoreRows(counts) {
  const rows = ROWS.map(([id, name, w, l]) => ({ id, name, wins: counts[w] || 0, losses: counts[l] || 0 }));
  return rows.filter((r, i) => i === 0 || r.wins + r.losses > 0);
}

// 配信の画面に出す行: 最後に決着した種類と、すべて。1種類しか遊んでいなければ1行で、ランクマだけなら名前も出さない
export function overlayRows(counts) {
  const played = scoreRows(counts).filter((r) => r.wins + r.losses > 0);
  if (!played.length) return [{ name: '', wins: 0, losses: 0 }];
  const found = played.find((r) => r.id === counts.lastKind) || played[0];
  const last = found.id === 'room' ? { ...found, name: 'ルーム' } : found; // 長いと、MR の増減に重なる
  if (played.length === 1) return [last.id === 'ranked' ? { ...last, name: '' } : last];
  const sum = (key) => played.reduce((n, r) => n + r[key], 0);
  return [last, { name: 'すべて', wins: sum('wins'), losses: sum('losses') }];
}
