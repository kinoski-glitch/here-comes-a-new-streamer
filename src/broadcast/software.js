// 選んでいる配信ソフト(設定 broadcast.software)につなぐ。
// ほかの部分は、どの配信ソフトかを気にせずに、これだけを使う。
import { EventEmitter } from 'node:events';

export class Software extends EventEmitter {
  // list: 配信ソフトとのつなぎ目の一覧。先頭が初期値 / choose: 選んでいる id を返す
  constructor({ list, choose }) {
    super();
    this.list = list;
    this.choose = choose;
    this.started = false;
    this.current = this.pick();
    for (const s of list) {
      for (const ev of ['connected', 'disconnected', 'failed']) s.on(ev, (arg) => s === this.current && this.emit(ev, arg));
    }
  }

  pick() {
    return this.list.find((s) => s.id === this.choose()) || this.list[0];
  }

  get id() {
    return this.current.id;
  }

  get name() {
    return this.current.name;
  }

  get connected() {
    return this.current.connected;
  }

  start() {
    this.started = true;
    this.current.start();
  }

  stop() {
    this.started = false;
    this.current.stop();
  }

  // 選んだものが変わったら、つなぎかえる
  refresh() {
    const next = this.pick();
    if (next === this.current) return;
    if (this.started) this.current.stop(); // 「切れた」の知らせは、変える前のソフトのものとして届く
    this.current = next;
    this.emit('changed');
    if (this.started) next.start();
  }

  // つなぐ番号やパスワードが変わったとき
  reconnect(id) {
    if (!this.started || this.current.id !== id) return;
    this.current.stop();
    this.current.start();
  }

  watch(handlers) {
    return this.current.watch(handlers);
  }

  getScenes() {
    return this.current.getScenes();
  }

  activeScene() {
    return this.current.activeScene();
  }

  setScene(id) {
    return this.current.setScene(id);
  }

  getAudio() {
    return this.current.getAudio();
  }

  setMuted(id, muted) {
    return this.current.setMuted(id, muted);
  }

  // かんたん配信は、つながっていなくても、始めるときに自分で開く
  get opens() {
    return Boolean(this.current.opens);
  }

  // 配信・録画を始める・止める。kind: 'stream' か 'record'
  output(kind, on) {
    return this.current.output(kind, on);
  }

  // 題名を変えられるサイト(送り先でオンのもの)の id
  async titleSites() {
    return (await this.current.titleSites?.()) || [];
  }

  // 配信ソフトが覚えている題名を差しかえる。覚えないソフトでは、何もしない
  async setTitle(site, title, category) {
    await this.current.setTitle?.(site, title, category);
  }

  status() {
    return this.current.status();
  }

  recordDir() {
    return this.current.recordDir();
  }
}
