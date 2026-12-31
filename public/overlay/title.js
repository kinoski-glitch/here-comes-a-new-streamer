// 題名(ゲームの名前と配信タイトル)。長いときは、入るまで字を小さくする。それでも入らなければ、2行に分ける
import { el, listen, watchConfig } from './common.js';

const text = document.getElementById('text');
let title = '';
let game = '';

// 入ったら true
function shrink(max, min) {
  const room = text.parentElement.clientWidth - 16;
  let size = max;
  text.style.fontSize = `${size}px`;
  while (size > min && text.offsetWidth > room) text.style.fontSize = `${(size -= 2)}px`;
  return text.offsetWidth <= room;
}

function render() {
  const lines = [game, title].filter(Boolean);
  text.classList.remove('two');
  text.textContent = lines.join(' ');
  if (shrink(42, 22) || lines.length < 2) return;
  text.textContent = '';
  text.append(...lines.map((line) => el('span', { class: 'line', text: line })));
  text.classList.add('two');
  shrink(26, 16);
}

watchConfig((c) => {
  title = c.title || '';
  render();
});
listen(['state'], {
  state: (s) => {
    const g = s.game?.current;
    game = g?.category || g?.name || '';
    render();
  },
});
document.fonts?.ready.then(render);
window.addEventListener('resize', render);
