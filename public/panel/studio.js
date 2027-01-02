// かんたん配信の操作: 配信の画面を開く・音を確かめる・配信と録画を始める
import { store, on, api, act, el, $, $$, getPath, confirmBox, toast, recordOnly, wording, TOKEN } from './core.js';
import { openUpload } from './videos.js';

const OUT = {
  connecting: ['◇', 'つないでいます…'],
  live: ['●', '送っています'],
  retrying: ['▲', '切れたので、つなぎ直しています'],
  failed: ['×', '送れませんでした'],
  stopped: ['○', '止まっています'],
};
let now = null;
let noGame = false; // 開いたとき、動いているゲームが見つからなかった

function level(id, value, text) {
  // 耳の感じ方に近い目盛り(-50dB から 0dB)
  $(`#${id}Level`).value = value > 0 ? Math.max(0, 1 + (20 * Math.log10(value)) / 50) : 0;
  $(`#${id}Text`).textContent = text;
}

// 送り先1つのようす。「配信中の操作」と「配信ソフト・送り先」の両方に出す
function outRow(o) {
  // 終わった配信の結果。1つだけ失敗しても、ほかの所で送れていたことがわかるように、全部並べる
  if (!now.stream) return el('span', { text: o.state === 'failed' ? `× ${o.name}: 前の配信では送れませんでした(${o.error})` : `○ ${o.name}: 配信を終えました` });
  const [mark, word] = o.state === 'live' && o.error ? ['▲', '送っています'] : OUT[o.state] || OUT.stopped;
  const text = `${mark} ${o.name}: ${word}${o.error ? `(${o.error})` : ''}${o.dropped ? ` / 回線が細く、${o.dropped} コマを捨てました` : ''}`;
  if (o.state !== 'failed') return el('span', { text });
  const again = el('button', { type: 'button', class: 'small', text: 'もう一度つなぐ', 'aria-label': `${o.name} に、もう一度つなぐ` });
  again.addEventListener('click', () => act(again, async () => {
    now = await api('/api/studio/out', { id: o.id });
    render();
  }));
  return el('span', {}, `${text} `, again);
}

// 送れなかった所が増えたら、どの画面を見ていても知らせる
function tellFailed(before, after) {
  for (const o of after.outs) {
    if (o.state === 'failed' && before && before.outs.find((x) => x.id === o.id)?.state !== 'failed') toast(`${o.name} に送れませんでした。「配信ソフト・送り先」の「送り先」を見てください`, 'error');
    // つながっては切られるとき。くり返しても、知らせるのは1回
    if (o.shaky && before && !before.outs.find((x) => x.id === o.id)?.shaky) toast(`${o.name}: ${o.error}`, 'error');
  }
}

function readyText() {
  const p = now.page;
  if (p?.error) return `▲ ${p.error}`;
  if (now.ready && p) return `● 準備ができました。${p.video ? `映しているもの: ${now.game?.title || '選んだ画面'}` : 'ゲームは映していません'}`;
  if (now.open && ['pick', 'press'].includes(p?.step)) return '▲ PC の「配信の画面」で止まっています。「映す画面を選ぶ」を押して、映すものを選んでください';
  if (noGame) return '▲ 動いているゲームが見つかりませんでした。配信の画面で選ぶか、「映すものを自分で選ぶ」を押してください';
  if (now.open) return '◇ 配信の画面で準備しています。マイクを使ってよいか聞かれたら「許可」を押してください';
  if (now.closed) return `○ 配信の画面が閉じられたので、${now.closed === 'stream' ? '配信を止めました' : '録画を止めて保存しました'}`;
  return '○ まだ開いていません';
}

