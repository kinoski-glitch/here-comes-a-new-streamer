// 配信に乗せるチャット・視聴者数・アラート・読み上げを、どのサイトの分にするか。
// Twitch の規約に、ほかのサイトの動きを Twitch の配信にまとめて出すことを禁じると読める項目があるので、
// 自分で「両方」を選ばないかぎり1つにする。パネルとスマホは自分だけが見るものなので、これとは関係なく両方を出す
export function onAirSites(s) {
  const { from } = s.chat;
  if (from === 'both') return ['twitch', 'youtube'];
  if (from === 'twitch' || from === 'youtube') return [from];
  // おまかせ: かんたん配信は、送り先がわかる。ほかの配信ソフトの送り先は見えないので、ログインしているサイトで決める
  const only = s.broadcast.software === 'studio' ? s.studio.toYoutube && !s.studio.toTwitch : s.youtube.channelId && !s.twitch.login;
  return [only ? 'youtube' : 'twitch'];
}
