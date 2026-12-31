// 読み上げの音を鳴らすだけのページ。Streamlabs のブラウザソースに入れると、
// 音は Streamlabs のミキサーに出てくる(音量もそこで変えられる)
import { listen } from './common.js';

const player = document.getElementById('player');

listen(['tts', 'tts-skip'], {
  tts: (t) => {
    if (!/^\/tts\/audio\/[\w-]+\.wav$/.test(t.url || '')) return;
    player.src = t.url;
    player.play().catch(() => {});
  },
  'tts-skip': () => {
    player.pause();
    player.removeAttribute('src');
    player.load();
  },
});
