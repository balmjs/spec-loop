import { describe, it, expect } from 'vitest';
import { sanitizeForLlm, restoreFromLlm } from '../server/ai/privacy-sanitizer.js';

describe('PrivacySanitizer', () => {
  it('masks internal IPs, API keys, DB DSNs, phone numbers, and credentials, then restores them losslessly', () => {
    const raw = [
      '内网网关地址：192.168.10.25 和 10.0.1.9',
      '数据库连接：postgres://admin:secret123@10.0.1.9:5432/prod',
      'Resend 密钥：re_1234567890abcdef',
      '测试联系人手机：13812345678',
      'db_pass=MyUltraSecret99',
    ].join('\n');

    const { sanitizedText, maskMap, maskedCount } = sanitizeForLlm(raw);

    expect(maskedCount).toBeGreaterThanOrEqual(5);
    expect(sanitizedText).not.toContain('192.168.10.25');
    expect(sanitizedText).not.toContain('10.0.1.9');
    expect(sanitizedText).not.toContain('re_1234567890abcdef');
    expect(sanitizedText).not.toContain('13812345678');
    expect(sanitizedText).not.toContain('MyUltraSecret99');
    expect(sanitizedText).toContain('[INTERNAL_IP_1]');
    expect(sanitizedText).toContain('[SECRET_KEY_1]');
    expect(sanitizedText).toContain('[PHONE_1]');

    const restored = restoreFromLlm(sanitizedText, maskMap);
    expect(restored).toBe(raw);
  });
});
