// マイクが切れていることの表示と、読み上げのクレジット(VOICEVOX の利用規約で必要)
import { listen, watchConfig, params } from './common.js';

const mic = document.getElementById('mic');
const credit = document.getElementById('credit');
let ttsCfg = { enabled: false, credit: '' };
let state = null;

if (params.get('micX')) mic.style.left = `${Number(params.get('micX'))}px`;
if (params.get('micY')) mic.style.top = `${Number(params.get('micY'))}px`;

function render() {
  mic.hidden = !(state && state.micMuted && !state.afk);
  const on = state ? state.tts?.enabled : ttsCfg.enabled;
  credit.hidden = !on || !ttsCfg.credit;
  credit.textContent = `チャット読み上げ: ${ttsCfg.credit}`;
}

watchConfig((c) => {
  ttsCfg = { ...ttsCfg, ...(c.tts || {}) };
  render();
});
listen(['state'], {
  state: (s) => {
    state = s;
    render();
  },
});
