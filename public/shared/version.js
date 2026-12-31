// ツールを新しい版にしたあと、開いたままの画面を読み込み直す(古い画面のまま動かないように。)
let opened = null;

export function keepFresh(version, reload = () => location.reload()) {
  if (!version || version === opened) return false;
  const old = opened;
  opened = version;
  if (old) reload();
  return Boolean(old);
}
