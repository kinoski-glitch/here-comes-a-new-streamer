// SF6 が動いているあいだ、画面から MR・勝敗・キャラを読んで、設定の mr と試合の記録に入れる。
import { detectGame, recentProcesses } from '../detect.js';
import { startCapture } from './capture.js';
import { Ocr } from './ocr.js';
import { readResult, readHud } from './look.js';
import { hasPoints, readWinner } from './score.js';
import { MrTracker } from './tracker.js';
import { RoundCounter, readFight } from './rounds.js';
import { VsReader } from './vs.js';
import { readFighter } from './hud.js';
import { readTitle } from './title.js';
import { BOX, whiteness } from './image.js';
import { Pairing } from './pairing.js';
import { dayOf } from '../matches.js';
import { createLogger } from '../../util/log.js';

const log = createLogger('MR');
const EXE = 'StreetFighter6.exe';

// 種類ごとの勝敗を入れる、設定の名前の頭。ほかはぜんぶ other
const PLACE = { casual: 'casual', battlehub: 'hub', room: 'room' };
const WORD = { casual: 'カジュアルマッチ', battlehub: 'バトルハブ', room: 'カスタムルーム' };

const TIMING = {
  checkMs: 10000, // SF6 が動いているかを調べる間隔
  retryMs: 30000, // 撮れなかったとき、次に試すまで
  hudEveryMs: 1000, // 試合中の MR を読む間隔(リザルト画面は毎回見る)
  fightMs: 4000, // 試合中の MR が見えてからこの間は、VS の画面を探さない
  noFrameMs: 15000, // これだけ1枚も届かなければ知らせる
  nameTries: 10, // 1試合の中で、名前を読んでみる回数の上限
};

export class MrReader {
  constructor({ config, bus, matches = null, findGame = () => detectGame([], recentProcesses), capture = startCapture, makeOcr = () => new Ocr(), timing = {}, now = Date.now }) {
    Object.assign(this, { config, bus, matches, findGame, captureImpl: capture, makeOcr, now });
    this.timing = { ...TIMING, ...timing };
    this.timer = null;
    this.job = null; // 撮っているあいだの { capture, ocr, mode }
    this.tickRunning = false;
    this.retryAt = 0;
    this.misses = 0; // 続けて、SF6 が見つからなかった回数
    this.lastHud = 0;
    this.lastFight = -Infinity;
    this.lastFrame = 0;
    this.vs = new VsReader();
    this.pairing = new Pairing();
    this.me = null; // 見始めてから読めた、自分のキャラ
    this.names = { mr: null, layers: [], tries: 0 }; // 今の試合の、名前の読みかけ
    this.lastMatch = null;
    this.tracker = new MrTracker({ current: () => this.config.settings.mr.current ?? null, onChange: (e) => this.apply(e) });
    this.rounds = new RoundCounter({ onMatch: (e) => this.addOther(e) }); // ランクマッチ以外の対人戦
  }

  start() {
    this.timer = setInterval(() => this.tick(), this.timing.checkMs);
    this.timer.unref?.();
    this.tick();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    this.end('off', '');
  }

  // 設定(オン・オフ、撮り方)が変わったとき
  settingsChanged() {
    const { auto, capture } = this.config.settings.mr;
    if (this.job && auto && this.job.mode === capture) return;
    this.retryAt = 0;
    if (this.job) this.end('off', '');
    if (this.timer) this.tick();
  }

  show(status, detail) {
    const now = this.bus.state.mrReader;
    if (now.status !== status || now.detail !== detail) this.bus.setState({ mrReader: { status, detail } });
  }

  async tick() {
    if (this.tickRunning) return;
    this.tickRunning = true;
    try {
      if (!this.config.settings.mr.auto) return this.end('off', '自動の読み取りは切ってあります');
      const game = await this.findGame().catch(() => undefined); // undefined: 一覧が読めなかった
      if (!this.timer) return;
      if (game?.exe !== EXE) return this.missed(game === undefined);
      this.misses = 0;
      if (!this.job && this.now() >= this.retryAt) await this.begin();
      else if (this.job && this.now() - this.lastFrame > this.timing.noFrameMs) this.show('error', '画面が届きません。SF6 を最小化していないか確かめてください');
    } finally {
      this.tickRunning = false;
    }
  }

