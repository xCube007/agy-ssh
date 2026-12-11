import { describe, expect, it } from 'vitest';
import {
  MESSAGES,
  detectLocale,
  t,
  type MessageKey,
} from '../src/ui/i18n.js';

function extractPlaceholders(template: string): string[] {
  const matches = [...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
  return [...new Set(matches)].sort();
}

describe('UI i18n detectLocale', () => {
  it('detects Chinese locales starting with zh (case-insensitive)', () => {
    expect(detectLocale('zh-CN')).toBe('zh');
    expect(detectLocale('zh-Hans')).toBe('zh');
    expect(detectLocale('zh-TW')).toBe('zh');
    expect(detectLocale('ZH-HK')).toBe('zh');
    expect(detectLocale('  zh  ')).toBe('zh');
  });

  it('defaults non-Chinese and missing locales to English', () => {
    expect(detectLocale('en-US')).toBe('en');
    expect(detectLocale('en')).toBe('en');
    expect(detectLocale('ja-JP')).toBe('en');
    expect(detectLocale('de-DE')).toBe('en');
    expect(detectLocale(undefined)).toBe('en');
    expect(detectLocale(null, null)).toBe('en');
  });

  it('prefers hostLocale over navLocale and falls back to navLocale when hostLocale is blank', () => {
    expect(detectLocale('en-US', 'zh-CN')).toBe('en');
    expect(detectLocale('zh-CN', 'en-US')).toBe('zh');
    expect(detectLocale('', 'zh-TW')).toBe('zh');
    expect(detectLocale(undefined, 'zh-Hans')).toBe('zh');
    expect(detectLocale(null, 'ja-JP')).toBe('en');
  });
});

describe('UI i18n message catalog parity', () => {
  it('has 100% identical key sets between en and zh with zero empty strings', () => {
    const enKeys = Object.keys(MESSAGES.en).sort();
    const zhKeys = Object.keys(MESSAGES.zh).sort();

    expect(enKeys.length).toBeGreaterThan(100);
    expect(zhKeys).toEqual(enKeys);

    for (const key of enKeys as MessageKey[]) {
      expect(MESSAGES.en[key].trim().length, `empty en key: ${key}`).toBeGreaterThan(0);
      expect(MESSAGES.zh[key].trim().length, `empty zh key: ${key}`).toBeGreaterThan(0);
    }
  });

  it('has identical {placeholder} variables across en and zh for every key', () => {
    const keys = Object.keys(MESSAGES.en) as MessageKey[];
    for (const key of keys) {
      const enVars = extractPlaceholders(MESSAGES.en[key]);
      const zhVars = extractPlaceholders(MESSAGES.zh[key]);
      expect(zhVars, `placeholder mismatch on key "${key}"`).toEqual(enVars);
    }
  });

  it('interpolates variables cleanly via t()', () => {
    expect(t('en', 'servers.testOk', { ms: 42 })).toBe('Connected (42 ms)');
    expect(t('zh', 'servers.testOk', { ms: 42 })).toBe('连接成功 (42 ms)');
    expect(t('en', 'modal.editTitle', { alias: 'prod-web' })).toBe('Edit Server · prod-web');
    expect(t('zh', 'modal.editTitle', { alias: 'prod-web' })).toBe('编辑服务器 · prod-web');
    expect(t('en', 'err.emptyResponse', {})).toBe('Tool {name} returned an empty response');
  });
});
