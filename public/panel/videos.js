// 「動画の投稿・片づけ」の画面: 録画を YouTube に投稿する、用が済んだ動画を片づける
import { on, store, api, act, el, $, $$, toast, confirmBox, formatDateTime, formatBytes, formatDuration, debounce, copyText } from './core.js';
import { go, refold } from './nav.js';

let view = null;
let drafted = ''; // 下書きを作ったときの録画
let touched = false; // 題名か説明を、使う人が直したか
let wanted = ''; // ほかの画面から「この録画を投稿する」と頼まれたもの
let handOpen = false; // ログインしている人が「自分で投稿する」も開いたか

// 投稿の画面を、その録画を選んだ形で開く
export function openUpload(file) {
  wanted = file || '';
  go('videos', 'upload');
}

const PRIVACY = { unlisted: '限定公開', private: '非公開', public: '公開' };
const PRIVACY_WORD = { unlisted: 'URL を知っている人だけが見られます', private: '自分だけが見られます', public: 'だれでも見られます。登録者に通知が届くことがあります' };
const isYouTube = (url) => /^https:\/\/youtu\.be\/[\w-]+$/.test(url || '');
const visible = () => !$('#tab-videos').hidden;

// 投稿の様子。[印の種類, 言葉]。印(● ○ ▲ ◇)は CSS が付ける
function uploadState(u, posted) {
  if (!u) return posted ? ['ok', '自分で投稿した印あり'] : ['off', 'まだ'];
  if (u.state !== 'done') return ['waiting', '送っている途中'];
  const how = PRIVACY[u.check?.privacy || u.privacy];
  return {
    ok: ['ok', `投稿ずみ(${how})`],
    processing: ['waiting', 'YouTube が処理中'],
    failed: ['error', `失敗(${u.check?.reason})`],
    missing: ['error', 'YouTube に見つかりません'],
  }[u.check?.state] || ['off', 'わからない'];
}

// ---- 投稿 ----
const all = () => [...view.edits, ...view.recordings];
const selected = () => view && all().find((r) => r.file === $('#videoSelect').value);
const long = (sec) => formatDuration(Math.round(sec) * 1000);

function drawSelect() {
  const sel = $('#videoSelect');
  const keep = sel.value;
  const option = (r) => el('option', { value: r.file, text: `${formatDateTime(r.startedAt)}  ${formatBytes(r.size)}${r.length ? `・${long(r.length)}` : ''}${r.matches === null ? '' : `・${r.matches}試合`}${r.upload?.state === 'done' || r.posted ? '(投稿ずみ)' : ''}` });
  sel.replaceChildren(
    ...(view.edits.length ? [el('optgroup', { label: '待ち時間を切った動画' }, ...view.edits.map(option))] : []),
    ...(view.recordings.length ? [el('optgroup', { label: '録画そのまま' }, ...view.recordings.map(option))] : []));
  if (!all().length) sel.append(el('option', { value: '', text: '録画がまだありません' }));
  const want = [wanted, keep].find((f) => f && all().some((r) => r.file === f));
  if (want) sel.value = want;
  wanted = '';
}

async function draft({ force = false } = {}) {
  const file = $('#videoSelect').value;
  if (!file || (file === drafted && !force)) return;
  if (force && touched && !(await confirmBox('題名と説明を作り直します。直した文は消えます。', '作り直す'))) return;
  try {
    const d = await api(`/api/videos/draft?file=${encodeURIComponent(file)}&results=${$('#videoResults').checked ? 1 : 0}`);
    if (file !== $('#videoSelect').value) return; // 待っているあいだに選び直した
    $('#videoTitle').value = d.title;
    $('#videoText').value = d.description;
    drafted = file;
    touched = false;
    $('#videoDraftNote').textContent = !store.settings.guide.sf6 && !d.chapters ? '' : !d.read
      ? '▲ この録画はまだ試合に分けていないので、頭出しがありません。先に「録画の分析」の「試合を読むだけ」(無料)を押すと付きます。'
      : d.chapters ? `試合の頭出しを ${d.chapters} 個入れました。YouTube で、見たい試合に飛べます。` : '試合が少ないので、頭出しはありません(YouTube の決まりで3つ以上要ります)。';
    count();
  } catch (err) {
    toast(err.message, 'error');
  }
}