  // SF6 が見つからない。読みこみの重いときは一覧が読めないことがあるので、撮れているあいだは、やめない
  missed(unknown) {
    if (!unknown) this.misses += 1;
    const seen = this.job?.capture && this.job.mode !== 'screen' && this.now() - this.lastFrame <= this.timing.noFrameMs; // SF6 の窓だけを撮っていて、絵が届いている
    if (this.job && (unknown || seen || this.misses < 2)) return;
    this.end('wait', 'SF6 が動くと始まります');
  }

  async begin() {
    const job = { ocr: this.makeOcr(), mode: this.config.settings.mr.capture, capture: null };
    this.job = job;
    try {
      await job.ocr.open();
    } catch (err) {
      if (this.job === job) this.failed(err.message);
      return;
    }
    if (this.job !== job) return job.ocr.close(); // 待っているあいだに切られた
    this.tracker.reset();
    this.rounds.reset();
    this.vs.reset();
    this.pairing.reset();
    this.names = { mr: null, layers: [], tries: 0 };
    this.lastMatch = null;
    this.me = null;
    this.lastFrame = this.now();
    this.show('starting', 'SF6 の画面を見始めました');
    job.capture = this.captureImpl({
      mode: job.mode,
      ffmpeg: this.config.settings.analysis.ffmpegPath || 'ffmpeg',
      onFrame: (frame) => this.look(frame, job),
      onEnd: (reason) => this.job === job && this.failed(reason),
    });
    log.info('SF6 の画面から MR を読み始めました');
  }

  failed(reason) {
    log.warn('MR を画面から読めません', reason);
    this.end('error', reason);
    this.retryAt = this.now() + this.timing.retryMs;
  }

  end(status, detail) {
    const job = this.job;
    this.job = null;
    if (job) this.rounds.flush(); // 終わったばかりの試合を数える
    job?.capture?.stop();
    job?.ocr.close();
    this.show(status, detail);
  }

  async look(frame, job) {
    if (this.job !== job) return;
    const t = this.now();
    this.lastFrame = t;
    this.show('ok', '読み取り中');
    try {
      const row = readFight(frame);
      this.seeRound(row, t);
      const title = readTitle(frame); // 背景の模様で row が出ることがあるので、いつも見る
      if (this.rounds.seeTitle(title, t)) log.info(`試合の種類の画面: ${WORD[title] || (title === 'ranked' ? 'ランクマッチ' : '知らない種類')}`);
      const r = await readResult(frame, job.ocr);
      if (this.job !== job) return;
      const winner = row ? null : await readWinner(frame, job.ocr);
      if (winner) this.rounds.seeScore({ winner: winner === 'left' ? 0 : 1, points: r !== null || (await hasPoints(frame, job.ocr)) }, t);
      if (this.job !== job) return;
      if (r) {
        if (r.sign !== null) this.seeSide(r.side); // 増減まで出ているときだけ、側も信じる
        return this.tracker.seeResult(r.mr, r.sign, t);
      }
      if (t - this.lastHud >= this.timing.hudEveryMs) {
        this.lastHud = t;
        const h = await readHud(frame, job.ocr);
        if (this.job !== job) return;
        if (h) return this.seeFight(h, t) && (await this.readNames(h.mr, frame, job));
      }
      if (t - this.lastFight < this.timing.fightMs) return;
      const pair = await this.vs.look(frame, job.ocr, t);
      if (pair && this.job === job) this.seeVs(pair);
    } catch (err) {
      if (this.job === job) this.failed(err.message);
    }
  }

  seeRound(row, t) {
    this.rounds.see(row, t);
    if (row?.line) this.inFight(t);
  }

  // 試合中は VS の画面を探さない。VS の画面のすぐあとに試合が始まったら、そこまでに読めた組を使う
  inFight(t) {
    this.lastFight = t;
    const pair = this.vs.finish();
    if (pair) this.seeVs(pair);
  }

  seeVs(pair) {
    this.pairing.seeVs(pair);
    log.info(`VS の画面: ${pair.left || '不明'} 対 ${pair.right || '不明'}`);
  }

