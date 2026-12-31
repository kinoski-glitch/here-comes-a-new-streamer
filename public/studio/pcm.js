// ゲームの音(48kHz・16bit・ステレオ)を受けとって、少しためてから鳴らす部品
const KEEP = 48000; // 1秒分
class Pcm extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = [new Float32Array(KEEP), new Float32Array(KEEP)];
    this.read = 0;
    this.have = 0;
    this.playing = false;
    this.port.onmessage = ({ data }) => {
      const s = new Int16Array(data);
      const n = s.length >> 1;
      for (let i = 0; i < n; i++) {
        const at = (this.read + this.have + i) % KEEP;
        this.buf[0][at] = s[i * 2] / 32768;
        this.buf[1][at] = s[i * 2 + 1] / 32768;
      }
      this.have += n;
      // ためすぎたら、遅れないように古いほうを捨てる
      if (this.have > 9600) {
        const cut = this.have - 2880;
        this.read = (this.read + cut) % KEEP;
        this.have = 2880;
      }
    };
  }

  process(_, [out]) {
    const n = out[0].length;
    if (!this.playing && this.have >= 1920) this.playing = true; // 40 ミリ秒たまってから
    if (!this.playing) return true;
    if (this.have < n) {
      this.playing = false;
      return true;
    }
    for (let i = 0; i < n; i++) {
      const at = (this.read + i) % KEEP;
      out[0][i] = this.buf[0][at];
      if (out[1]) out[1][i] = this.buf[1][at];
    }
    this.read = (this.read + n) % KEEP;
    this.have -= n;
    return true;
  }
}
registerProcessor('pcm', Pcm);
