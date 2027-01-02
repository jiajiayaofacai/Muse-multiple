import { describe, expect, it } from 'vitest';
import { I18N_DICTIONARIES, normalizeLanguage, t } from './index';

describe('i18n', () => {
  it('has symmetric non-empty keys for zh-CN and en-US', () => {
    const zhKeys = Object.keys(I18N_DICTIONARIES['zh-CN']).sort();
    const enKeys = Object.keys(I18N_DICTIONARIES['en-US']).sort();
    expect(enKeys).toEqual(zhKeys);
    for (const key of zhKeys) {
      expect(I18N_DICTIONARIES['zh-CN'][key as keyof typeof I18N_DICTIONARIES['zh-CN']].trim().length).toBeGreaterThan(0);
      expect(I18N_DICTIONARIES['en-US'][key as keyof typeof I18N_DICTIONARIES['en-US']].trim().length).toBeGreaterThan(0);
    }
  });

  it('normalizes language and translates keys cleanly', () => {
    expect(normalizeLanguage('en-US')).toBe('en-US');
    expect(normalizeLanguage('zh-CN')).toBe('zh-CN');
    expect(normalizeLanguage('fr-FR')).toBe('zh-CN');
    expect(normalizeLanguage(undefined)).toBe('zh-CN');
    expect(t('nav.settings', 'zh-CN')).toBe('设置');
    expect(t('nav.settings', 'en-US')).toBe('Settings');
  });
});
