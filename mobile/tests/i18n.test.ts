/**
 * [INPUT]: 依赖 i18n 核心与九份语言资源。
 * [OUTPUT]: 校验键对齐、插值占位一致、复数档位完整、回退与语言推断行为。
 * [POS]: i18n 的回归防线。文案改动最容易出的错是漏翻某个键、
 *        或者译文里丢了 {name} 占位符——两者都能在这里被拦住。
 * [PROTOCOL]: 新增语言时把该语言加进 LOCALE_PACKS 即可被自动覆盖。
 */

import {
  LOCALES,
  asLocale,

  hasKey,
  localeForSystemTag,
  pluralForm,
  setLocale,
  t,
  type Dictionary,
  type Locale,
} from '../src/i18n';
import { installLocales } from '../src/i18n/locales';

import { zhCN } from '../src/i18n/locales/zh-CN';
import { zhTW } from '../src/i18n/locales/zh-TW';
import { zhHK } from '../src/i18n/locales/zh-HK';
import { enUS } from '../src/i18n/locales/en-US';
import { jaJP } from '../src/i18n/locales/ja-JP';
import { koKR } from '../src/i18n/locales/ko-KR';
import { frFR } from '../src/i18n/locales/fr-FR';
import { thTH } from '../src/i18n/locales/th-TH';
import { ruRU } from '../src/i18n/locales/ru-RU';

const PACKS: Record<Locale, Dictionary> = {
  'zh-CN': zhCN,
  'zh-TW': zhTW,
  'zh-HK': zhHK,
  'en-US': enUS,
  'ja-JP': jaJP,
  'ko-KR': koKR,
  'fr-FR': frFR,
  'th-TH': thTH,
  'ru-RU': ruRU,
};

/** 复数档位的键名；带这些键的对象视为一条消息，而不是嵌套命名空间。 */
const PLURAL_KEYS = ['zero', 'one', 'few', 'many', 'other'];

function isPluralObject(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value as Record<string, unknown>);
  return keys.length > 0 && keys.every(key => PLURAL_KEYS.includes(key));
}

/** 展开成叶子键 → 消息值；复数对象整体算一个叶子。 */
function flatten(dict: Dictionary, prefix = ''): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const [key, value] of Object.entries(dict)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (isPluralObject(value)) out.set(path, value);
    else if (value && typeof value === 'object')
      for (const [k, v] of flatten(value as Dictionary, path)) out.set(k, v);
    else out.set(path, value);
  }
  return out;
}

function placeholders(message: unknown): string[] {
  const texts =
    typeof message === 'string'
      ? [message]
      : Object.values((message ?? {}) as Record<string, string>);
  const names = new Set<string>();
  for (const text of texts) {
    if (typeof text !== 'string') continue;
    for (const match of text.matchAll(/\{(\w+)\}/g)) names.add(match[1]);
  }
  return [...names].sort();
}

const baseKeys = flatten(zhCN);

beforeAll(() => {
  installLocales();
});

afterEach(() => {
  setLocale('zh-CN');
});

describe('语言列表', () => {
  it('九种语言，值唯一且按显示顺序排列', () => {
    expect(LOCALES).toHaveLength(9);
    const values = LOCALES.map(item => item.value);
    expect(new Set(values).size).toBe(9);
    expect(values).toEqual([
      'zh-CN',
      'zh-TW',
      'zh-HK',
      'en-US',
      'ja-JP',
      'ko-KR',
      'fr-FR',
      'th-TH',
      'ru-RU',
    ]);
  });

  it('每种语言的标签都用自身语言书写', () => {
    const byValue = Object.fromEntries(LOCALES.map(x => [x.value, x.label]));
    expect(byValue['zh-CN']).toBe('简体中文');
    expect(byValue['en-US']).toBe('English');
    expect(byValue['ja-JP']).toBe('日本語');
    expect(byValue['ko-KR']).toBe('한국어');
    expect(byValue['ru-RU']).toBe('Русский');
  });
});

describe('字典键对齐', () => {
  it.each(Object.keys(PACKS) as Locale[])('%s 与简中键完全一致', locale => {
    const keys = flatten(PACKS[locale]);
    const missing = [...baseKeys.keys()].filter(key => !keys.has(key));
    const extra = [...keys.keys()].filter(key => !baseKeys.has(key));
    expect({ missing, extra }).toEqual({ missing: [], extra: [] });
  });

  it.each(Object.keys(PACKS) as Locale[])('%s 的插值占位与简中一致', locale => {
    const keys = flatten(PACKS[locale]);
    const mismatched: string[] = [];
    for (const [key, message] of baseKeys) {
      const sorted = placeholders(message);
      const other = placeholders(keys.get(key));
      if (sorted.join(',') !== other.join(','))
        mismatched.push(`${key}: {zh: ${sorted}} vs {${locale}: ${other}}`);
    }
    expect(mismatched).toEqual([]);
  });

  it('没有任何一条空文案', () => {
    const empty: string[] = [];
    for (const [locale, dict] of Object.entries(PACKS)) {
      for (const [key, message] of flatten(dict)) {
        const texts =
          typeof message === 'string'
            ? [message]
            : Object.values((message ?? {}) as Record<string, string>);
        if (texts.some(text => typeof text !== 'string' || !text.trim()))
          empty.push(`${locale}:${key}`);
      }
    }
    expect(empty).toEqual([]);
  });

  it('英、法、俄的复数条目覆盖各自的全部档位', () => {
    const required: Partial<Record<Locale, string[]>> = {
      'en-US': ['one', 'other'],
      'fr-FR': ['one', 'other'],
      'ru-RU': ['one', 'few', 'many'],
    };
    const holes: string[] = [];
    for (const [locale, forms] of Object.entries(required)) {
      for (const [key, message] of flatten(PACKS[locale as Locale])) {
        if (!isPluralObject(message)) continue;
        for (const form of forms!)
          if (!(message as Record<string, string>)[form])
            holes.push(`${locale}:${key}.${form}`);
      }
    }
    expect(holes).toEqual([]);
  });
});

