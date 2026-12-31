// 顔の所: カメラ(VSeeFace や VTube Studio の「仮想カメラ」もここに入る)を映す。
// 背景の色(緑・青)を決めておくと、その色を透明にする。「自動」は、映像のはじの色を背景とみて、外側につながった所だけを消す
// (VSeeFace は背景の色を選べず、灰色のまま。色だけで消すと、アバターの中の灰色に穴があくため)。
const VERT = 'attribute vec2 p; varying vec2 t; void main(){ t=vec2(p.x*.5+.5,.5-p.y*.5); gl_Position=vec4(p,0.,1.); }';
const FRAG = `precision mediump float; varying vec2 t; uniform sampler2D s; uniform vec3 key; uniform float cut;
void main(){ vec4 c=texture2D(s,t); vec3 k=normalize(key-dot(key,vec3(.299,.587,.114))); vec3 d=c.rgb-dot(c.rgb,vec3(.299,.587,.114));
float a=cut>0.5?1.0-smoothstep(.12,.28,dot(d,k)):1.0; float m=key.g>.5?max(c.r,c.b):max(c.r,c.g);
if(cut>0.5){ if(key.g>.5) c.g=min(c.g,mix(m,c.g,0.1)); else c.b=min(c.b,mix(m,c.b,0.1)); } gl_FragColor=vec4(c.rgb*a,a); }`;
const AUTO = `precision mediump float; varying vec2 t; uniform sampler2D s; uniform sampler2D m; uniform vec3 key; uniform float cut;
void main(){ vec3 c=texture2D(s,t).rgb; vec3 d=abs(c-key); float far=smoothstep(.015,.09,max(d.r,max(d.g,d.b)));
float a=cut>0.5?1.0-smoothstep(0.,.5,texture2D(m,t).r)*(1.0-far):1.0; gl_FragColor=vec4(clamp(c-key*(1.0-a),0.,a),a); }`;
const [MW, MH] = [160, 90]; // 背景を探すときの、縮めた絵の大きさ
const KEYS = { green: [0, 1, 0], blue: [0, 0, 1] };

