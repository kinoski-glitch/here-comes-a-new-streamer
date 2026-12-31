// 話しているあいだ、少し動いて、両わきに声の印が出る。声の大きさは、かんたん配信の画面が渡す(ほかの配信ソフトでは動かない)
const person = document.getElementById('person');
const waves = document.getElementById('waves');
let now = 0;
window.setVoice = (level) => {
  const want = level > 0.03 ? Math.min(1, 0.35 + level) : 0;
  const next = want > now ? want : Math.max(0, now - 0.12);
  if (next === now) return; // 静かなあいだは描き直さない
  now = next;
  person.style.transform = `scale(${1 + now * 0.025}, ${1 + now * 0.045})`;
  waves.style.opacity = String(now);
};