function count() {
  const [t, d] = [[...$('#videoTitle').value].length, [...$('#videoText').value].length];
  const c = $('#videoCounter');
  c.classList.toggle('over', t > 100 || d > 5000);
  c.textContent = `題名 ${t} / 100・説明 ${d} / 5000${t > 100 || d > 5000 ? ' — 長すぎます' : ''}`;
}

const privacy = () => $$('input[name="videoPrivacy"]').find((r) => r.checked)?.value || 'unlisted';

async function send(button) {
  const r = selected();
  if (!r) return toast('録画を選んでください', 'error');
  const again = r.upload?.state === 'done';
  const how = privacy();
  const ok = await confirmBox(`${again ? '▲ この録画は、もう投稿してあります。もう1本、別の動画として投稿します。\n\n' : ''}「${r.name}」(${formatBytes(r.size)})を、YouTube の「${view.login.channel || '自分のチャンネル'}」に投稿します。

公開のしかた: ${PRIVACY[how]}(${PRIVACY_WORD[how]})
題名: ${$('#videoTitle').value}

録画には、対戦相手の名前や、流れていたチャット・声もそのまま入っています。
子ども向けではない動画として送ります。有料プロモーション: ${$('#videoPromotion').checked ? '含む' : '含まない'}
料金はかかりません。`, `${PRIVACY[how]}で投稿する`);
  if (!ok) return;
  const done = await act(button, () => api('/api/videos/upload', { file: r.file, title: $('#videoTitle').value, description: $('#videoText').value, privacy: how, promotion: $('#videoPromotion').checked, again }), { ok: '投稿を始めました' });
  if (!done) return;
  $$('input[name="videoPrivacy"]').forEach((x) => (x.checked = x.value === 'unlisted')); // 次は、また限定公開から
  $('#videoPromotion').checked = false;
  load();
}

// ---- 自分で投稿する ----
// YouTube の画面は開くだけで、操作はしない。投稿できたかは、使う人に印を付けてもらう
const onThisPc = ['127.0.0.1', 'localhost'].includes(location.hostname);

function showHand() {
  const { ok } = view.login;
  $('#videoHandCard').hidden = Boolean(view.job) || (ok && !handOpen);
  $('#videoHandCard').classList.toggle('later', ok);
  $('#videoAutoNeed').hidden = ok;
  $('#videoAutoForm').hidden = !ok;
  $('#btnHandShow').setAttribute('aria-expanded', String(handOpen));
  $('#btnHandShow').textContent = handOpen ? '自分で投稿する方法を閉じる' : '自分で投稿する方法も見る';
  drawHand();
  refold();
}

function drawHand() {
  const r = selected();
  $('#handName').textContent = r?.name || '録画がまだありません';
  $('#handMkv').hidden = !/\.mkv$/i.test(r?.name || '');
  for (const id of ['#btnHandTitle', '#btnHandText', '#btnHandDone']) $(id).disabled = !r;
  $('#btnHandOpen').disabled = !r || !onThisPc;
  if (!onThisPc) $('#handOpenNote').textContent = '▲ 録画は PC の中にあるので、PC のブラウザでこの画面を開いて押してください。';
  $('#btnHandDone').setAttribute('aria-pressed', String(Boolean(r?.posted)));
  $('#btnHandDone').textContent = r?.posted ? '● 投稿した(印を外す)' : '「投稿した」の印を付ける';
}

function initHand() {
  $('#btnHandOpen').addEventListener('click', (e) => {
    window.open('https://www.youtube.com/upload', '_blank', 'noopener');
    act(e.currentTarget, () => api('/api/videos/open', { file: selected().file }), { ok: 'フォルダを開きました。選ばれている動画を、YouTube の画面に入れてください' });
  });
  $('#btnHandTitle').addEventListener('click', () => copyText($('#videoTitle').value));
  $('#btnHandText').addEventListener('click', () => copyText($('#videoText').value));
  $('#btnHandDone').addEventListener('click', async (e) => {
    const r = selected();
    const ok = await act(e.currentTarget, () => api('/api/videos/posted', { file: r.file, on: !r.posted }), { ok: r.posted ? '印を外しました' : '印を付けました。おつかれさまでした' });
    if (ok) load();
  });
  $('#btnAutoSetup').addEventListener('click', () => go('links', 'youtube'));
  $('#btnHandShow').addEventListener('click', () => {
    handOpen = !handOpen;
    showHand();
  });
}

