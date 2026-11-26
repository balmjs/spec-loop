import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  ALL_IM_EVENTS,
  buildImWebhookRequest,
  parseProjectImConfig,
  redactImConfig,
  sendImNotification,
  signDingTalkWebhook,
  signFeishuWebhook,
  signGenericWebhook,
  validateImConfig,
  validateOutboundWebhookUrl,
  type ImDispatchMessage,
} from '../server/services/im-notifier.js';
import type { ProjectImConfig } from '../server/types.js';

const SAMPLE_MSG: ImDispatchMessage = {
  eventType: 'qa_rejected',
  projectId: 'PROJ-1',
  projectName: 'Checkout Portal',
  taskId: 'TSK-42',
  targetStage: 'qa_testing',
  fallbackTitle: 'Fallback',
  fallbackContent: 'Fallback body',
  taskUrl: 'https://specloop.example.com/tasks/TSK-42',
  meta: {
    taskTitle: 'One-click Checkout <v2>',
    actorName: 'Zoe QA',
    qaItemTitle: 'Mobile button alignment',
    testerNote: 'Overlaps footer on 375px & iOS Safari',
  },
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Global IM Notifier Engine', () => {
  it('blocks loopback, RFC1918, cloud-metadata, and IPv4-mapped IPv6 SSRF targets unless opted in', () => {
    const blocked = [
      'http://127.0.0.1:8080/hook',
      'http://localhost:3000/hook',
      'http://169.254.169.254/latest/meta-data/',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://10.0.0.5/webhook',
      'http://172.16.1.10/webhook',
      'http://192.168.1.1/webhook',
      'http://[::1]:8080/hook',
      'http://[::ffff:127.0.0.1]/hook',
      'http://n8n.local/webhook',
      'file:///etc/passwd',
    ];
    for (const url of blocked) {
      expect(validateOutboundWebhookUrl(url, false).ok).toBe(false);
    }

    // Public endpoints pass by default
    expect(validateOutboundWebhookUrl('https://hooks.slack.com/services/T1/B1/abc', false).ok).toBe(true);
    expect(validateOutboundWebhookUrl('https://feishu.mycorp.com/hook/xyz', false).ok).toBe(true);

    // Intranet URLs pass when ALLOW_PRIVATE_WEBHOOKS=true
    expect(validateOutboundWebhookUrl('http://192.168.1.50:5678/webhook/specloop', true).ok).toBe(true);
    expect(validateOutboundWebhookUrl('http://127.0.0.1:5678/webhook', true).ok).toBe(true);
    // Non-http schemes still rejected even when private allowed
    expect(validateOutboundWebhookUrl('file:///etc/passwd', true).ok).toBe(false);
  });

  it('parses legacy im_webhook_url cleanly and redacts credentials for non-owners', () => {
    const inferred = parseProjectImConfig('{}', 'https://hooks.slack.com/services/T1/B2/SECRET');
    expect(inferred.provider).toBe('slack');
    expect(inferred.webhookUrl).toBe('https://hooks.slack.com/services/T1/B2/SECRET');
    expect(inferred.locale).toBe('en');
    expect(inferred.events).toEqual(ALL_IM_EVENTS);

    const tgConfig: ProjectImConfig = {
      provider: 'telegram',
      webhookUrl: '',
      botToken: '123456:AAH_SECRET_TOKEN_VALUE',
      chatId: '-10099887766',
      topicId: '7',
      signingSecret: 'unused',
      locale: 'en',
      events: ['qa_rejected', 'release_deployed'],
    };
    const redacted = redactImConfig(tgConfig);
    expect(redacted).toEqual({
      provider: 'telegram',
      configured: true,
      locale: 'en',
      events: ['qa_rejected', 'release_deployed'],
    });
    expect((redacted as any).botToken).toBeUndefined();
    expect((redacted as any).webhookUrl).toBeUndefined();
    expect((redacted as any).signingSecret).toBeUndefined();
  });

  it('builds native rich payloads for Slack, Discord, Telegram (HTML escaped + topic), Feishu (signed), DingTalk (signed), WeCom, and Generic (HMAC header)', async () => {
    const fixedNow = 1730000000000;

    // 1. Slack Block Kit (EN)
    const slackReq = await buildImWebhookRequest(
      {
        provider: 'slack',
        webhookUrl: 'https://hooks.slack.com/services/T/B/X',
        botToken: '',
        chatId: '',
        topicId: '',
        signingSecret: '',
        locale: 'en',
        events: ALL_IM_EVENTS,
      },
      SAMPLE_MSG,
      fixedNow
    );
    expect(slackReq.bodyObj.text).toContain('[SpecLoop]');
    expect(slackReq.bodyObj.text).toContain('QA Rejected');
    expect(slackReq.bodyObj.blocks[0].type).toBe('header');
    expect(slackReq.bodyObj.blocks[1].text.text).toContain(
      '<https://specloop.example.com/tasks/TSK-42|Open Task in SpecLoop>'
    );

    // 2. Discord color-coded Embed
    const discordReq = await buildImWebhookRequest(
      {
        provider: 'discord',
        webhookUrl: 'https://discord.com/api/webhooks/111/tok',
        botToken: '',
        chatId: '',
        topicId: '',
        signingSecret: '',
        locale: 'en',
        events: ALL_IM_EVENTS,
      },
      SAMPLE_MSG,
      fixedNow
    );
    expect(discordReq.bodyObj.embeds).toHaveLength(1);
    expect(discordReq.bodyObj.embeds[0].color).toBe(0xef4444); // red for qa_rejected
    expect(discordReq.bodyObj.embeds[0].url).toBe('https://specloop.example.com/tasks/TSK-42');

    // 3. Telegram HTML escaped + message_thread_id
    const tgReq = await buildImWebhookRequest(
      {
        provider: 'telegram',
        webhookUrl: '',
        botToken: '123456:AAH_VALID_TOKEN_12345',
        chatId: '-1001234567890',
        topicId: '99',
        signingSecret: '',
        locale: 'en',
        events: ALL_IM_EVENTS,
      },
      SAMPLE_MSG,
      fixedNow
    );
    expect(tgReq.url).toBe('https://api.telegram.org/bot123456:AAH_VALID_TOKEN_12345/sendMessage');
    expect(tgReq.bodyObj.parse_mode).toBe('HTML');
    expect(tgReq.bodyObj.chat_id).toBe('-1001234567890');
    expect(tgReq.bodyObj.message_thread_id).toBe(99);
    expect(tgReq.bodyObj.text).toContain('&lt;v2&gt;');
    expect(tgReq.bodyObj.text).toContain('&amp; iOS Safari');

    // 4. Feishu Interactive Card + HMAC-SHA256 signing (zh-CN)
    const feishuReq = await buildImWebhookRequest(
      {
        provider: 'feishu',
        webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/abc',
        botToken: '',
        chatId: '',
        topicId: '',
        signingSecret: 'feishu-secret-key',
        locale: 'zh-CN',
        events: ALL_IM_EVENTS,
      },
      SAMPLE_MSG,
      fixedNow
    );
    expect(feishuReq.bodyObj.msg_type).toBe('interactive');
    expect(feishuReq.bodyObj.card.header.template).toBe('red');
    expect(feishuReq.bodyObj.card.header.title.content).toContain('测试打回');
    expect(feishuReq.bodyObj.timestamp).toBe('1730000000');
    expect(feishuReq.bodyObj.sign).toBe(await signFeishuWebhook('1730000000', 'feishu-secret-key'));

    // 5. DingTalk Markdown + URL HMAC-SHA256 signing
    const dtReq = await buildImWebhookRequest(
      {
        provider: 'dingtalk',
        webhookUrl: 'https://oapi.dingtalk.com/robot/send?access_token=tok123',
        botToken: '',
        chatId: '',
        topicId: '',
        signingSecret: 'SEC_ding_secret',
        locale: 'zh-CN',
        events: ALL_IM_EVENTS,
      },
      SAMPLE_MSG,
      fixedNow
    );
    expect(dtReq.bodyObj.msgtype).toBe('markdown');
    expect(dtReq.url).toContain(`timestamp=${fixedNow}`);
    expect(dtReq.url).toContain(`sign=${await signDingTalkWebhook(String(fixedNow), 'SEC_ding_secret')}`);

    // 6. WeCom Markdown
    const wecomReq = await buildImWebhookRequest(
      {
        provider: 'wecom',
        webhookUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=k1',
        botToken: '',
        chatId: '',
        topicId: '',
        signingSecret: '',
        locale: 'zh-CN',
        events: ALL_IM_EVENTS,
      },
      SAMPLE_MSG,
      fixedNow
    );
    expect(wecomReq.bodyObj.msgtype).toBe('markdown');
    expect(wecomReq.bodyObj.markdown.content).toContain('[SpecLoop]');
    expect(wecomReq.bodyObj.markdown.content).toContain('https://specloop.example.com/tasks/TSK-42');

    // 7. Generic JSON + X-SpecLoop-Signature-256
    const genericReq = await buildImWebhookRequest(
      {
        provider: 'generic',
        webhookUrl: 'https://n8n.example.com/webhook/specloop',
        botToken: '',
        chatId: '',
        topicId: '',
        signingSecret: 'whsec_custom',
        locale: 'en',
        events: ALL_IM_EVENTS,
      },
      SAMPLE_MSG,
      fixedNow
    );
    expect(genericReq.bodyObj.source).toBe('specloop');
    expect(genericReq.bodyObj.eventType).toBe('qa_rejected');
    expect(genericReq.headers['X-SpecLoop-Event']).toBe('qa_rejected');
    expect(genericReq.headers['X-SpecLoop-Timestamp']).toBe('1730000000');
    expect(genericReq.headers['X-SpecLoop-Signature-256']).toBe(
      await signGenericWebhook('1730000000', 'whsec_custom', genericReq.rawBody)
    );
  });

  it('respects event subscription filters and handles Slack plain "ok", Discord 204, and Telegram ok:false responses', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('hooks.slack.com')) {
        return new Response('ok', { status: 200, headers: { 'Content-Type': 'text/plain' } });
      }
      if (url.includes('discord.com')) {
        return new Response(null, { status: 204 });
      }
      if (url.includes('api.telegram.org')) {
        return new Response(
          JSON.stringify({ ok: false, error_code: 400, description: 'Bad Request: chat not found' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 200 });
    });

    // Unsubscribed event skips network call completely
    const skipped = await sendImNotification(
      {
        provider: 'slack',
        webhookUrl: 'https://hooks.slack.com/services/T/B/X',
        botToken: '',
        chatId: '',
        topicId: '',
        signingSecret: '',
        locale: 'en',
        events: ['release_deployed'],
      },
      SAMPLE_MSG
    );
    expect(skipped.ok).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Slack plain text "ok" succeeds
    const slackRes = await sendImNotification(
      {
        provider: 'slack',
        webhookUrl: 'https://hooks.slack.com/services/T/B/X',
        botToken: '',
        chatId: '',
        topicId: '',
        signingSecret: '',
        locale: 'en',
        events: ALL_IM_EVENTS,
      },
      SAMPLE_MSG
    );
    expect(slackRes.ok).toBe(true);

    // Discord 204 No Content succeeds
    const discordRes = await sendImNotification(
      {
        provider: 'discord',
        webhookUrl: 'https://discord.com/api/webhooks/1/tok',
        botToken: '',
        chatId: '',
        topicId: '',
        signingSecret: '',
        locale: 'en',
        events: ALL_IM_EVENTS,
      },
      SAMPLE_MSG
    );
    expect(discordRes.ok).toBe(true);

    // Telegram HTTP 200 with ok:false surfaces exact error description
    const tgRes = await sendImNotification(
      {
        provider: 'telegram',
        webhookUrl: '',
        botToken: '123456:AAH_VALID_TOKEN_12345',
        chatId: '-100999',
        topicId: '',
        signingSecret: '',
        locale: 'en',
        events: ALL_IM_EVENTS,
      },
      SAMPLE_MSG
    );
    expect(tgRes.ok).toBe(false);
    expect(tgRes.error).toContain('chat not found');

    // Invalid Telegram token fails validation without hitting network
    expect(
      validateImConfig({
        provider: 'telegram',
        webhookUrl: '',
        botToken: 'bad-token-without-colon',
        chatId: '-100999',
        topicId: '',
        signingSecret: '',
        locale: 'en',
        events: ALL_IM_EVENTS,
      }).ok
    ).toBe(false);
  });
});
