// 視聴者数。配信中だけ、このツールが1分ごとに聞いて届ける。わからないときは「--」。
// ?platforms=youtube で YouTube、platforms=main は、パネルの「画面と読み上げに出すサイト」に従う。付けなければ Twitch
// 2つのサイトの数は、足さずに並べる(サイトのデータを混ぜて新しい数を作らない、という規約のため)
import { listen, watchConfig, params, PLATFORM } from './common.js';

const box = document.getElementById('viewers');
const want = params.get('platforms') || 'twitch';
let sites = want === 'main' ? ['twitch'] : [want];
let viewers = {};

const make = (tag, className, textContent) => Object.assign(document.createElement(tag), { className, textContent });

function show() {
  const two = sites.length > 1;
  box.classList.toggle('two', two);
  box.replaceChildren(...sites.map((s) => {
    const row = make('div', 'row', '');
    row.append(make('span', `pf ${s}`, PLATFORM[s]?.label || s), ...(two ? [] : [make('span', 'lbl', '視聴者')]), make('b', '', Number.isFinite(viewers[s]) ? viewers[s] : '--'), make('small', '', '人'));
    return row;
  }));
}
show();

if (want === 'main') {
  watchConfig((c) => {
    sites = c.chat?.sites?.length ? c.chat.sites : ['twitch'];
    show();
  });
}
listen(['state'], {
  state: (s) => {
    viewers = s.viewers || {};
    show();
  },
});
