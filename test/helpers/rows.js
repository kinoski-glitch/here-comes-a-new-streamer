// 体力の読み取り結果のにせもの。steps: [自分の体力, 相手の体力, 秒, K.O. の文字]
export function makeRows(steps, { side = 0 } = {}) {
  const rows = [];
  for (const [mine, foe, sec, ko = 0] of steps) {
    for (let i = 0; i < sec * 10; i++) {
      const hp = side ? [foe, mine] : [mine, foe];
      rows.push({ t: rows.length / 10, hp, you: hp[0] || hp[1] ? (side ? [0, 0.2] : [0.2, 0]) : [0, 0], ko });
    }
  }
  return rows;
}
export const GONE = [0, 0, 5];
export const lose = [[1, 1, 5], [0.6, 1, 6], [0.3, 0.8, 6], [0, 0.8, 0.4], [0, 0.8, 0.8, 0.84], [0, 0.8, 3], GONE];
export const win = [[1, 1, 5], [0.8, 0.5, 6], [0.8, 0, 0.4], [0.8, 0, 0.8, 0.84], [0.8, 0, 3], GONE];
