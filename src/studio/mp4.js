// 録画を MP4 に書く。
// 書いている途中は、数秒ごとの小さなかたまりで書く(途中で電源が切れても、そこまでは見られる)。
// 終わるときに、全体の目次をうしろに足して、ふつうの MP4 にする。
import fs from 'node:fs';

const SCALE = 1000000; // 時刻は 100 万分の 1 秒で書く
const u8 = (...v) => Buffer.from(v);
const u16 = (v) => Buffer.from([v >> 8, v & 255]);
const u32 = (...list) => words(list);
// 長い一覧用。1時間の録画には20万以上のコマがあり、u32(...list) では渡しきれない
const words = (list) => {
  const b = Buffer.alloc(list.length * 4);
  list.forEach((v, i) => b.writeUInt32BE(v >>> 0, i * 4));
  return b;
};
const u64 = (v) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(Math.max(0, Math.round(v))));
  return b;
};
const zero = (n) => Buffer.alloc(n);
export function box(type, ...parts) {
  const body = Buffer.concat(parts);
  return Buffer.concat([u32(body.length + 8), Buffer.from(type, 'latin1'), body]);
}
const full = (type, version, flags, ...parts) => box(type, u8(version, flags >> 16, (flags >> 8) & 255, flags & 255), ...parts);
const MATRIX = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);

function esds(asc) {
  const d = (tag, body) => Buffer.concat([u8(tag, body.length), body]);
  const dec = Buffer.concat([u8(0x40, 0x15, 0, 0, 0), u32(160000, 160000), d(5, asc)]);
  return full('esds', 0, 0, d(3, Buffer.concat([u16(2), u8(0), d(4, dec), d(6, u8(2))])));
}

function entry(track) {
  if (track.kind === 'v') {
    const name = zero(32);
    return box('avc1', zero(6), u16(1), zero(16), u16(track.width), u16(track.height), u32(0x480000, 0x480000), zero(4), u16(1), name, u16(24), u16(0xffff), box('avcC', track.avcC));
  }
  return box('mp4a', zero(6), u16(1), zero(8), u16(2), u16(16), zero(4), u32(48000 * 65536), esds(track.asc));
}

function runs(list, same = (a, b) => a === b) {
  const out = [];
  for (const v of list) {
    const last = out.at(-1);
    if (last && same(last[1], v)) last[0] += 1;
    else out.push([1, v]);
  }
  return out;
}

function tables(track) {
  const s = track.samples;
  const deltas = runs(s.map((x) => x.duration));
  const keys = s.flatMap((x, i) => (x.key ? [i + 1] : []));
  // かたまりごとに、何個入っているか
  const chunks = [];
  for (const x of s) {
    const last = chunks.at(-1);
    if (last && last.end === x.offset) {
      last.count += 1;
      last.end += x.size;
    } else chunks.push({ offset: x.offset, end: x.offset + x.size, count: 1 });
  }
  const per = [];
  chunks.forEach((c, i) => {
    if (per.at(-1)?.[1] !== c.count) per.push([i + 1, c.count]);
  });
  return [
    full('stts', 0, 0, u32(deltas.length), words(deltas.flat())),
    ...(track.kind === 'v' ? [full('stss', 0, 0, u32(keys.length), words(keys))] : []),
    full('stsc', 0, 0, u32(per.length), words(per.flatMap(([i, n]) => [i, n, 1]))),
    full('stsz', 0, 0, u32(0, s.length), words(s.map((x) => x.size))),
    full('co64', 0, 0, u32(chunks.length), Buffer.concat(chunks.map((c) => u64(c.offset)))),
  ];
}

// done: 終わったあとの目次か(false なら、書き始めの空の目次)
export function moov(tracks, done) {
  const length = (t) => (done ? t.samples.reduce((n, x) => n + x.duration, 0) : 0);
  const total = Math.max(0, ...tracks.map((t) => (done ? (t.samples[0]?.ts || 0) + length(t) : 0)));
  const traks = tracks.map((t, i) => {
    const v = t.kind === 'v';
    const d = length(t);
    const from = done ? t.samples[0]?.ts || 0 : 0;
    const elst = from > 0 ? [box('edts', full('elst', 1, 0, u32(2), u64((from * 1000) / SCALE), Buffer.alloc(8, 255), u32(0x10000), u64((d * 1000) / SCALE), u64(0), u32(0x10000)))] : [];
    const empty = [full('stts', 0, 0, u32(0)), full('stsc', 0, 0, u32(0)), full('stsz', 0, 0, u32(0, 0)), full('stco', 0, 0, u32(0))];
    const minf = box('minf',
      v ? full('vmhd', 0, 1, zero(8)) : full('smhd', 0, 0, zero(4)),
      box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1))),
      box('stbl', full('stsd', 0, 0, u32(1), entry(t)), ...(done ? tables(t) : empty)));
    const mdia = box('mdia',
      full('mdhd', 1, 0, u64(0), u64(0), u32(SCALE), u64(d), u16(0x55c4), zero(2)),
      full('hdlr', 0, 0, zero(4), Buffer.from(v ? 'vide' : 'soun'), zero(13)),
      minf);
    const tkhd = full('tkhd', 1, 3, u64(0), u64(0), u32(i + 1, 0), u64(((from + d) * 1000) / SCALE), zero(8), u16(0), u16(0), u16(v ? 0 : 0x100), zero(2), MATRIX, u32(v ? t.width * 65536 : 0, v ? t.height * 65536 : 0));
    return box('trak', tkhd, ...elst, mdia);
  });
  const mvhd = full('mvhd', 1, 0, u64(0), u64(0), u32(1000), u64((total * 1000) / SCALE), u32(0x10000), u16(0x100), zero(10), MATRIX, zero(24), u32(tracks.length + 1));
  const mvex = done ? [] : [box('mvex', ...tracks.map((_, i) => full('trex', 0, 0, u32(i + 1, 1, 0, 0, 0))))];
  return box('moov', mvhd, ...traks, ...mvex);
}

