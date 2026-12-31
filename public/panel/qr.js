// QR コードを作る(外のライブラリなし)。文字をそのまま入れる形・誤り訂正 M・大きさ 1〜6(106 バイトまで。リンクには十分)
const ECC = [0, 10, 16, 26, 18, 24, 16]; // 1つの組に付ける、訂正用のバイト数
const BLOCKS = [0, 1, 1, 1, 2, 2, 4]; // 組の数
const MASKS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

// データを入れられるます目の数(位置合わせの模様などを除く)
const room = (v) => (16 * v + 128) * v + 64 - (v > 1 ? 25 : 0);
const totalBytes = (v) => Math.floor(room(v) / 8);
const dataBytes = (v) => totalBytes(v) - ECC[v] * BLOCKS[v];

function mul(a, b) {
  let z = 0;
  for (let i = 7; i >= 0; i--) z = (z << 1) ^ ((z >>> 7) * 0x11d) ^ (((b >>> i) & 1) * a);
  return z;
}
function divisor(n) {
  const out = new Array(n).fill(0);
  out[n - 1] = 1;
  for (let i = 0, root = 1; i < n; i++, root = mul(root, 2)) {
    for (let j = 0; j < n; j++) out[j] = mul(out[j], root) ^ (out[j + 1] ?? 0);
  }
  return out;
}
function remainder(data, div) {
  const out = div.map(() => 0);
  for (const b of data) {
    const f = b ^ out.shift();
    out.push(0);
    div.forEach((d, i) => (out[i] ^= mul(d, f)));
  }
  return out;
}

function codewords(bytes, v) {
  const bits = [];
  const put = (value, n) => {
    for (let i = n - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  put(4, 4);
  put(bytes.length, 8);
  for (const b of bytes) put(b, 8);
  const size = dataBytes(v) * 8;
  put(0, Math.min(4, size - bits.length));
  put(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < size; pad ^= 0xec ^ 0x11) put(pad, 8);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(Number.parseInt(bits.slice(i, i + 8).join(''), 2));

  // 組に分けて、訂正用のバイトを付け、1つずつ交互に並べる
  const short = Math.floor(data.length / BLOCKS[v]);
  const shorts = BLOCKS[v] - (data.length % BLOCKS[v]);
  const div = divisor(ECC[v]);
  const blocks = [];
  for (let i = 0, at = 0; i < BLOCKS[v]; i++) {
    const part = data.slice(at, (at += short + (i < shorts ? 0 : 1)));
    blocks.push({ part, ecc: remainder(part, div) });
  }
  const out = [];
  for (let i = 0; i <= short; i++) for (const b of blocks) if (i < b.part.length) out.push(b.part[i]);
  for (let i = 0; i < ECC[v]; i++) for (const b of blocks) out.push(b.ecc[i]);
  return out;
}

// 読み取りにくさの点数。小さいほどよい
function penalty(m) {
  const n = m.length;
  let score = 0;
  let dark = 0;
  const line = (get) => {
    let run = 0;
    let bits = '';
    for (let i = 0; i < n; i++) {
      const c = get(i);
      bits += c ? 1 : 0;
      run = i && c === get(i - 1) ? run + 1 : 1;
      if (run === 5) score += 3;
      else if (run > 5) score += 1;
    }
    bits = `0000${bits}0000`;
    for (let i = 0; i + 11 <= bits.length; i++) if (['10111010000', '00001011101'].includes(bits.slice(i, i + 11))) score += 40;
  };
  for (let k = 0; k < n; k++) {
    line((i) => m[k][i]);
    line((i) => m[i][k]);
    for (let i = 0; i < n; i++) {
      dark += m[k][i] ? 1 : 0;
      if (k && i && m[k][i] === m[k - 1][i] && m[k][i] === m[k][i - 1] && m[k][i] === m[k - 1][i - 1]) score += 3;
    }
  }
  return score + Math.floor(Math.abs((dark * 20) / (n * n) - 10)) * 10;
}

// 黒います目が true の、行の並び
export function qrMatrix(text) {
  const bytes = [...new TextEncoder().encode(text)];
  let v = 1;
  while (v <= 6 && bytes.length + 2 > dataBytes(v)) v++;
  if (v > 6) throw new Error('長すぎて QR コードにできません');
  const n = v * 4 + 17;
  const m = Array.from({ length: n }, () => new Array(n).fill(false));
  const fixed = Array.from({ length: n }, () => new Array(n).fill(false));
  const set = (x, y, on) => {
    m[y][x] = Boolean(on);
    fixed[y][x] = true;
  };

  for (let i = 0; i < n; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  for (const [cx, cy] of [[3, 3], [n - 4, 3], [3, n - 4]]) {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const d = Math.max(Math.abs(dx), Math.abs(dy));
      if (cx + dx >= 0 && cx + dx < n && cy + dy >= 0 && cy + dy < n) set(cx + dx, cy + dy, d !== 2 && d !== 4);
    }
  }
  if (v > 1) for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(n - 7 + dx, n - 7 + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);

  const format = (mask) => {
    let rem = mask; // 誤り訂正 M は 00
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const bits = ((mask << 10) | rem) ^ 0x5412;
    const bit = (i) => (bits >>> i) & 1;
    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6));
    set(8, 8, bit(7));
    set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(n - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, n - 15 + i, bit(i));
    set(8, n - 8, true);
  };
  format(0);

  // 右下から2列ずつ、上下に折り返しながら入れる
  const all = codewords(bytes, v);
  let i = 0;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let k = 0; k < n; k++) for (let j = 0; j < 2; j++) {
      const x = right - j;
      const y = ((right + 1) & 2) === 0 ? n - 1 - k : k;
      if (fixed[y][x]) continue;
      if (i < all.length * 8) m[y][x] = Boolean((all[i >>> 3] >>> (7 - (i & 7))) & 1);
      i++;
    }
  }

  const flip = (mask) => {
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (!fixed[y][x] && MASKS[mask](x, y)) m[y][x] = !m[y][x];
  };
  let best = 0;
  let low = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    flip(mask);
    format(mask);
    const p = penalty(m);
    if (p < low) [best, low] = [mask, p];
    flip(mask);
  }
  flip(best);
  format(best);
  return m;
}

// 画面に出す形(白地に黒。まわりに4ます分の余白が要る)
export function qrSvg(text, label) {
  const m = qrMatrix(text);
  const size = m.length + 8;
  const make = (name, props) => {
    const e = document.createElementNS('http://www.w3.org/2000/svg', name);
    for (const [k, v] of Object.entries(props)) e.setAttribute(k, v);
    return e;
  };
  const svg = make('svg', { viewBox: `0 0 ${size} ${size}`, role: 'img', 'aria-label': label, 'shape-rendering': 'crispEdges' });
  const d = m.flatMap((line, y) => line.map((on, x) => (on ? `M${x + 4} ${y + 4}h1v1h-1z` : ''))).join('');
  svg.append(make('rect', { width: size, height: size, fill: '#fff' }), make('path', { d, fill: '#000' }));
  return svg;
}
