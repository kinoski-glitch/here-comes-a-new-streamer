// 「個人情報とデータの扱い」を出す。文は privacy.md の1つだけ(GitHub でも同じものを読めるように)
// 使う書き方は、見出し・箇条書き・段落・太字・`文字`・リンクだけ
const box = document.getElementById('paper');

function inline(to, text) {
  for (const part of text.split(/(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https:\/\/[^)\s]+\))/)) {
    const link = /^\[([^\]]+)\]\((https:\/\/[^)\s]+)\)$/.exec(part);
    if (link) to.append(Object.assign(document.createElement('a'), { textContent: link[1], href: link[2], target: '_blank', rel: 'noopener noreferrer' }));
    else if (/^\*\*.+\*\*$/.test(part)) to.append(Object.assign(document.createElement('strong'), { textContent: part.slice(2, -2) }));
    else if (/^`.+`$/.test(part)) to.append(Object.assign(document.createElement('code'), { textContent: part.slice(1, -1) }));
    else if (part) to.append(part);
  }
  return to;
}

const res = await fetch('/panel/privacy.md');
let list = null;
for (const line of (await res.text()).split('\n')) {
  const [, mark, text] = /^(#{1,2} |- )?(.*)$/.exec(line.trimEnd());
  if (mark !== '- ') list = null;
  if (!text) continue;
  if (mark === '- ') {
    if (!list) box.append((list = document.createElement('ul')));
    list.append(inline(document.createElement('li'), text));
  } else box.append(inline(document.createElement({ '# ': 'h1', '## ': 'h2' }[mark] || 'p'), text));
}