const FIRST = box('ftyp', Buffer.from('isom'), u32(0x200), Buffer.from('isomiso6mp41'));

// このツールが書いた録画か。先頭の形で見分ける
export function isOwnRecording(file) {
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    const b = Buffer.alloc(FIRST.length + 8);
    if (fs.readSync(fd, b, 0, b.length, 0) < b.length || !b.subarray(0, FIRST.length).equals(FIRST)) return false;
    return ['free', 'mdat'].includes(b.toString('latin1', FIRST.length + 4));
  } catch {
    return false;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

export class Mp4Writer {
  // video: { width, height, avcC } / asc: 音の設定
  constructor(file, { width, height, avcC, asc }) {
    this.file = file;
    this.tracks = [{ kind: 'v', width, height, avcC, samples: [], wait: [] }];
    if (asc) this.tracks.push({ kind: 'a', asc, samples: [], wait: [] });
    this.fd = fs.openSync(file, 'wx');
    this.at = 0;
    this.seq = 0;
    this.base = null;
    this.put(FIRST);
    this.holder = this.at; // 終わるときに、ここから最後までを「中身」に変える
    this.put(box('free', zero(8)));
    this.put(moov(this.tracks, false));
  }

  put(b) {
    let done = 0;
    while (done < b.length) done += fs.writeSync(this.fd, b, done, b.length - done, this.at + done);
    this.at += b.length;
  }

  get seconds() {
    const s = this.tracks[0].wait.at(-1) || this.tracks[0].samples.at(-1);
    return s ? s.ts / SCALE : 0;
  }

  write({ kind, key, ts, data }) {
    const t = this.tracks.find((x) => x.kind === kind);
    if (!t) return;
    if (this.base === null) {
      if (kind !== 'v' || !key) return;
      this.base = ts;
    }
    const at = Math.round(ts - this.base);
    if (at < 0) return;
    const last = t.wait.at(-1);
    if (last && at <= last.ts) return;
    if (kind === 'v' && key && t.wait.length) this.flush(at);
    t.wait.push({ ts: at, key: Boolean(key), data });
  }

  // たまっている分を1かたまりとして書く。next: 次の映像の時刻
  flush(next) {
    this.seq += 1;
    const parts = [];
    for (const t of this.tracks) {
      // 音は、最後の1つの長さが次が来るまで決まらないので、次のかたまりに回す
      const take = next !== undefined && t.kind === 'a' ? t.wait.slice(0, -1) : t.wait;
      const rest = t.wait.slice(take.length);
      const usual = t.kind === 'a' ? 21333 : 16667;
      take.forEach((s, i) => {
        const after = take[i + 1]?.ts ?? rest[0]?.ts ?? (t.kind === 'v' ? next : undefined);
        s.duration = after === undefined ? t.samples.at(-1)?.duration || usual : after - s.ts;
      });
      t.wait = rest;
      if (take.length) parts.push({ t, take });
    }
    if (!parts.length) return;
    const head = (offsets) => box('moof', full('mfhd', 0, 0, u32(this.seq)), ...parts.map(({ t, take }, i) =>
      box('traf',
        full('tfhd', 0, 0x20000, u32(this.tracks.indexOf(t) + 1)),
        full('tfdt', 1, 0, u64(take[0].ts)),
        full('trun', 0, 0x701, u32(take.length, offsets[i]), words(take.flatMap((s) => [s.duration, s.data.length, t.kind === 'a' || s.key ? 0x02000000 : 0x01010000]))))));
    const size = head(parts.map(() => 0)).length;
    const body = Buffer.concat(parts.flatMap(({ take }) => take.map((s) => s.data)));
    let at = size + 8;
    const offsets = parts.map(({ take }) => {
      const here = at;
      for (const s of take) at += s.data.length;
      return here;
    });
    const start = this.at;
    this.put(head(offsets));
    this.put(Buffer.concat([u32(body.length + 8), Buffer.from('mdat')]));
    this.put(body);
    parts.forEach(({ t, take }, i) => {
      let offset = start + offsets[i];
      for (const s of take) {
        t.samples.push({ ts: s.ts, key: s.key, duration: s.duration, size: s.data.length, offset });
        offset += s.data.length;
      }
    });
  }

  // 仕上げに失敗しても(ディスクがいっぱいなど)、書けた所までは見られるので、ファイルの場所を返す。わけは error に残す
  close() {
    if (this.fd === null) return null;
    let end = this.at;
    try {
      this.flush();
      end = this.at;
      if (this.tracks[0].samples.length) {
        this.put(moov(this.tracks.filter((t) => t.samples.length), true));
        const head = Buffer.concat([u32(1), Buffer.from('mdat'), u64(end - this.holder)]);
        fs.writeSync(this.fd, head, 0, 16, this.holder);
      }
    } catch (err) {
      this.error = err;
      try {
        fs.ftruncateSync(this.fd, end); // 書きかけの目次を残さない
      } catch {
        // 切れなくても、前の分は見られる
      }
    }
    fs.closeSync(this.fd);
    this.fd = null;
    const empty = !this.tracks[0].samples.length;
    if (empty) fs.rmSync(this.file, { force: true });
    return empty ? null : this.file;
  }
}
