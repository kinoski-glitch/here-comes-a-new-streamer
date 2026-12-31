// 分析の結果を、X や Discord に付ける画像(1200×675)に描く。外の画像やフォントは使わない
const FONT = '"BIZ UDPGothic", "Yu Gothic UI", "Meiryo", "Hiragino Sans", "Noto Sans JP", sans-serif';
export const NUM = '"Bahnschrift", "DIN Alternate", "Segoe UI", "Roboto Condensed", ' + FONT;

export function font(weight, size, family = FONT) {
  return `${weight} ${size}px ${family}`;
}

// 日本語は単語の区切りがないので、1文字ずつ測って折り返す
function wrapLines(ctx, text, maxWidth, maxLines) {
  const lines = [];
  let line = '';
  for (const ch of String(text || '')) {
    if (ch === '\n') {
      lines.push(line);
      line = '';
      continue;
    }
    if (ctx.measureText(line + ch).width > maxWidth && line) {
      lines.push(line);
      line = ch;
    } else {
      line += ch;
    }
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    const cut = lines.slice(0, maxLines);
    let last = cut[maxLines - 1];
    while (last && ctx.measureText(`${last}…`).width > maxWidth) last = last.slice(0, -1);
    cut[maxLines - 1] = `${last}…`;
    return cut;
  }
  return lines;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function dateLabel(iso) {
  const d = new Date(iso || Date.now());
  const w = '日月火水木金土'[d.getDay()];
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日(${w})`;
}

// 画像の背景(ふりかえりのグラフと共通)
export function paintBackground(ctx, W, H) {
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#0d1226');
  bg.addColorStop(0.55, '#141a33');
  bg.addColorStop(1, '#2a1530');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  const glow = (x, y, r, c) => {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, c);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  };
  glow(80, 40, 420, 'rgba(90, 215, 255, 0.22)');
  glow(1150, 640, 480, 'rgba(255, 111, 174, 0.20)');
  // 細い斜めの線
  ctx.save();
  ctx.globalAlpha = 0.06;
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2;
  for (let x = -H; x < W; x += 28) {
    ctx.beginPath();
    ctx.moveTo(x, H);
    ctx.lineTo(x + H, 0);
    ctx.stroke();
  }
  ctx.restore();
}

export function drawResultCard(canvas, result) {
  const ctx = canvas.getContext('2d');
  const W = 1200;
  const H = 675;
  canvas.width = W;
  canvas.height = H;

  paintBackground(ctx, W, H);

  const s = result.stats || {};
  const sum = result.summary || {};
  const pad = 56;

  // 上: 日付とゲーム
  ctx.fillStyle = '#a9b1c7';
  ctx.font = font(700, 26);
  ctx.textBaseline = 'alphabetic';
  const game = typeof result.game === 'string' ? result.game : result.game?.category || result.game?.name || '';
  ctx.fillText(`${dateLabel(result.recordedAt || result.sessionStartedAt || result.createdAt)}${result.sessionId ? ' の配信' : ''}  ${game}`.trim(), pad, 74);

  // 見出し
  ctx.fillStyle = '#ffffff';
  ctx.font = font(800, 46);
  const head = wrapLines(ctx, sum.headline || '試合の振り返り', W - pad * 2, 1)[0] || '';
  ctx.fillText(head, pad, 138);

  // 左: 勝敗のかたまり
  const boxY = 178;
  const boxW = 430;
  const boxH = 270;
  ctx.fillStyle = 'rgba(255,255,255,0.06)';
  roundRect(ctx, pad, boxY, boxW, boxH, 22);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.14)';
  ctx.lineWidth = 2;
  ctx.stroke();

  const wins = s.wins ?? 0;
  const losses = s.losses ?? 0;
  ctx.textBaseline = 'alphabetic';
  let x = pad + 34;
  const baseY = boxY + 128;
  ctx.fillStyle = '#7ee08a';
  ctx.font = font(800, 104, NUM);
  ctx.fillText(String(wins), x, baseY);
  x += ctx.measureText(String(wins)).width + 8;
  ctx.fillStyle = '#ffffff';
  ctx.font = font(800, 44);
  ctx.fillText('勝', x, baseY);
  x += ctx.measureText('勝').width + 26;
  ctx.fillStyle = '#ff9a9a';
  ctx.font = font(800, 104, NUM);
  ctx.fillText(String(losses), x, baseY);
  x += ctx.measureText(String(losses)).width + 8;
  ctx.fillStyle = '#ffffff';
  ctx.font = font(800, 44);
  ctx.fillText('敗', x, baseY);

  ctx.font = font(700, 28);
  ctx.fillStyle = '#d7dcea';
  const rate = s.winRate !== null && s.winRate !== undefined ? `勝率 ${s.winRate}%` : '勝率 —';
  ctx.fillText(`${rate}  (${s.total ?? wins + losses} 試合)`, pad + 34, boxY + 182);
  if (s.mrDelta !== null && s.mrDelta !== undefined) {
    const sign = s.mrDelta > 0 ? '▲ +' : s.mrDelta < 0 ? '▼ ' : '± ';
    const from = s.mrStart !== null && s.mrStart !== undefined && s.mrEnd !== null && s.mrEnd !== undefined ? `${s.mrStart} → ${s.mrEnd}  ` : '';
    ctx.fillStyle = s.mrDelta >= 0 ? '#7ee08a' : '#ff9a9a';
    ctx.font = font(800, 30, NUM);
    ctx.fillText(`MR ${from}${sign}${s.mrDelta}`, pad + 34, boxY + 232);
  }

  // 右: 課題
  const rx = pad + boxW + 40;
  const rw = W - rx - pad;
  ctx.fillStyle = '#5ad7ff';
  ctx.font = font(800, 28);
  ctx.fillText('次の課題', rx, boxY + 30);
  let y = boxY + 76;
  const issues = (sum.topIssues || []).slice(0, 3);
  issues.forEach((it, i) => {
    ctx.fillStyle = '#5ad7ff';
    ctx.beginPath();
    ctx.arc(rx + 16, y - 10, 16, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#062330';
    ctx.font = font(800, 20, NUM);
    ctx.textAlign = 'center';
    ctx.fillText(String(i + 1), rx + 16, y - 3);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#ffffff';
    ctx.font = font(700, 28);
    const lines = wrapLines(ctx, it.title, rw - 48, 2);
    lines.forEach((l, j) => ctx.fillText(l, rx + 46, y + j * 36));
    y += lines.length * 36 + 22;
  });
  if (!issues.length) {
    ctx.fillStyle = '#a9b1c7';
    ctx.font = font(700, 26);
    ctx.fillText('(課題のまとめはありません)', rx, y);
  }

  // 下: 良かったところ
  const good = (sum.goodPoints || []).slice(0, 2);
  if (good.length) {
    ctx.fillStyle = '#ffd166';
    ctx.font = font(800, 26);
    ctx.fillText('良かったところ', pad, 500);
    ctx.fillStyle = '#eef1f8';
    ctx.font = font(700, 26);
    let gy = 542;
    for (const g of good) {
      const l = wrapLines(ctx, `・${g}`, W - pad * 2, 1)[0];
      ctx.fillText(l, pad, gy);
      gy += 38;
    }
  }

  // いちばん下
  ctx.fillStyle = 'rgba(255,255,255,0.5)';
  ctx.font = font(700, 20);
  ctx.textAlign = 'right';
  ctx.fillText(result.version ? '勝敗と MR は録画から読んだ記録、課題と良かったところは AI の見立てです' : 'AI による録画の分析です。数字はまちがっていることがあります', W - pad, H - 26);
  ctx.textAlign = 'left';
}
