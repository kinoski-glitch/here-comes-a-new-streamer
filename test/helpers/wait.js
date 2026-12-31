// 条件がそろうまで待つ。上限は、遅い PC(GitHub の自動の確かめ)に合わせて長め
export async function waitFor(fn, { timeoutMs = 15000, stepMs = 5 } = {}) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error('待ちきれませんでした');
}
