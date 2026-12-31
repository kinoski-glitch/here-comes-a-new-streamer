// 読み上げの声の差しこみ口。声の種類を足すときは、ここに1つ足す。
// make(tts の設定) → { version(), speakers(), synthesize(text, tts の設定) → WAV, close?() }
// credit: 配信の画面と動画の説明に出す表記。要らなければ空
import { Voicevox } from './voicevox.js';
import { WindowsVoice } from './windows-voice.js';

export const VOICES = {
  windows: {
    name: 'Windows の声',
    make: () => new WindowsVoice(),
    credit: () => '',
    help: '',
  },
  voicevox: {
    name: 'VOICEVOX',
    make: (tts) => new Voicevox({ baseUrl: tts.engineUrl }),
    credit: (tts) => `VOICEVOX:${tts.speakerName || 'ずんだもん'}`, // VOICEVOX の利用規約で必要。消さない
    help: '(VOICEVOX を起動してください)',
  },
};

export const voiceOf = (tts) => VOICES[Object.hasOwn(VOICES, tts.engine) ? tts.engine : 'windows'];
export const voiceCredit = (tts) => (tts.enabled ? voiceOf(tts).credit(tts) : '');