function render() {
  if (!now) return;
  const p = now.page;
  const ready = $('#stReady');
  ready.className = `hint ${p?.error ? 'warn-text' : ''}`;
  ready.textContent = wording(readyText());
  $('#btnStudioOpen').textContent = now.open ? '開き直す' : wording('配信の画面を開く');
  if (!p) {
    level('stMic', 0, '—');
    level('stGame', 0, '—');
  } else {
    level('stMic', p.level.mic, store.state?.micMuted ? '○ OFF' : store.settings?.studio.micDevice === 'none' ? '○ 使わない設定です' : !p.mic ? '▲ 使えていません' : p.level.mic > 0.02 ? '● 聞こえています' : '話してみてください');
    level('stGame', p.level.game, p.level.game > 0.002 ? '● 聞こえています' : now.sound ? '音を待っています' : now.game?.screen ? '○ 画面の音は入りません。ゲームをしていれば、ゲームの音だけ入ります' : '▲ ゲームの音が届いていません');
  }

  const set = (id, isOn, text) => {
    const b = $(id);
    b.textContent = text;
    b.setAttribute('aria-pressed', String(isOn));
    if (!b.classList.contains('busy')) b.disabled = !now.ready && !isOn;
  };
  set('#btnStudioStream', now.stream, now.stream ? '■ 配信を止める' : '配信を始める');
  const only = recordOnly();
  set('#btnStudioRecord', now.record, now.record ? '■ 録画を止める' : only ? '録画を始める' : '録画だけ始める');
  $('#btnStudioRecord').classList.toggle('primary', only);
  $('#btnStudioStream').hidden = only;
  const rows = now.outs.map((o) => outRow(o));
  if (now.stream && now.rate < 1) rows.push(`▲ 回線に合わせて、画質を ${Math.round(now.rate * 100)}% に下げています`);
  if (now.heavy) rows.push(wording('▲ PC が追いつかず、映像のコマが減っています。「配信ソフト・送り先」の「画質と録画」で、画質を1つ下げてください'));
  if (now.diskMinutes !== null) rows.push(`▲ 録画先のディスクの空きが、あと約 ${now.diskMinutes} 分ぶんです`);
  if (now.recordNote) rows.push(`▲ ${now.recordNote}${now.stream ? '(配信は続いています)' : ''}`);
  $('#stOuts').replaceChildren(...rows.map((x) => el('li', {}, x)));
  for (const n of $$('[data-out]')) {
    const o = now.outs.find((x) => x.id === n.dataset.out);
    n.replaceChildren(...(o ? [outRow(o)] : []));
    n.hidden = !o;
  }
  const s = now.seconds;
  const last = store.state?.lastRecording;
  $('#stFile').textContent = now.record ? `● 録画しています ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : last ? `前の録画: ${last.split(/[\\/]/).at(-1)}` : '';
  for (const id of ['#btnStudioFolder', '#btnStudioPost']) $(id).hidden = now.record || !last;
  devices();
  layoutPick();
}

// ---- いま映っている画面の小窓。見えているあいだだけ、絵をもらう ----
const PREVIEW_REST_MS = 500; // 見ていないときや、つながらないときに、次に確かめるまで
const PREVIEW_GAP_MS = 30; // 絵と絵のあいだに、少し休む
const rest = (ms) => new Promise((r) => setTimeout(r, ms));
async function preview() {
  let last = 0; // 前にもらった絵の番号
  for (;;) {
    if (!now?.ready) {
      $('#stView').hidden = true;
      last = 0;
    }
    if (!now?.ready || document.hidden || !$('#btnStudioOpen').offsetParent) {
      await rest(PREVIEW_REST_MS);
      continue;
    }
    try {
      // 新しい絵が届くまで、返事は少し待つ
      const res = await fetch(`/api/studio/preview?after=${last}`, { headers: { 'X-Hub-Token': TOKEN }, cache: 'no-store' });
      if (res.status === 200 && now.ready) {
        last = Number(res.headers.get('X-Preview')) || 0;
        const shot = await createImageBitmap(await res.blob());
        const view = $('#stPreview');
        view.getContext('2d').drawImage(shot, 0, 0, view.width, view.height);
        shot.close();
        view.setAttribute('aria-label', wording('いま配信に映る画面'));
        $('#stView').hidden = false;
      }
      await rest(res.ok ? PREVIEW_GAP_MS : PREVIEW_REST_MS);
    } catch {
      await rest(PREVIEW_REST_MS); // このツールが開き直しているあいだ
    }
  }
}

// ---- 画面の並び。配信したまま変えられる ----
let layouts = null;
async function loadLayouts() {
  layouts = await api('/api/layouts').catch(() => layouts);
  layoutPick();
}
function layoutPick() {
  const sel = $('#stLayout');
  $('#stLayoutField').hidden = !layouts;
  if (!layouts || document.activeElement === sel) return;
  const { layoutPick: p, game } = store.state || {};
  const group = (label, list) => el('optgroup', { label }, ...list.map(({ value, name }) => el('option', { value, text: name })));
  sel.replaceChildren(
    el('option', { value: '', text: `自動(いま: ${store.state?.screenShare ? '画面の共有' : game?.current?.name || 'ゲームなし'})` }),
    group('ゲーム', layouts.games.filter((g) => g.id).map((g) => ({ value: `title/${g.id}`, name: g.name }))),
    group('ジャンル', layouts.genres.map((g) => ({ value: `genre/${g.id}`, name: g.name }))),
  );
  sel.value = p && p.category === (game?.current?.category || '') ? `${p.kind}/${p.id}` : '';
}

const CAMERA_NOTE = {
  ask: '◇ PC の「配信の画面」の左上に出ている「許可」を押すと、カメラの名前が出ます',
  denied: '▲ カメラが許可されていません。「配信の画面」の上の「…」から、サイトのアクセス許可でカメラを「許可」にして、開き直してください',
  none: '▲ この PC にカメラが見つかりません',
};

// マイクとカメラの名前は、配信の画面から届く
function devices() {
  $('#stCamera').textContent = wording(CAMERA_NOTE[now?.page?.cameraNote] || (now?.page ? '' : 'カメラを選ぶには、先に「配信の画面を開く」を押してください'));
  for (const n of $$('[data-face]')) n.hidden = n.dataset.face !== store.settings?.studio.face;
  for (const sel of $$('[data-studio-devices]')) {
    if (document.activeElement === sel) continue;
    const mics = sel.dataset.studioDevices === 'mics';
    const value = getPath(store.settings, sel.dataset.set) || '';
    const names = now?.page?.[sel.dataset.studioDevices] || [];
    const options = [['', mics ? 'Windows で決めているマイク' : '選んでください'], ...(mics ? [['none', '使わない']] : []), ...names.map((n) => [n, n])];
    if (value && !options.some(([v]) => v === value)) options.push([value, `${value}(今は見つかりません)`]);
    sel.replaceChildren(...options.map(([v, text]) => el('option', { value: v, text })));
    sel.value = value;
  }
}

async function open(body) {
  const { game } = await api('/api/studio/open', body);
  noGame = !game;
  render();
}

async function pick() {
  const box = $('#stWindows');
  if (!box.hidden) {
    box.hidden = true;
    return;
  }
  const [list, screens] = await Promise.all([api('/api/studio/windows'), api('/api/studio/screens')]);
  const shared = screens.map((s) => {
    const b = el('button', { type: 'button', class: 'small', text: '共有する' });
    b.addEventListener('click', async () => {
      const live = now?.stream || now?.record;
      if (!(await confirmBox(`「${s.title}」をまるごと映します。通知・メール・チャット・ストリームキーやパスワードなど、この画面に出たものは全部、見ている人に見えます。見せたくない窓は閉じるか、別の画面へ動かしてください。${live ? '切りかえるあいだ(数秒)、映像が止まります。' : ''}共有しますか?`, '共有する'))) return;
      await act(b, async () => {
        await api('/api/studio/screen', { id: s.id });
        noGame = false;
        render();
      });
      box.hidden = true;
    });
    return el('li', {}, el('span', { class: 'name', text: `画面の共有: ${s.title}` }), b);
  });
  const rows = list.map((w) => {
    const b = el('button', { type: 'button', class: 'small', text: '映す' });
    b.addEventListener('click', async () => {
      if (!(await sure())) return;
      await act(b, () => open({ pid: w.pid }));
      box.hidden = true;
    });
    return el('li', {}, el('span', { class: 'name', text: `${w.title}(${w.exe})` }), b);
  });
  box.replaceChildren(...shared, ...(rows.length ? rows : [el('li', { class: 'muted', text: '開いている窓がありません' })]));
  box.hidden = false;
}

const sure = async () => !(now?.stream || now?.record) || confirmBox(recordOnly() ? '録画しています。開き直すあいだ(数秒)、映像が止まります。開き直しますか?' : '配信・録画しています。開き直すあいだ(数秒)、映像が止まります。開き直しますか?', '開き直す');

export function initStudio() {
  const openButton = $('#btnStudioOpen');
  openButton.addEventListener('click', async () => {
    if (await sure()) await act(openButton, () => open({}));
  });
  $('#btnStudioPick').addEventListener('click', (e) => act(e.currentTarget, pick));
  const stream = $('#btnStudioStream');
  stream.addEventListener('click', async () => {
    const start = !now?.stream;
    if (!start && !(await confirmBox('配信を止めますか?', '配信を止める', '配信を続ける'))) return;
    await act(stream, async () => {
      now = await api('/api/studio/stream', { on: start });
    });
    render();
  });
  const record = $('#btnStudioRecord');
  record.addEventListener('click', async () => {
    const start = !now?.record;
    await act(record, async () => {
      now = await api('/api/studio/record', { on: start });
    });
    render();
  });
  $('#btnStudioPost').addEventListener('click', () => openUpload(store.state.lastRecording));
  $('#btnStudioFolder').addEventListener('click', (e) => act(e.currentTarget, () => api('/api/videos/open', { file: store.state.lastRecording }), { ok: 'このツールの PC で、フォルダを開きました' }));
  on('ev:studio-state', (v) => {
    tellFailed(now, v);
    now = v;
    if (v.ready) noGame = false;
    render();
  });
  on('state', render);
  preview();
  $('#stLayout').addEventListener('change', async (e) => {
    const [kind = '', id = ''] = e.target.value.split('/');
    await act(e.target, () => api('/api/layouts/pick', { kind, id }), { ok: '画面の並びを変えました' });
    e.target.blur();
    layoutPick();
  });
  on('settings', async () => {
    if (store.settings.broadcast.software === 'studio' && !layouts) loadLayouts();
    if (store.settings.broadcast.software === 'studio' && !now) {
      const v = await api('/api/studio/state').catch(() => null);
      now ??= v; // 聞いているあいだに、新しい知らせが届いていたら、そちらを使う
    }
    render();
  });
}
