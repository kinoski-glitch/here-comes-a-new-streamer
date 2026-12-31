// 左のメニューの並びと、「さがす」の言葉。画面の部品は使わない(テストからも読む)
// 画面の名前は「分類/項目」で、index.html の tab-分類 と data-page に合わせる
export const MENU = [
  { id: 'top', label: '', items: [
    { id: 'home', label: 'ホーム', pages: [['home/main', 'ホーム']] },
  ] },
  { id: 'use', label: '配信する', items: [
    { id: 'live', label: '配信中の操作', pages: [['live/main', '配信中の操作']] },
    { id: 'face', label: 'アバター・カメラ', pages: [['software/face', 'アバター・カメラ']] },
    { id: 'sound', label: 'マイク・音', pages: [['software/sound', 'マイクとゲームの音'], ['links/calls', '通話アプリ']] },
    { id: 'overlay', label: '画面の見た目', pages: [['overlay/preview', '見本'], ['overlay/layout', 'レイアウト'], ['overlay/look', 'チャット・時計・離席'], ['overlay/alerts', 'アラート'], ['live/alerts', 'アラートのお試し'], ['overlay/controller', 'コントローラー'], ['overlay/urls', 'オーバーレイの URL']] },
    { id: 'tts', label: '読み上げ', pages: [['tts/voice', '声'], ['tts/rules', '読み方'], ['tts/dict', '読み方の辞書']] },
    { id: 'mr', label: '勝敗・MR', pages: [['live/mr', '勝敗・MR']] },
  ] },
  { id: 'after', label: '配信のあと', items: [
    { id: 'review', label: 'ふりかえり', pages: [['review/main', '今日のまとめ・投稿'], ['review/matches', '対戦の一覧'], ['review/scenes', '負けた場面'], ['review/load', 'PC と回線']] },
    { id: 'analysis', label: '録画の分析', pages: [['analysis/main', '録画を分析する'], ['analysis/patterns', '共通パターン'], ['analysis/results', '分析の結果'], ['analysis/result', '選んだ結果'], ['analysis/post', '結果を投稿'], ['links/ai', '分析の AI']] },
    { id: 'videos', label: '動画の投稿・片づけ', pages: [['videos/upload', 'YouTube に投稿'], ['videos/cut', '待ち時間を切る'], ['videos/shelf', '片づけ']] },
  ] },
  { id: 'setup', label: '準備と設定', items: [
    { id: 'software', label: '配信ソフト・送り先', pages: [['software/main', 'ソフトと送り先'], ['live/launch', 'まとめて起動'], ['links/games', 'ゲームの見分け方']] },
    { id: 'links', label: 'ログイン・連携', pages: [['links/twitch', 'Twitch'], ['links/youtube', 'YouTube'], ['links/x', 'X'], ['links/discord', 'Discord']] },
    { id: 'phone', label: 'スマホで操作', pages: [['links/phone', 'スマホで操作']] },
    { id: 'guide', label: 'はじめの案内', pages: [['guide/main', 'はじめの案内']] },
    { id: 'log', label: '困ったとき', pages: [['log/main', '困ったとき']] },
  ] },
];

export const ITEMS = MENU.flatMap((g) => g.items);

