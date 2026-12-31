// 「困ったとき」の画面: 作った人に伝える文を作る。送るのは、使う人が自分でする
import { api, act, copyText, $ } from './core.js';

export function initReport(homepage) {
  if (homepage) {
    $('#reportGuide').href = `${homepage}/blob/main/docs/setup.md#うまくいかないとき`;
    $('#reportGuide').hidden = false;
    $('#reportGuideNone').hidden = true;
    $('#reportIssues').href = `${homepage}/issues`;
    $('#reportIssues').hidden = false;
  }
  $('#btnReport').addEventListener('click', (e) => act(e.currentTarget, async () => {
    const { text } = await api('/api/report');
    $('#reportText').value = text;
    $('#reportBox').hidden = false;
    $('#btnReport').textContent = '作り直す';
    $('#reportText').scrollTop = 0;
  }));
  $('#btnReportCopy').addEventListener('click', () => copyText($('#reportText').value));
}
