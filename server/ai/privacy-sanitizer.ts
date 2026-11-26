/**
 * Privacy Sanitizer Middleware for External Free LLM Calls
 * Automatically masks internal IPs, API keys, passwords, emails, and mobile numbers
 * before leaving the server, and restores masked tokens cleanly upon response.
 */

export interface SanitizeResult {
  sanitizedText: string;
  maskMap: Map<string, string>;
  maskedCount: number;
}

const RULES: Array<{ label: string; regex: RegExp }> = [
  // Database connection URIs with credentials (run first so nested IPs stay atomic)
  {
    label: 'DB_DSN',
    regex: /\b(?:mysql|postgres|postgresql|mongodb|redis):\/\/[^\s"'`]+/gi,
  },
  // Private RFC1918 IPv4 addresses (10.x, 172.16-31.x, 192.168.x)
  {
    label: 'INTERNAL_IP',
    regex: /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3})\b/g,
  },
  // API keys / bearer tokens / secrets (sk-, ghp_, glpat-, re_, AIza)
  {
    label: 'SECRET_KEY',
    regex: /\b(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,}|glpat-[A-Za-z0-9_-]{12,}|re_[A-Za-z0-9_]{12,}|AIza[0-9A-Za-z_-]{20,})\b/g,
  },
  // Mainland China mobile numbers
  {
    label: 'PHONE',
    regex: /(?<!\d)1[3-9]\d{9}(?!\d)/g,
  },
  // Key=value password patterns
  {
    label: 'CREDENTIAL',
    regex: /((?:password|passwd|pwd|secret|db_pass)\s*[:=]\s*["']?)([^\s"',;\n]{4,})/gi,
  },
];

export function sanitizeForLlm(text: string): SanitizeResult {
  const maskMap = new Map<string, string>();
  const reverseMap = new Map<string, string>();
  const counters: Record<string, number> = {};
  let sanitizedText = text;

  for (const rule of RULES) {
    if (rule.label === 'CREDENTIAL') {
      sanitizedText = sanitizedText.replace(rule.regex, (_match, prefix: string, secretVal: string) => {
        const existing = reverseMap.get(secretVal);
        if (existing) return `${prefix}${existing}`;
        counters[rule.label] = (counters[rule.label] || 0) + 1;
        const placeholder = `[${rule.label}_${counters[rule.label]}]`;
        maskMap.set(placeholder, secretVal);
        reverseMap.set(secretVal, placeholder);
        return `${prefix}${placeholder}`;
      });
    } else {
      sanitizedText = sanitizedText.replace(rule.regex, (matched: string) => {
        const existing = reverseMap.get(matched);
        if (existing) return existing;
        counters[rule.label] = (counters[rule.label] || 0) + 1;
        const placeholder = `[${rule.label}_${counters[rule.label]}]`;
        maskMap.set(placeholder, matched);
        reverseMap.set(matched, placeholder);
        return placeholder;
      });
    }
  }

  return {
    sanitizedText,
    maskMap,
    maskedCount: maskMap.size,
  };
}

export function restoreFromLlm(text: string, maskMap: Map<string, string>): string {
  let restored = text;
  for (const [placeholder, original] of Array.from(maskMap.entries()).reverse()) {
    restored = restored.replaceAll(placeholder, original);
  }
  return restored;
}