function leftText(sec) {
  if (sec === null || sec === undefined) return '';
  const min = Math.ceil(sec / 60);
  return min <= 1 ? '・もうすぐ終わります' : `・あと約${min >= 60 ? `${Math.floor(min / 60)}時間` : ''}${min % 60 ? `${min % 60}分` : ''}`;
}

function showJob(job) {
  $('#videoForm').hidden = Boolean(job);
  $('#videoSendCard').hidden = Boolean(job);
  refold();
  $('#videoJob').hidden = !job;
  if (!job) return;
  const word = { sending: job.waiting ? `待っています。${job.waiting}` : job.message || '準備しています', stopped: '止めています', error: `止まりました: ${job.error}` }[job.state];
  const p = $('#videoJobState');
  p.className = `state-text ${{ sending: job.waiting ? 'waiting' : 'ok', stopped: 'off', error: 'error' }[job.state]}`;
  p.textContent = word;
  $('#videoJobName').textContent = `${job.title}(${PRIVACY[job.privacy]}・録画: ${job.name})`;
  $('#videoJob progress').value = job.ratio || 0;
  const speed = job.speed ? `・毎秒 ${(job.speed / 1024 ** 2).toFixed(1)} MB` : '';
  $('#videoJobLeft').textContent = job.total ? `${Math.floor((job.sent / job.total) * 100)}%(${formatBytes(job.sent)} / ${formatBytes(job.total)})${speed}${leftText(job.leftSec)}` : '';
  $('#btnVideoStop').hidden = job.state !== 'sending';
  $('#btnVideoResume').hidden = job.state === 'sending';
}

function drawUploads() {
  $('#videoUploadsBox').hidden = !view.uploads.length;
  refold();
  $('#videoUploads').replaceChildren(...view.uploads.map((u) => {
    const [kind, word] = uploadState(u);
    return el('li', {},
      el('span', { class: 'date', text: formatDateTime(u.doneAt) }),
      ' ', isYouTube(u.url) ? el('a', { href: u.url, target: '_blank', rel: 'noopener noreferrer', text: u.title }) : u.title,
      ' ', el('span', { class: `state-text ${kind}`, text: word }),
      u.kept ? '' : el('span', { class: 'muted', text: '(録画は片づけました)' }));
  }));
}

// ---- 待ち時間を切った動画 ----
let cutFor = ''; // めやすを出した録画

const folderButton = (r) => {
  const b = el('button', { type: 'button', class: 'small', 'aria-label': `${r.name} をフォルダで見る`, text: 'フォルダで見る' });
  b.addEventListener('click', () => act(b, () => api('/api/videos/open', { file: r.file }), { ok: 'このツールの PC で、フォルダを開きました' }));
  return b;
};

function drawCut() {
  const list = view.recordings.filter((r) => r.matches);
  const sel = $('#cutSelect');
  const keep = sel.value;
  sel.replaceChildren(...list.map((r) => el('option', { value: r.file, text: `${formatDateTime(r.startedAt)}  ${r.matches}試合` })));
  if (!list.length) sel.append(el('option', { value: '', text: '試合に分けた録画がまだありません' }));
  if (list.some((r) => r.file === keep)) sel.value = keep;
  $('#cutMadeBox').hidden = !view.edits.length;
  $('#cutMade').replaceChildren(...view.edits.map((e) => {
    const post = el('button', { type: 'button', class: 'small', text: 'この動画を投稿する' });
    post.addEventListener('click', () => {
      $('#videoSelect').value = e.file;
      draft();
      go('videos', 'upload');
    });
    const [kind, word] = uploadState(e.upload, e.posted);
    const shot = el('div', { class: 'cut-check' });
    const look = el('button', { type: 'button', class: 'small', 'aria-label': `${e.name} の、隠した所を見る`, text: '隠した所を見る', hidden: !e.check });
    look.addEventListener('click', () => act(look, async () => {
      if (shot.childElementCount) return void shot.replaceChildren();
      shot.replaceChildren(el('img', { src: await checkUrl(e.file), alt: '相手の名前などを隠した所(上から、試合中・リザルト画面・VS の画面)' }));
    }));
    return el('li', { class: 'shelf-item' },
      el('p', { class: 'cut-name' }, el('strong', { text: e.name }), ` ${long(e.length)}(元は ${long(e.was)})・${formatBytes(e.size)}・${e.matches}試合 `, el('span', { class: `state-text ${kind}`, text: `YouTube: ${word}` })),
      namesLine(e.names),
      el('div', { class: 'btn-row' }, folderButton(e), look, post),
      shot);
  }));
}