// 画面に書いていない言い方でも見つかるように
export const WORDS = {
  'live/main': '配信を始める 開始 止める 終わる 停止 録画する ミュート 離席 トイレ 休憩 シーン 切り替え ネタバレ チャットを読む コメント 視聴者数 同時接続 タイトル 題名 プレビュー',
  'live/alerts': 'アラート テスト 通知 試す',
  'software/face': '顔 立ち絵 アバターを出したい VTuber ブイチューバー VSeeFace ブイシーフェイス VTube Studio Live2D 3D モデル 仮想カメラ Web カメラ ウェブカメラ ワイプ シルエット NO IMAGE ノーイメージ 緑の背景 クロマキー',
  'software/sound': 'マイク 音量 ボリューム 声が小さい 声が大きい 音が出ない ゲームの音 雑音 ノイズ',
  'links/calls': '通話 ボイスチャット VC ディスコード ライン LINE 相手の声',
  'overlay/preview': 'オーバーレイ 見た目 デザイン 確かめる',
  'overlay/layout': 'オーバーレイ 並び 配置 位置 大きさ 場所を変える 動かす 枠 レイアウト ジャンル',
  'overlay/look': 'チャット欄 コメント 時計 時刻 離席画面 文字の大きさ 配信に出すサイト',
  'overlay/alerts': 'フォロー サブスク レイド ビッツ 投げ銭 スーパーチャット スパチャ メンバー 通知 効果音',
  'overlay/controller': 'ボタン 入力 入力表示 キー レバーレス アケコン パッド ヒットボックス モダン クラシック ボタン配置',
  'overlay/urls': 'ブラウザソース URL OBS に足す',
  'tts/voice': '読み上げ 声 音声 VOICEVOX ボイスボックス ずんだもん ゆっくり 棒読み コメントを読む',
  'tts/rules': '読み上げ 長さ 名前を読む 速さ',
  'tts/dict': '読み上げ 辞書 読みまちがい 発音',
  'live/mr': 'MR マスターレート レート 勝敗 勝ち負け 何勝何敗 連勝 直す リセット キャラ',
  'review/main': '戦績 成績 まとめ グラフ X に投稿 ツイート ポスト',
  'review/matches': '試合 履歴 相手キャラ 戦績 直す',
  'review/scenes': '負けた 場面 クリップ KO 反省 切り抜き',
  'review/load': '重い ラグ ラグい カクつく カクカク 回線 ping GPU CPU グラボ',
  'analysis/main': '分析 解析 試合を読む コーチ 弱点',
  'analysis/patterns': '癖 くせ 傾向 弱点 レーダーチャート スタッツ',
  'analysis/results': '分析 履歴 過去',
  'links/ai': 'AI Gemini ジェミニ API キー 料金 有料 モデル',
  'videos/upload': 'ユーチューブ アップロード 動画をあげる 投稿 アーカイブ',
  'videos/cut': '編集 カット 短くする 待ち時間 名前を隠す ぼかし 頭出し チャプター',
  'videos/shelf': '消す 削除 整理 容量 ごみ箱 録画ファイル 保存場所',
  'software/main': 'OBS Streamlabs かんたん配信 Twitch YouTube X 送り先 同時配信 ストリームキー 鍵 画質 ビットレート 解像度 録画の場所 保存先 フォルダ',
  'live/launch': '起動 立ち上げる 開く VOICEVOX VSeeFace',
  'links/games': 'ゲームを足す ゲーム名 カテゴリ 認識されない 見つからない',
  'links/twitch': 'ツイッチ ログイン アカウント',
  'links/youtube': 'ユーチューブ ログイン アカウント',
  'links/x': 'ツイッター Twitter エックス 投稿 ログイン',
  'links/discord': 'ディスコード お知らせ 通知 Webhook',
  'links/phone': 'スマートフォン iPhone Android 携帯 QR コード 手元',
  'guide/main': '使い方 最初 ヘルプ 困った 初期設定 やり直す',
  'log/main': 'ログ 記録 エラー 動かない 原因 不具合 報告 問い合わせ 連絡先 ヘルプ',
};

// ひらがな・カタカナ、全角・半角、大文字・小文字、空白の違いをなくす
export const plain = (text) => String(text).normalize('NFKC').toLowerCase().replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60)).replace(/[\s・「」()]/g, '');

// 打った言葉に合うものを、合いかたのよい順に。空白で区切ると、全部を含むものだけ
// 1つのもの: { path, text(出す名前), words(言いかえ), level(0=画面の名前、1=見出し、2=設定・ボタン) }
export function search(list, typed, max = 8) {
  const keys = String(typed).normalize('NFKC').split(/\s+/).map(plain).filter(Boolean);
  if (!keys.length) return [];
  const found = [];
  for (const [i, x] of list.entries()) {
    const name = plain(x.text);
    const words = (x.words || '').split(' ').map(plain).filter(Boolean);
    const points = keys.map((k) => (name === k || words.includes(k) ? 3 : name.startsWith(k) || words.some((w) => w.startsWith(k)) ? 2 : name.includes(k) || words.some((w) => w.includes(k)) ? 1 : 0));
    if (points.includes(0)) continue;
    found.push({ x, i, point: Math.min(...points) * 2 - x.level });
  }
  const seen = new Set();
  return found.sort((a, b) => b.point - a.point || a.i - b.i).map((f) => f.x).filter((x) => {
    const key = `${x.path} ${plain(x.text)}`;
    return !seen.has(key) && seen.add(key);
  }).slice(0, max);
}