// 縮めた絵(RGBA)から、背景の所を探す。はじの色がばらばら(ふつうのカメラの部屋など)なら null
export function findBack(px, w, h) {
  const rim = [];
  for (let x = 0; x < w; x++) rim.push(x);
  for (let y = 1; y < h * 0.6; y++) rim.push(y * w, y * w + w - 1); // 下のほうは、体が映っている
  const color = [0, 1, 2].map((c) => rim.map((i) => px[i * 4 + c]).sort((a, b) => a - b)[rim.length >> 1]);
  const off = (i) => Math.max(Math.abs(px[i * 4] - color[0]), Math.abs(px[i * 4 + 1] - color[1]), Math.abs(px[i * 4 + 2] - color[2]));
  if (rim.filter((i) => off(i) <= 20).length < rim.length * 0.7) return null;
  const mask = new Uint8Array(w * h);
  // ひとつながりの所を塗る。塗った場所の一覧を返す
  const fill = (from, near, seen) => {
    const list = from.filter((i) => !seen[i] && off(i) <= near);
    for (const i of list) seen[i] = 255;
    for (let k = 0; k < list.length; k++) {
      const i = list[k];
      const x = i % w;
      for (const j of [x ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (j < 0 || j >= w * h || seen[j] || off(j) > near) continue;
        seen[j] = 255;
        list.push(j);
      }
    }
    return list;
  };
  const edge = [...rim];
  for (let y = 0; y < h; y++) edge.push(y * w, y * w + w - 1);
  for (let x = 0; x < w; x++) edge.push((h - 1) * w + x);
  fill(edge, 10, mask);
  // 腕と体のあいだのように、囲まれた背景。色がぴったり同じで、広いものだけ
  const seen = mask.slice();
  for (let i = 0; i < w * h; i++) {
    if (seen[i] || off(i) > 3) continue;
    const list = fill([i], 3, seen);
    if (list.length >= 30) for (const j of list) mask[j] = 255;
  }
  // ふちの、背景がまざった所まで広げる
  const wide = mask.slice();
  for (let i = 0; i < w * h; i++) {
    if (mask[i]) continue;
    const x = i % w;
    for (let dy = -1; dy <= 1 && !wide[i]; dy++) for (let dx = -1; dx <= 1; dx++) if (x + dx >= 0 && x + dx < w && mask[i + dy * w + dx]) wide[i] = 255;
  }
  return { color, mask: wide };
}

export class Face {
  constructor(canvas) {
    this.canvas = canvas;
    this.video = Object.assign(document.createElement('video'), { muted: true, autoplay: true, playsInline: true });
    this.now = null;
    this.on = false;
  }

  async set({ device, key }) {
    const want = JSON.stringify([device, key]);
    if (want === this.now) return;
    this.now = want;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.on = false;
    if (!device) return;
    const all = await navigator.mediaDevices.enumerateDevices();
    const id = all.find((d) => d.kind === 'videoinput' && d.label === device)?.deviceId;
    // 名前がまだ見えないとき(許可の前)は、どれか1つで許可をもらってから選び直す
    const stream = await navigator.mediaDevices.getUserMedia({ video: { ...(id ? { deviceId: { exact: id } } : {}), width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 } } });
    if (want !== this.now) return void stream.getTracks().forEach((t) => t.stop());
    if (!id) {
      stream.getTracks().forEach((t) => t.stop());
      const found = (await navigator.mediaDevices.enumerateDevices()).some((d) => d.kind === 'videoinput' && d.label === device);
      if (!found) throw new Error(`「${device}」が見つかりません`);
      this.now = null;
      return this.set({ device, key });
    }
    this.stream = stream;
    this.video.srcObject = stream;
    await this.video.play();
    this.on = true;
    this.draw(want, key);
  }

  draw(want, key) {
    const c = this.canvas;
    const gl = (this.gl ??= c.getContext('webgl', { premultipliedAlpha: true, alpha: true }));
    const auto = key === 'auto';
    if (this.auto !== auto) {
      this.auto = auto;
      const p = (this.program = gl.createProgram());
      for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, auto ? AUTO : FRAG]]) {
        const s = gl.createShader(type);
        gl.shaderSource(s, src);
        gl.compileShader(s);
        gl.attachShader(p, s);
      }
      gl.linkProgram(p);
      gl.useProgram(p);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      const at = gl.getAttribLocation(p, 'p');
      gl.enableVertexAttribArray(at);
      gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      for (const [unit, name] of [[1, 'm'], [0, 's']]) {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
        gl.uniform1i(gl.getUniformLocation(p, name), unit);
        for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
      }
    }
    gl.uniform3fv(gl.getUniformLocation(this.program, 'key'), KEYS[key] || KEYS.green);
    gl.uniform1f(gl.getUniformLocation(this.program, 'cut'), KEYS[key] ? 1 : 0);
    let looked = 0;
    const look = () => {
      if (performance.now() - looked < 30) return; // 1秒に30回まで
      looked = performance.now();
      const small = (this.small ??= Object.assign(document.createElement('canvas'), { width: MW, height: MH }).getContext('2d', { willReadFrequently: true }));
      small.drawImage(this.video, 0, 0, MW, MH);
      const back = findBack(small.getImageData(0, 0, MW, MH).data, MW, MH);
      gl.uniform1f(gl.getUniformLocation(this.program, 'cut'), back ? 1 : 0);
      if (!back) return;
      gl.uniform3f(gl.getUniformLocation(this.program, 'key'), ...back.color.map((v) => v / 255));
      gl.activeTexture(gl.TEXTURE1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, MW, MH, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, back.mask);
      gl.activeTexture(gl.TEXTURE0);
    };
    const step = () => {
      if (want !== this.now) return;
      const { videoWidth: w, videoHeight: h } = this.video;
      if (w && h) {
        if (c.width !== w || c.height !== h) Object.assign(c, { width: w, height: h });
        gl.viewport(0, 0, w, h);
        if (auto) look();
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.video);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
      this.video.requestVideoFrameCallback(step);
    };
    step();
  }
}