const HIDE_PART = { name: '名前', comment: 'コメント・称号', club: 'クラブ名' };
const HIDE_STYLE = { mosaic: 'モザイク', blur: 'ぼかし', black: '黒でぬる' };

// 名前を隠さない選び方のときは、投稿する前に気づけるように書いておく
function showHide() {
  const hide = store.settings?.edit?.hide;
  const p = $('#cutHideNote');
  p.hidden = !hide || hide.name;
  p.textContent = hide?.comment || hide?.club ? '相手の名前が動画に映ります' : '何も隠しません。相手の名前が動画に映ります';
}

// 隠した数。念のため隠した所や、両方隠した所があれば ◇(注意)で知らせる
function namesLine(n) {
  if (!n) return el('p', { class: 'state-text off', text: '相手の名前など: 隠していません' });
  const parts = n.parts || Object.keys(HIDE_PART);
  const warn = [n.guessed ? `リザルト画面を見つけられず、念のため隠した試合が ${n.guessed}` : '', n.vsGuessed ? `VS の画面を見つけられず、念のため試合の前を隠した所が ${n.vsGuessed}` : '', n.unknownSide ? `自分の側がわからず、両方を隠した試合が ${n.unknownSide}` : ''].filter(Boolean);
  const text = `相手の${parts.map((p) => HIDE_PART[p]).join('・')}を隠しました(${HIDE_STYLE[n.style || 'mosaic']}): 試合中 ${n.matches}試合${parts.includes('name') ? `・リザルト画面 ${n.results}回` : ''}・VS の画面 ${n.vs}回${warn.length ? `。${warn.join('。')}。「隠した所を見る」で確かめてください` : ''}`;
  return el('p', { class: `state-text ${warn.length ? 'waiting' : 'ok'}`, text });
}

async function checkUrl(file) {
  const res = await fetch(`/api/videos/edit/check?file=${encodeURIComponent(file)}`, {
    headers: { 'X-Hub-Token': document.querySelector('meta[name="hub-token"]').content },
    cache: 'no-store',
  });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || '絵を読み込めませんでした');
  return URL.createObjectURL(await res.blob());
}

async function cutPlan({ force = false } = {}) {
  const file = $('#cutSelect').value;
  if (!file || (file === cutFor && !force)) return;
  if (file !== cutFor) $('#cutNoVoice').checked = false; // 録画ごとに答えてもらう
  cutFor = file;
  const note = $('#cutNote');
  try {
    const p = await api(`/api/videos/cut?file=${encodeURIComponent(file)}&noVoice=${$('#cutNoVoice').checked ? 1 : 0}`);
    if (file !== $('#cutSelect').value) return;
    const none = p.unknownSec > p.was * 0.95;
    $('#cutNoVoiceRow').hidden = !p.unknownSec;
    $('#btnCut').disabled = p.was - p.length < 1;
    note.textContent = [
      p.was - p.length < 1 ? `いまは、切れる所がありません(${long(p.was)}・${p.matches}試合)。` : `${long(p.was)} → ${long(p.length)}。${p.matches}試合を残します。`,
      p.voiceSec ? `声のある所が ${long(p.voiceSec)} ありました。試合の外にあるものも残します。` : '',
      !p.unknownSec ? (p.voiceSec ? '' : '声のある所は見つかりませんでした。')
        : `▲ ${none ? 'この録画には、声の記録がありません' : `声があったかわからない所が ${long(p.unknownSec)} あります`}${p.noisy ? '(マイクに、いつも大きな音が入っています)' : ''}。${$('#cutNoVoice').checked ? 'わからない所も切ります。' : 'わからない所は切らずに残します。声が入っていないとわかっているときは、下に印を付けてください。'}`,
    ].filter(Boolean).join('\n');
  } catch (err) {
    note.textContent = `▲ ${err.message}`;
    $('#btnCut').disabled = true;
  }
}

