// 「フレーム」配置の背景。ゲーム画面の枠や、右の列・下の帯の下地を描く
import { params } from './common.js';

// full: 枠なし / vertical: 縦画面(1080×1920)。ゲーム画面の上下に線を引く
const layout = params.get('layout');
if (layout === 'full' || layout === 'vertical') document.getElementById('bg').classList.add(layout);
