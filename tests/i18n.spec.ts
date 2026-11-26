import { describe, it, expect, beforeEach } from 'vitest';
import {
  currentLocale,
  messages,
  resolveLocaleFromLanguage,
  setLocale,
  toggleLocale,
  t,
} from '../src/scripts/utils/i18n.js';

describe('SpecLoop Bilingual i18n', () => {
  beforeEach(() => {
    setLocale('en');
  });

  it('follows browser default language (zh* -> zh-CN) and falls back to en for other locales', () => {
    expect(resolveLocaleFromLanguage('zh-CN')).toBe('zh-CN');
    expect(resolveLocaleFromLanguage('zh-TW')).toBe('zh-CN');
    expect(resolveLocaleFromLanguage('zh')).toBe('zh-CN');
    expect(resolveLocaleFromLanguage('en-US')).toBe('en');
    expect(resolveLocaleFromLanguage('ja-JP')).toBe('en');
    expect(resolveLocaleFromLanguage('fr-FR')).toBe('en');
    expect(resolveLocaleFromLanguage('')).toBe('en');
    expect(resolveLocaleFromLanguage(undefined)).toBe('en');
  });

  it('toggles cleanly between en and zh-CN', () => {
    expect(currentLocale.value).toBe('en');
    expect(t('navBoard')).toBe('Task Board');
    expect(t('langToggleLabel')).toBe('中文');

    toggleLocale();
    expect(currentLocale.value).toBe('zh-CN');
    expect(t('navBoard')).toBe('任务看板');
    expect(t('langToggleLabel')).toBe('EN');

    toggleLocale();
    expect(currentLocale.value).toBe('en');
  });

  it('maintains 100% key and value-type parity between en and zh-CN dictionaries', () => {
    const enKeys = Object.keys(messages.en).sort();
    const zhKeys = Object.keys(messages['zh-CN']).sort();
    expect(zhKeys).toEqual(enKeys);

    for (const key of enKeys as Array<keyof typeof messages.en>) {
      const enVal = messages.en[key];
      const zhVal = messages['zh-CN'][key];
      expect(typeof zhVal, `Type mismatch for i18n key "${key}"`).toBe(typeof enVal);
      if (typeof enVal === 'string') {
        expect(enVal.trim().length, `Empty en value for "${key}"`).toBeGreaterThan(0);
        expect((zhVal as string).trim().length, `Empty zh-CN value for "${key}"`).toBeGreaterThan(0);
      }
    }
  });
});