function showCut({ job, last }) {
  $('#cutForm').hidden = Boolean(job);
  $('#cutJob').hidden = !job;
  $('#cutError').hidden = Boolean(job) || !last;
  if (last) $('#cutError').textContent = `作れませんでした(${last.name}): ${last.error}`;
  if (!job) return;
  const p = $('#cutJobState');
  p.className = `state-text ${job.waiting ? 'waiting' : 'ok'}`;
  p.textContent = job.waiting ? `待っています。${job.waiting}` : job.message;
  const spent = (Date.now() - job.startedAt) / 1000;
  $('#cutJobName').textContent = `${job.name}・${Math.floor(job.ratio * 100)}%${job.ratio > 0.05 && !job.waiting ? leftText((spent * (1 - job.ratio)) / job.ratio) : ''}`;
  $('#cutJob progress').value = job.ratio;
}

// ---- 片づけ ----
const picked = new Set(); // 「recording:場所」か「scenes:番号」
const keyOf = (kind, id) => `${kind}:${id}`;
const itemOf = (key) => ({ kind: key.slice(0, key.indexOf(':')), id: key.slice(key.indexOf(':') + 1) });

function pickBox(kind, id, label, off) {
  const key = keyOf(kind, id);
  const box = el('input', { type: 'checkbox', 'aria-label': `${label} を選ぶ` });
  box.checked = picked.has(key);
  box.disabled = Boolean(off);
  box.addEventListener('change', () => {
    if (box.checked) picked.add(key);
    else picked.delete(key);
    drawPicked();
  });
  return box;
}

const fact = (kind, word) => el('li', { class: `state-text ${kind}`, text: word });

// ---- 中身を見る ----
let watched = null; // いま見ているもの { kind, id, index, count }

const watchButton = (kind, id, name, off) => {
  const b = el('button', { type: 'button', class: 'small', 'aria-label': `${name} の中身を見る`, text: '▶ 中身を見る', disabled: Boolean(off) });
  b.addEventListener('click', () => act(b, () => watch(kind, id, name)));
  return b;
};

// 見ていたファイルを放す(つかんだままだと、ごみ箱に入れられないことがある)
function letGo() {
  const v = $('#watchVideo');
  v.pause();
  v.removeAttribute('src');
  v.load();
}

async function watch(kind, id, name, index = 0) {
  const r = await api('/api/videos/watch', { kind, id, index });
  watched = { kind, id, name, index, count: r.count || 1 };
  const many = kind === 'scenes';
  $('#watchTitle').textContent = name;
  $('#watchPart').hidden = !many;
  $('#watchPart').textContent = many ? `${index + 1} / ${r.count} 本目　${r.label}` : '';
  for (const b of ['#btnWatchPrev', '#btnWatchNext']) $(b).hidden = !many;
  $('#btnWatchPrev').disabled = index === 0;
  $('#btnWatchNext').disabled = index + 1 >= watched.count;
  $('#watchError').hidden = true;
  const v = $('#watchVideo');
  const dlg = $('#watchDialog');
  if (!dlg.open) {
    const live = Boolean(store.state?.streaming || store.state?.recording);
    v.muted = live;
    $('#watchMuted').hidden = !live;
    dlg.showModal();
  }
  v.src = `/api/videos/play?t=${encodeURIComponent(r.ticket)}`;
  v.play().catch(() => {}); // 自動で始められないときは、再生ボタンを押してもらう
}