  seeFight({ side, mr }, t) {
    this.inFight(t);
    this.rounds.seeMr(mr, t);
    this.seeSide(side);
    const sure = this.tracker.seeHud(mr, t);
    if (sure) this.pairing.begin();
    return sure;
  }

  // 試合中の画面から、両方の名前を読む。両方読めたら、その試合ではもう読まない
  async readNames(mr, frame, job) {
    if (this.names.mr !== mr) this.names = { mr, layers: [], tries: 0 };
    const n = this.names;
    if (n.tries >= this.timing.nameTries) return;
    n.layers = [...n.layers, ['left', 'right'].map((side) => whiteness(frame, BOX.fighter[side]))].slice(-4);
    if (n.layers.length < 3) return;
    n.tries++;
    const [left, right] = [await readFighter(n.layers.map((l) => l[0]), 'left', job.ocr), await readFighter(n.layers.map((l) => l[1]), 'right', job.ocr)];
    if (!left || !right || this.job !== job || this.names !== n) return;
    n.tries = Infinity;
    this.pairing.seeNames({ left, right });
  }

  seeSide(side) {
    const me = this.pairing.seeSide(side);
    if (!me || me === this.me) return;
    if (this.me) this.tracker.swap();
    this.me = me;
    if (this.config.settings.mr.character !== me) this.config.update({ mr: { character: me } });
  }

  record({ outcome, mr, mrBefore, from }) {
    const { me, opp, side } = this.pairing.finish(outcome, from, this.me);
    try {
      this.lastMatch = this.matches?.add({ outcome, mr, mrBefore, me, opp, side, from, time: new Date(this.now()) });
    } catch (err) {
      log.warn('試合の記録を残せませんでした', err.message);
    }
  }

  // 前の試合の MR を、次の試合の画面で見えた値に直す
  fixLast(mr) {
    const m = this.lastMatch;
    if (!m || m.mr !== this.config.settings.mr.current) return;
    try {
      this.lastMatch = this.matches.edit(dayOf(m.time), m.id, { mr }, { byHand: false });
    } catch (err) {
      log.warn('前の試合の MR を直せませんでした', err.message);
    }
  }

  // ランクマッチ以外の対人戦を1つ数えた。MR の記録やグラフには入れない
  addOther({ outcome, kind = null }) {
    const place = PLACE[kind] || 'other';
    const key = `${place}${outcome === 'win' ? 'Wins' : 'Losses'}`;
    this.config.update({ mr: { [key]: (this.config.settings.mr[key] || 0) + 1, lastKind: place } });
    this.bus.setState({ mrReader: { last: { mr: null, outcome, kind: PLACE[kind] ? kind : 'other', from: 'rounds', time: new Date(this.now()).toISOString() } } });
    log.info(`${WORD[kind] || 'ランクマッチ以外の対人戦'}: ${outcome === 'win' ? '勝ち' : '負け'}`);
  }

  apply({ mr, outcome, restart, first, from, fix }) {
    if (fix) this.fixLast(mr);
    if (outcome) this.rounds.ranked(from);
    const was = this.config.settings.mr;
    const next = { current: mr };
    // キャラを替えたときと、まだ1試合もしていないのに値がちがうとき(前の日の値など)は、増減をこの値から数え直す
    const fresh = first && !was.wins && !was.losses;
    if (was.start === null || was.start === undefined || restart || (was.current !== mr && fresh)) next.start = mr;
    if (outcome) next.lastKind = 'ranked';
    if (outcome === 'win') next.wins = (was.wins || 0) + 1;
    if (outcome === 'lose') next.losses = (was.losses || 0) + 1;
    this.config.update({ mr: next });
    if (outcome) this.record({ outcome, mr, mrBefore: first || restart ? null : was.current, from });
    const word = outcome === 'win' ? '勝ち' : outcome === 'lose' ? '負け' : '基準の値';
    this.bus.setState({ mrReader: { last: { mr, outcome, from, time: new Date(this.now()).toISOString() } } });
    log.info(`MR ${mr}(${word}${from === 'hud' && outcome ? '。リザルト画面が飛ばされたので、次の試合の MR から' : ''})`);
  }
}