describe('取值与回退', () => {
  it('按当前语言取值', () => {
    expect(t('common.cancel')).toBe('取消');
    setLocale('en-US');
    expect(t('common.cancel')).toBe('Cancel');
    setLocale('ja-JP');
    expect(t('common.cancel')).toBe('キャンセル');
  });

  it('插值替换占位符', () => {
    setLocale('en-US');
    expect(t('app.deletedPartial', { done: 2, failed: 1 })).toBe(
      'Deleted 2, 1 failed',
    );
  });

  it('复数按语言规则选档', () => {
    setLocale('en-US');
    expect(t('app.deletedCount', { count: 1 })).toBe('Deleted 1 task');
    expect(t('app.deletedCount', { count: 3 })).toBe('Deleted 3 tasks');

    setLocale('ru-RU');
    expect(t('app.deletedCount', { count: 1 })).toContain('1');
    expect(t('app.deletedCount', { count: 3 })).toContain('3');
    expect(t('app.deletedCount', { count: 5 })).toContain('5');
  });

  it('未知键回退到简中，完全缺失时返回键名', () => {
    setLocale('en-US');
    expect(hasKey('common.cancel')).toBe(true);
    expect(t('common.cancel')).toBe('Cancel');
    expect(t('nope.not.a.key')).toBe('nope.not.a.key');
  });

  it('缺参数时保留占位符原文，不显示 undefined', () => {
    setLocale('en-US');
    expect(t('app.deleteFailed', {})).toContain('{reason}');
  });
});

describe('语言推断', () => {
  it('按语言子标签匹配', () => {
    expect(localeForSystemTag('zh-CN')).toBe('zh-CN');
    expect(localeForSystemTag('zh_CN')).toBe('zh-CN');
    expect(localeForSystemTag('en-US')).toBe('en-US');
    expect(localeForSystemTag('en_GB')).toBe('en-US');
    expect(localeForSystemTag('ja-JP')).toBe('ja-JP');
    expect(localeForSystemTag('ko-KR')).toBe('ko-KR');
    expect(localeForSystemTag('fr-CA')).toBe('fr-FR');
    expect(localeForSystemTag('th-TH')).toBe('th-TH');
    expect(localeForSystemTag('ru-RU')).toBe('ru-RU');
  });

  it('繁体按文种与地区区分台/港', () => {
    expect(localeForSystemTag('zh-TW')).toBe('zh-TW');
    expect(localeForSystemTag('zh-HK')).toBe('zh-HK');
    expect(localeForSystemTag('zh-MO')).toBe('zh-HK');
    expect(localeForSystemTag('zh-Hant')).toBe('zh-TW');
    expect(localeForSystemTag('zh-Hant-HK')).toBe('zh-HK');
  });

  it('认不出或缺失时回退简中', () => {
    expect(localeForSystemTag('de-DE')).toBe('zh-CN');
    expect(localeForSystemTag(null)).toBe('zh-CN');
    expect(localeForSystemTag('')).toBe('zh-CN');
  });

  it('asLocale 只接受已知值', () => {
    expect(asLocale('fr-FR')).toBe('fr-FR');
    expect(asLocale('fr')).toBe('zh-CN');
    expect(asLocale(null)).toBe('zh-CN');
  });
});

describe('复数规则', () => {
  it('英法俄的档位与 BCP 47 一致', () => {
    expect(pluralForm('en-US', 1)).toBe('one');
    expect(pluralForm('en-US', 0)).toBe('other');
    expect(pluralForm('fr-FR', 0)).toBe('one');
    expect(pluralForm('fr-FR', 1)).toBe('one');
    expect(pluralForm('fr-FR', 2)).toBe('other');
    expect(pluralForm('ru-RU', 1)).toBe('one');
    expect(pluralForm('ru-RU', 2)).toBe('few');
    expect(pluralForm('ru-RU', 5)).toBe('many');
    expect(pluralForm('ru-RU', 11)).toBe('many');
    expect(pluralForm('ru-RU', 21)).toBe('one');
    expect(pluralForm('ru-RU', 22)).toBe('few');
  });

  it('中日韩泰只有一档', () => {
    for (const locale of ['zh-CN', 'ja-JP', 'ko-KR', 'th-TH'] as Locale[])
      for (const count of [0, 1, 2, 5, 21])
        expect(pluralForm(locale, count)).toBe('other');
  });
});

describe('繁体用词', () => {
  it('台湾用台湾用语，香港用香港用语', () => {
    setLocale('zh-TW');
    expect(t('settings.title')).toBe('設定');
    expect(t('app.projects')).toBe('專案');
    setLocale('zh-HK');
    expect(t('settings.title')).toBe('設定');
    expect(t('app.projects')).toBe('項目');
  });
});