function initWatch() {
  const step = (button, by) => act(button, () => watch(watched.kind, watched.id, watched.name, watched.index + by)).then(() => {
    // act はボタンを押せる形に戻すので、端ではもう一度止める
    $('#btnWatchPrev').disabled = watched.index === 0;
    $('#btnWatchNext').disabled = watched.index + 1 >= watched.count;
  });
  $('#btnWatchPrev').addEventListener('click', (e) => step(e.currentTarget, -1));
  $('#btnWatchNext').addEventListener('click', (e) => step(e.currentTarget, 1));
  $('#watchDialog').addEventListener('close', letGo);
  $('#watchVideo').addEventListener('error', () => {
    const p = $('#watchError');
    if (!$('#watchVideo').hasAttribute('src')) return;
    p.textContent = watched.kind === 'recording' ? 'このブラウザでは再生できませんでした。「フォルダで見る」から、ほかのアプリで開いてください' : 'この動画は再生できませんでした';
    p.hidden = false;
  });
}

// 「残す」の印。付いているあいだは、片づけで選べない
function keepRow(r) {
  const button = el('button', { type: 'button', class: 'small', 'aria-label': `${r.name} ${r.keep ? 'の「残す」の印を外す' : 'に「残す」の印を付ける'}`, text: r.keep ? '印を外す' : '「残す」の印を付ける' });
  button.addEventListener('click', async () => {
    const ok = await act(button, () => api('/api/videos/keep', { file: r.file, on: !r.keep }), { ok: r.keep ? '印を外しました。片づけで選べます' : '「残す」の印を付けました' });
    if (ok) load();
  });
  return el('div', { class: 'shelf-keep' }, r.keep ? el('strong', { class: 'keep-tag', text: '■ 残す' }) : null, watchButton('recording', r.file, r.name), button, folderButton(r));
}

function drawShelf() {
  const known = new Set([...view.recordings.map((r) => keyOf('recording', r.file)), ...view.scenes.map((s) => keyOf('scenes', s.id)), ...view.edits.map((e) => keyOf('edit', e.file))]);
  for (const k of picked) if (!known.has(k)) picked.delete(k);
  $('#shelfRecordings').replaceChildren(...view.recordings.map((r) => {
    if (r.using || r.keep) picked.delete(keyOf('recording', r.file));
    const [kind, word] = uploadState(r.upload, r.posted);
    return el('li', { class: 'shelf-item' }, el('label', {},
      pickBox('recording', r.file, r.name, r.using || r.keep),
      el('span', { class: 'shelf-name' }, el('strong', { text: formatDateTime(r.startedAt) }), ` ${r.name}`),
      el('span', { class: 'shelf-size mono', text: formatBytes(r.size) })),
    el('ul', { class: 'shelf-facts' },
      r.using ? fact('waiting', r.using) : null,
      fact(kind, `YouTube: ${word}`),
      fact(r.matches === null ? 'off' : 'ok', r.matches === null ? '試合分け: まだ' : `試合分け: ${r.matches}試合${r.old ? '(前の作り方)' : ''}`),
      fact(r.scenes === null ? 'off' : 'ok', r.scenes === null ? '負けた場面: まだ' : `負けた場面: ${r.scenes}個`),
      r.analyzed ? fact('ok', 'AI の分析: ずみ') : null),
    keepRow(r));
  }));
  if (!view.recordings.length) $('#shelfRecordings').append(el('li', { class: 'muted', text: '録画はありません' }));
  $('#shelfEdits').replaceChildren(...view.edits.map((e) => {
    if (e.using) picked.delete(keyOf('edit', e.file));
    const [kind, word] = uploadState(e.upload, e.posted);
    return el('li', { class: 'shelf-item' }, el('label', {},
      pickBox('edit', e.file, e.name, e.using),
      el('span', { class: 'shelf-name' }, el('strong', { text: formatDateTime(e.startedAt) }), ` ${e.name}`),
      el('span', { class: 'shelf-size mono', text: formatBytes(e.size) })),
    el('ul', { class: 'shelf-facts' }, e.using ? fact('waiting', e.using) : null, fact(kind, `YouTube: ${word}`)),
    el('div', { class: 'shelf-keep' }, watchButton('edit', e.file, e.name)));
  }));
  if (!view.edits.length) $('#shelfEdits').append(el('li', { class: 'muted', text: '作った動画はありません' }));
  $('#shelfScenes').replaceChildren(...view.scenes.map((s) => el('li', { class: 'shelf-item' }, el('label', {},
    pickBox('scenes', s.id, `${s.name} の場面の動画`),
    el('span', { class: 'shelf-name' }, el('strong', { text: formatDateTime(s.startedAt) }), ` ${s.count}場面(動画 ${s.videos}本)`),
    el('span', { class: 'shelf-size mono', text: formatBytes(s.size) })),
  el('div', { class: 'shelf-keep' }, watchButton('scenes', s.id, `${s.name} の場面の動画`)))));
  if (!view.scenes.length) $('#shelfScenes').append(el('li', { class: 'muted', text: '場面の動画はありません' }));
  drawPicked();
}

