// Discord への通知(Webhook)。
// Discord のチャンネル設定 →「連携サービス」→「ウェブフック」で作った URL を使う。
// 通話の声を配信に乗せるかどうかは、配信ソフト側(アプリごとの音声の取り込み)で切りかえる。
import { APP } from '../names.js';
import { request } from '../util/http.js';

export function isDiscordWebhook(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && /^(discord\.com|discordapp\.com|ptb\.discord\.com|canary\.discord\.com)$/.test(u.hostname) && u.pathname.startsWith('/api/webhooks/');
  } catch {
    return false;
  }
}

export class Discord {
  constructor({ config, fetchImpl = globalThis.fetch }) {
    this.config = config;
    this.fetchImpl = fetchImpl;
  }

  async post({ content, imagePng = null, filename = 'result.png' }) {
    const url = this.config.getSecret('discordWebhookUrl');
    if (!url) throw new Error('Discord の Webhook URL が入っていません');
    if (!isDiscordWebhook(url)) throw new Error('Discord の Webhook URL の形ではありません');
    const payload = { content: String(content || '').slice(0, 2000), username: APP, allowed_mentions: { parse: [] } };
    if (imagePng) {
      const form = new FormData();
      form.append('payload_json', JSON.stringify({ ...payload, attachments: [{ id: 0, filename }] }));
      form.append('files[0]', new Blob([imagePng], { type: 'image/png' }), filename);
      await request(`${url}?wait=true`, { method: 'POST', body: form, fetchImpl: this.fetchImpl });
    } else {
      await request(`${url}?wait=true`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        fetchImpl: this.fetchImpl,
      });
    }
    return { ok: true };
  }
}
