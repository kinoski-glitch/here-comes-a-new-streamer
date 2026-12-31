// 「読み上げ」の画面: 声、読み方、辞書
import { store, on, api, act, el, $, $$, toast, saveSettings } from './core.js';
import { reveal } from './pager.js';

let speakers = null;
let speakersOf = null; // 一覧を読みこんだ声の種類

// Windows の声
function renderWindows(s) {
  const sel = $('#ttsWindows');
  if (document.activeElement === sel) return;
  const names = speakers && speakersOf === 'windows' ? speakers.map((v) => v.name) : [];
  const now = s.tts.windowsVoice;
  if (now && !names.includes(now)) names.push(now);
  sel.replaceChildren(el('option', { value: '', text: '自動で選ぶ' }), ...names.map((n) => el('option', { value: n, text: n })));
  sel.value = now;
}

function renderVoice(s) {
  for (const n of $$('[data-voice]')) n.hidden = n.dataset.voice !== s.tts.engine;
  renderSpeakerSelect(s);
  renderWindows(s);
}

function renderSpeakerSelect(s) {
  const sel = $('#ttsSpeaker');
  if (document.activeElement === sel) return;
  sel.textContent = '';
  if (speakers && speakersOf === 'voicevox') {
    for (const sp of speakers) {
      const g = el('optgroup', { label: sp.name });
      for (const st of sp.styles || []) g.append(el('option', { value: String(st.id), text: `${sp.name}(${st.name})`, dataset: { speaker: sp.name } }));
      sel.append(g);
    }
  }
  if (![...sel.options].some((o) => Number(o.value) === s.tts.speaker)) {
    sel.prepend(el('option', { value: String(s.tts.speaker), text: `${s.tts.speakerName}(番号 ${s.tts.speaker})`, dataset: { speaker: s.tts.speakerName } }));
  }
  sel.value = String(s.tts.speaker);
}

async function loadSpeakers(button) {
  // タブを開いたときの自動の読み込みでは、VOICEVOX が起動していなくても知らせを出さない
  const kind = store.settings.tts.engine;
  const r = button ? await act(button, () => api('/api/tts/speakers')) : await api('/api/tts/speakers').catch(() => null);
  if (!r) return;
  speakers = r.speakers;
  speakersOf = kind;
  renderVoice(store.settings);
}

function dictRow(word = '', reading = '') {
  const del = el('button', { type: 'button', class: 'small', text: '消す', on: { click: () => tr.remove() } });
  const tr = el('tr', {},
    el('td', {}, el('input', { value: word, maxlength: '40', 'aria-label': '言葉' })),
    el('td', {}, el('input', { value: reading, maxlength: '80', 'aria-label': '読み方' })),
    el('td', {}, del),
  );
  return tr;
}

function renderDict(s) {
  const t = $('#dictTable');
  if (t.contains(document.activeElement)) return;
  t.textContent = '';
  t.append(el('tr', {}, el('th', { text: '言葉' }), el('th', { text: '読み方' }), el('th', { text: '' })));
  for (const [w, r] of s.tts.dictionary || []) t.append(dictRow(w, r));
}

let launching = null; // VOICEVOX を起動しているときの進みぐあい

function engineText(state) {
  const e = $('#ttsEngine');
  const t = state.tts || {};
  const voicevox = store.settings?.tts.engine === 'voicevox';
  const starting = voicevox && launching?.status === 'starting';
  $('#btnVoicevox').hidden = !voicevox || t.engine === 'ok' || starting;
  if (starting) {
    e.className = 'state-text waiting';
    e.textContent = 'VOICEVOX を起動しています…(1分ほどかかることがあります)';
    return;
  }
  if (t.engine === 'ok') {
    e.className = 'state-text ok';
    e.textContent = `${t.voice} が使えます(読み上げ ${t.enabled ? 'オン' : 'オフ'})`;
  } else if (t.engine === 'error') {
    e.className = 'state-text error';
    e.textContent = voicevox ? (launching?.status === 'error' ? launching.detail : 'VOICEVOX が動いていません') : `${t.voice} が使えません。理由は「ログ」に出ています`;
  } else {
    e.className = 'state-text off';
    e.textContent = 'まだ確かめていません(「声の一覧を読み込む」で確かめられます)';
  }
}

export function initTts() {
  on('settings', (s) => {
    renderVoice(s);
    engineText(store.state);
    if (speakersOf && speakersOf !== s.tts.engine) loadSpeakers(null);
    renderDict(s);
  });
  on('state', engineText);
  on('ev:launch', (s) => {
    const was = launching?.status;
    launching = s.steps?.find((x) => x.id === 'voicevox') || null;
    engineText(store.state);
    if (was === 'starting' && launching?.status === 'ok') loadSpeakers(null);
  });
  $('#btnVoicevox').addEventListener('click', (e) => act(e.currentTarget, () => api('/api/launch/start', { only: 'voicevox' })));
  on('tab', (name) => {
    if (name === 'tts' && speakersOf !== store.settings?.tts.engine) loadSpeakers(null);
  });

  $('#btnLoadSpeakers').addEventListener('click', (e) => loadSpeakers(e.currentTarget));
  $('#ttsSpeaker').addEventListener('change', (e) => {
    const opt = e.currentTarget.selectedOptions[0];
    if (!opt) return;
    saveSettings({ tts: { speaker: Number(opt.value), speakerName: opt.dataset.speaker || '' } }).catch((err) => toast(err.message, 'error'));
  });

  $('#ttsWindows').addEventListener('change', (e) => saveSettings({ tts: { windowsVoice: e.currentTarget.value } }).catch((err) => toast(err.message, 'error')));

  $('#btnDictAdd').addEventListener('click', () => {
    const row = dictRow();
    $('#dictTable').append(row);
    reveal(row);
    row.querySelector('input').focus();
  });
  $('#btnDictSave').addEventListener('click', (e) => {
    const rows = [...$('#dictTable').querySelectorAll('tr')].slice(1);
    const dict = rows
      .map((tr) => [...tr.querySelectorAll('input')].map((i) => i.value.trim()))
      .filter(([w, r]) => w && r);
    act(e.currentTarget, () => saveSettings({ tts: { dictionary: dict } }, { quiet: true }), { ok: `辞書を保存しました(${dict.length} 語)` });
  });

  // 試すとき用: パネルでも読み上げの音を鳴らす
  let audio = null;
  on('ev:tts', (m) => {
    if (!$('#ttsLocal').checked || !/^\/tts\/audio\/[\w-]+\.wav$/.test(m.url || '')) return;
    audio?.pause();
    audio = new Audio(m.url);
    audio.play().catch(() => {});
  });
  on('ev:tts-skip', () => audio?.pause());

  $('#ttsTestForm').addEventListener('submit', (e) => {
    e.preventDefault();
    act(e.submitter, () => api('/api/tts/test', { text: $('#ttsTestText').value }), { ok: store.settings.broadcast.software === 'studio' ? '読ませています(配信の画面から音が出ます)' : '読ませています(配信ソフトの読み上げのブラウザソースから音が出ます)' });
  });
}