function drawPicked() {
  const sizes = new Map([...view.recordings.map((r) => [keyOf('recording', r.file), r.size]), ...view.scenes.map((s) => [keyOf('scenes', s.id), s.size]), ...view.edits.map((e) => [keyOf('edit', e.file), e.size])]);
  const total = [...picked].reduce((sum, k) => sum + (sizes.get(k) || 0), 0);
  $('#shelfPicked').textContent = picked.size ? `${picked.size} 件・合わせて ${formatBytes(total)}` : 'まだ選んでいません';
  $('#btnShelfRemove').disabled = !picked.size;
}

// 録画を消す前に、見ておいてほしいこと
function warnings(x) {
  if (x.kind === 'scenes') return [];
  const r = view.recordings.find((v) => v.file === x.id);
  return [
    { none: '▲ YouTube に投稿していません', hand: '▲ 「投稿した」の印はありますが、本当に見られるかは、このツールにはわかりません。先に YouTube で確かめてください', processing: '▲ YouTube の処理がまだ終わっていません', failed: `▲ YouTube への投稿は失敗しています(${x.youtube.reason})`, missing: '▲ 投稿した動画が、YouTube に見つかりません', unknown: '▲ 投稿した動画が YouTube にあるか、確かめられませんでした' }[x.youtube.state],
    r?.matches === null ? '▲ まだ試合に分けていません' : null,
    r?.old ? '▲ 前の作り方で試合に分けたままです。新しい作り方では読み直せなくなります' : null,
  ].filter(Boolean);
}

const lineOf = (x) => [`・${x.name}${x.kind === 'scenes' ? ' の場面の動画' : ''}(${formatBytes(x.size)})`, ...warnings(x).map((w) => `　${w}`)].join('\n');

async function remove(button) {
  const checked = await act(button, () => api('/api/videos/inspect', { items: [...picked].map(itemOf) }));
  if (!checked) return;
  const free = checked.items.filter((x) => !x.using);
  const using = checked.items.filter((x) => x.using);
  if (using.length) toast(`消せないものは飛ばします: ${using.map((x) => `${x.name}(${x.using})`).join('、')}`, 'error');
  const fits = free.filter((x) => x.fits);
  const big = free.filter((x) => !x.fits);
  const todo = [];
  const forever = [];
  const rest = `${free.some((x) => x.kind === 'recording') ? '録画を消すと、試合に分け直したり、編集したりできなくなります。' : ''}試合の記録・分析の結果・場面の画像・AI の答えは残ります。`;
  if (fits.length) {
    const push = checked.bins.filter((b) => b.pushes).map((b) => `▲ ${b.root} のごみ箱に入るのは ${formatBytes(b.max)} までです(いま ${formatBytes(b.used || 0)} 入っていて、${formatBytes(b.adding)} 入れます)。あふれた分は、古いものや先に入れたものから完全に消えることがあります。`);
    const ok = await confirmBox([`次の ${fits.length} 件を、ごみ箱に入れます。`, fits.map(lineOf).join('\n'), ...push, `${rest}\nPC の空きは、ごみ箱を空にすると増えます。`].join('\n\n'), 'ごみ箱に入れる');
    if (ok) todo.push(...fits);
  }
  if (big.length) {
    const ok = await confirmBox([`▲ 次の ${big.length} 件は、大きすぎるか、大きさを調べられなくて、ごみ箱に入れられません。`, big.map(lineOf).join('\n'), `「完全に消す」を押すと、すぐに消えて、元に戻せません。${rest}`].join('\n\n'), '完全に消す');
    if (ok) {
      todo.push(...big);
      forever.push(...big.map((x) => x.id));
    }
  }
  if (!todo.length) return;
  const r = await act(button, () => api('/api/videos/remove', { items: todo.map(({ kind, id }) => ({ kind, id })), forever }));
  if (!r) return;
  picked.clear();
  if (r.done.length) toast(`${r.done.length} 件を${r.done.every((x) => x.bin) ? 'ごみ箱に入れました' : '片づけました'}`);
  for (const f of r.failed) toast(`${f.name}: ${f.error}`, 'error');
  load();
}

