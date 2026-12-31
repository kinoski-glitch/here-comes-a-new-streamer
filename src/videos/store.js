// 動画の投稿と整理の覚え書き。data/videos.json
import fs from 'node:fs';
import path from 'node:path';

// 同じファイルでも、書き方(/ と \、大文字と小文字)がちがうことがある
const same = (a, b) => path.normalize(a).toLowerCase() === path.normalize(b).toLowerCase();

export class VideoStore {
  // file が null なら、ファイルに残さず覚えておくだけ
  constructor(file) {
    this.file = file;
    // recordings: このツールが動いているあいだに録画したファイル / uploads: 投稿の記録(新しいものが後ろ)/ keep: 「残す」の印を付けた録画
    // posted: 使う人が「自分で投稿した」と印を付けた動画
    // edits: 待ち時間を切って作った動画 / making: 作りかけを置いているフォルダ
    this.data = { recordings: [], uploads: [], keep: [], posted: [], edits: [], making: null };
    if (!file) return;
    try {
      this.data = { ...this.data, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
    } catch (err) {
      // 壊れているときに空とみなすと、次に上書きして全部消えるので、止める
      if (err.code !== 'ENOENT') throw new Error(`videos.json が読めません(壊れているかもしれません): ${err.message}`);
    }
  }

  save() {
    if (!this.file) return;
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.data, null, 1));
    fs.renameSync(`${this.file}.tmp`, this.file);
  }

  addRecording(file) {
    if (this.data.recordings.includes(file)) return;
    this.data.recordings.push(file);
    this.save();
  }

  isKept(file) {
    return this.data.keep.some((f) => same(f, file));
  }

  setKeep(file, on) {
    this.data.keep = this.data.keep.filter((f) => !same(f, file));
    if (on) this.data.keep.push(file);
    this.save();
  }

  isPosted(file) {
    return this.data.posted.some((f) => same(f, file));
  }

  setPosted(file, on) {
    this.data.posted = this.data.posted.filter((f) => !same(f, file));
    if (on) this.data.posted.push(file);
    this.save();
  }

  // その録画の、いちばん新しい投稿。取り消したものは残していない
  uploadOf(file) {
    return this.data.uploads.findLast((u) => u.file === file) || null;
  }
}
