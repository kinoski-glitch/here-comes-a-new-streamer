// アラート(フォロー・サブスク・スーパーチャットなど)を画面に出し、読み上げにも回す。
import { renderTemplate, randomId } from '../util/text.js';
import { onAirSites } from './sites.js';

export const ALERT_TITLES = {
  follow: 'フォロー',
  sub: 'サブスク',
  gift: 'サブギフト',
  cheer: 'ビッツ',
  raid: 'レイド',
  redeem: 'チャンネルポイント',
  superchat: 'スーパーチャット',
  member: 'メンバーシップ',
  membergift: 'メンバーシップギフト',
};

export const PLATFORM_LABELS = { twitch: 'Twitch', youtube: 'YouTube', x: 'X' };

export function renderAlertText(alert, types) {
  const t = types?.[alert.type];
  if (!t) return '';
  return renderTemplate(t.template, {
    user: alert.user || '',
    amount: alert.amount ?? '',
    count: alert.count ?? '',
    months: alert.months ?? '',
    reward: alert.reward ?? '',
    tier: alert.tier ?? '',
  });
}

const SAMPLES = {
  follow: { platform: 'twitch', user: 'テスト' },
  sub: { platform: 'twitch', user: 'テスト', tier: '1', months: 3, message: 'いつも見てます！' },
  gift: { platform: 'twitch', user: 'テスト', count: 5 },
  cheer: { platform: 'twitch', user: 'テスト', amount: '500', message: 'ナイス対空！' },
  raid: { platform: 'twitch', user: 'テスト', count: 42 },
  redeem: { platform: 'twitch', user: 'テスト', reward: '水を飲め', message: '' },
  superchat: { platform: 'youtube', user: 'テスト', amount: '￥1,000', message: 'がんばって！' },
  member: { platform: 'youtube', user: 'テスト', tier: 'メンバー' },
  membergift: { platform: 'youtube', user: 'テスト', count: 3 },
};

export class Alerts {
  constructor({ config, bus, tts }) {
    this.config = config;
    this.bus = bus;
    this.tts = tts;
  }

  // onAir: 配信に乗せるか(画面と読み上げ)。乗せないものも、パネルとスマホの一覧には出す
  handle(alert, { onAir = onAirSites(this.config.settings).includes(alert.platform) } = {}) {
    const types = this.config.settings.alerts.types;
    if (!types[alert.type]?.enabled) return null;
    const text = renderAlertText(alert, types);
    const out = {
      id: alert.id || `al-${randomId(8)}`,
      type: alert.type,
      platform: alert.platform,
      platformLabel: PLATFORM_LABELS[alert.platform] || alert.platform,
      title: ALERT_TITLES[alert.type] || alert.type,
      user: alert.user || '',
      amount: alert.amount ?? null,
      count: alert.count ?? null,
      message: this.bus.state?.spoiler?.on ? '' : alert.message || '', // ネタバレ隠しのあいだは、視聴者の文を出さない
      text,
      onAir,
      time: alert.time || Date.now(),
    };
    this.bus.publish('alert', out);
    if (onAir) this.tts?.onAlert(text);
    return out;
  }

  test(type) {
    const sample = SAMPLES[type];
    if (!sample) throw new Error('知らないアラートの種類です');
    const enabled = this.config.settings.alerts.types[type]?.enabled;
    if (!enabled) throw new Error('このアラートはオフになっています');
    return this.handle({ ...sample, type, id: `test-${randomId(6)}` }, { onAir: true });
  }
}