// ---- 読みこみ ----
async function load(button) {
  const next = await act(button, () => api('/api/videos'));
  if (!next) return;
  view = next;
  const login = $('#videoLogin');
  login.className = `state-text ${view.login.ok ? 'ok' : 'off'}`;
  login.textContent = view.login.ok ? `${view.login.channel || 'YouTube'} に投稿します` : 'YouTube にログインしていません。「自分で投稿する」なら、このまま投稿できます';
  $('#btnVideoSend').disabled = !view.login.ok || !all().length;
  drawSelect();
  showJob(view.job);
  showHand();
  drawUploads();
  drawCut();
  showCut(view.edit);
  drawShelf();
  draft();
  cutPlan({ force: true });
}

export function initVideos() {
  const later = debounce(() => visible() && load(), 300);
  on('tab', (name) => name === 'videos' && load());
  on('ev:videos', (m) => {
    if (!visible()) return;
    if (m.edit) showCut(m.edit);
    if (m.changed) return later();
    if (!('job' in m)) return;
    // 終わったとき・止まったときは、一覧も変わる
    if (view && (view.job?.state !== m.job?.state || Boolean(view.job) !== Boolean(m.job))) later();
    if (view) view.job = m.job;
    showJob(m.job);
    if (m.job) $('#videoHandCard').hidden = true;
    if (!m.job) later();
  });
  on('secrets', later);
  on('connection', (up) => up && later());
  $('#btnVideoRefresh').addEventListener('click', (e) => load(e.currentTarget));
  initHand();
  $('#videoSelect').addEventListener('change', () => {
    draft();
    drawHand();
  });
  $('#videoResults').addEventListener('change', () => draft({ force: true }));
  $('#btnVideoDraft').addEventListener('click', () => draft({ force: true }));
  for (const id of ['#videoTitle', '#videoText']) $(id).addEventListener('input', () => {
    touched = true;
    count();
  });
  $('#btnVideoSend').addEventListener('click', (e) => send(e.currentTarget));
  $('#btnVideoStop').addEventListener('click', (e) => act(e.currentTarget, () => api('/api/videos/stop', {}), { ok: '止めました。「続きから送る」で続けられます' }));
  $('#btnVideoResume').addEventListener('click', (e) => act(e.currentTarget, () => api('/api/videos/resume', {})));
  $('#btnVideoCancel').addEventListener('click', async (e) => {
    const button = e.currentTarget;
    if (await confirmBox('この投稿を取り消します。送った分は使えなくなります。録画は消えません。', '投稿を取り消す', '投稿を続ける')) act(button, () => api('/api/videos/cancel', {}), { ok: '取り消しました' }).then(() => load());
  });
  $('#cutSelect').addEventListener('change', () => cutPlan());
  $('#cutNoVoice').addEventListener('change', () => cutPlan({ force: true }));
  on('settings', showHide);
  showHide();
  $('#btnCut').addEventListener('click', (e) => act(e.currentTarget, () => api('/api/videos/edit', { file: $('#cutSelect').value, noVoice: $('#cutNoVoice').checked }), { ok: '作り始めました' }));
  $('#btnCutCancel').addEventListener('click', async (e) => {
    const button = e.currentTarget;
    if (await confirmBox('この動画を作るのをやめます。途中まで作ったものは消えます。元の録画は変わりません。', '作るのをやめる', '作り続ける')) act(button, () => api('/api/videos/edit/cancel', {}));
  });
  $('#btnShelfRemove').addEventListener('click', (e) => remove(e.currentTarget));
  initWatch();
}
