/**
 * [INPUT]: 依赖 locales/ 下九份界面资源，无运行时依赖（不引入 i18n 库）。
 * [OUTPUT]: Locale 类型与 LOCALES 列表、t()、useT()、useLocale()、setLocale()、跟随系统的默认语言。
 * [POS]: 移动端全部界面文案的唯一入口；组件与 lib 只调 t()，不再内联中文字面量。
 * [PROTOCOL]: 新增文案先写 locales/zh-CN.ts，再补齐另外八份；缺键回退 zh-CN。
 *             不依赖 Intl.PluralRules：鸿蒙 RNOH 未实现本地化日期/复数格式化，
 *             复数规则在本文件手写，三端行为一致。
 */

import { zhCN } from './locales/zh-CN';

/** 支持的界面语言。顺序即设置页的显示顺序：简中、繁中（台/港）、英、日、韩、法、泰、俄。 */
export type Locale =
  | 'zh-CN'
  | 'zh-HK'
  | 'zh-TW'
  | 'en-US'
  | 'ja-JP'
  | 'ko-KR'
  | 'fr-FR'
  | 'th-TH'
  | 'ru-RU';

export interface LocaleOption {
  value: Locale;
  /** 用该语言自己的写法显示，用户在列表里不必先看懂别的语言 */
  label: string;
  /** 给系统 / 上报用的 BCP 47 标签，与 value 一致，保留字段便于将来分叉 */
  tag: string;
}

export const LOCALES: readonly LocaleOption[] = [
  { value: 'zh-CN', label: '简体中文', tag: 'zh-CN' },
  { value: 'zh-TW', label: '繁體中文（台灣）', tag: 'zh-TW' },
  { value: 'zh-HK', label: '繁體中文（香港）', tag: 'zh-HK' },
  { value: 'en-US', label: 'English', tag: 'en-US' },
  { value: 'ja-JP', label: '日本語', tag: 'ja-JP' },
  { value: 'ko-KR', label: '한국어', tag: 'ko-KR' },
  { value: 'fr-FR', label: 'Français', tag: 'fr-FR' },
  { value: 'th-TH', label: 'ไทย', tag: 'th-TH' },
  { value: 'ru-RU', label: 'Русский', tag: 'ru-RU' },
];

export const DEFAULT_LOCALE: Locale = 'zh-CN';

const LOCALE_SET: Record<string, Locale> = Object.fromEntries(
  LOCALES.map(item => [item.value, item.value]),
);

/** 把磁盘上的任意字符串收窄成受支持的语言；认不出就回退简中。 */
export function asLocale(value: string | null | undefined): Locale {
  if (!value) return DEFAULT_LOCALE;
  return LOCALE_SET[value] ?? DEFAULT_LOCALE;
}

/**
 * 从系统语言推断界面语言。
 *
 * 只按语言子标签匹配，再按文种细分中文：zh-TW / zh-HK / zh-MO 走繁体，
 * 其余中文（zh、zh-CN、zh-SG…）走简体。其他语言认不出就是简中。
 */
export function localeForSystemTag(tag: string | null | undefined): Locale {
  if (!tag) return DEFAULT_LOCALE;
  const parts = tag.toLowerCase().replace(/_/g, '-').split('-');
  const language = parts[0];
  // 文种是四字母（Hant/Hans），地区是两字母（TW/HK/MO）或三字母（HKG）。
  // 不能把 parts[1] 直接当地区：zh-Hant-HK 的第二段是文种，地区在第三段。
  const script = parts.find(part => part.length === 4) ?? '';
  const region =
    parts.slice(1).find(part => part.length === 2 || part.length === 3) ?? '';
  switch (language) {
    case 'zh':
      if (script === 'hant' || region === 'tw' || region === 'hk' || region === 'mo') {
        return region === 'hk' || region === 'mo' ? 'zh-HK' : 'zh-TW';
      }
      return 'zh-CN';
    case 'en':
      return 'en-US';
    case 'ja':
      return 'ja-JP';
    case 'ko':
      return 'ko-KR';
    case 'fr':
      return 'fr-FR';
    case 'th':
      return 'th-TH';
    case 'ru':
      return 'ru-RU';
    default:
      return DEFAULT_LOCALE;
  }
}

/**
 * 读取系统语言。
 *
 * Hermes 带 Intl，但各平台对 resolvedOptions 的支持不一致，
 * 任何一步抛错都退回简中，不让界面因为取语言失败而空白。
 */
export function systemLocaleTag(): string | null {
  try {
    const resolved = new Intl.DateTimeFormat().resolvedOptions().locale;
    return typeof resolved === 'string' && resolved ? resolved : null;
  } catch {
    return null;
  }
}

/** 首次启动的默认语言：跟随系统。 */
export function initialLocale(): Locale {
  return localeForSystemTag(systemLocaleTag());
}

/* ---------------------------------------------------------------- 资源与查找 */

/** 一条文案：字符串，或按复数分档的对象（键为 one / few / many / other / zero）。 */
export type Message = string | Partial<Record<PluralForm, string>>;
export type PluralForm = 'zero' | 'one' | 'few' | 'many' | 'other';
export type Dictionary = { readonly [key: string]: Message | Dictionary };

interface LocalePack {
  readonly dict: Dictionary;
}

const PACKS: Record<Locale, LocalePack> = {
  'zh-CN': { dict: zhCN },
  // 其余语言在 locales/index.ts 里按需注册，避免首屏加载九份字典。
  'zh-TW': { dict: zhCN },
  'zh-HK': { dict: zhCN },
  'en-US': { dict: zhCN },
  'ja-JP': { dict: zhCN },
  'ko-KR': { dict: zhCN },
  'fr-FR': { dict: zhCN },
  'th-TH': { dict: zhCN },
  'ru-RU': { dict: zhCN },
};

/** 已注册的字典；initLocales() 把全部语言挂上，测试与首屏共用同一开关。 */
export function registerLocale(locale: Locale, dict: Dictionary): void {
  PACKS[locale] = { dict };
}

/* ---------------------------------------------------------------- 复数规则 */

/**
 * 复数档位。
 *
 * 不调 Intl.PluralRules：RNOH 的 Intl 只实现了日期的一部分，
 * 复数规则在这里按语言手写，结果与 BCP 47 的常见档位一致。
 * 中文、日文、韩文、泰文只有 other，词典里不必写多份。
 */
export function pluralForm(locale: Locale, count: number): PluralForm {
  const n = Math.abs(count);
  const isInteger = Number.isInteger(n);
  switch (locale) {
    case 'en-US':
      return n === 1 ? 'one' : 'other';
    case 'fr-FR':
      // 法语在 0 和 1 上都用单数
      return n === 0 || n === 1 ? 'one' : 'other';
    case 'ru-RU': {
      if (!isInteger) return 'other';
      const mod10 = n % 10;
      const mod100 = n % 100;
      if (mod10 === 1 && mod100 !== 11) return 'one';
      if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'few';
      return 'many';
    }
    default:
      return 'other';
  }
}

/* ---------------------------------------------------------------- 翻译核心 */

type Params = Record<string, string | number>;

function lookup(dict: Dictionary, path: string[]): Message | undefined {
  let node: Message | Dictionary | undefined = dict;
  for (const segment of path) {
    if (node == null || typeof node === 'string') return undefined;
    node = (node as Dictionary)[segment];
  }
  return node as Message | undefined;
}

const PLACEHOLDER = /\{(\w+)\}/g;

function interpolate(text: string, params: Params | undefined): string {
  if (!params) return text;
  return text.replace(PLACEHOLDER, (whole, name: string) => {
    const value = params[name];
    return value == null ? whole : String(value);
  });
}

function resolve(
  message: Message | undefined,
  locale: Locale,
  params: Params | undefined,
): string | undefined {
  if (message == null) return undefined;
  if (typeof message === 'string') return interpolate(message, params);
  const count = typeof params?.count === 'number' ? params.count : undefined;
  if (count === undefined) return undefined;
  const form = pluralForm(locale, count);
  const picked =
    message[form] ?? message.other ?? message.many ?? message.one ?? undefined;
  return picked == null ? undefined : interpolate(picked, params);
}

let current: Locale = DEFAULT_LOCALE;
const listeners = new Set<() => void>();

export function currentLocale(): Locale {
  return current;
}

export function setLocale(locale: Locale): void {
  if (current === locale) return;
  current = locale;
  listeners.forEach(listener => listener());
}

export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * 取一条文案。
 *
 * 缺键时按顺序回退：当前语言 → 简中 → 键名本身。
 * 回退到键名能让漏翻的条目在界面上暴露出来，而不是显示空白。
 */
export function t(key: string, params?: Params): string {
  const path = key.split('.');
  const own = resolve(lookup(PACKS[current].dict, path), current, params);
  if (own != null) return own;
  if (current !== DEFAULT_LOCALE) {
    const fallback = resolve(lookup(PACKS[DEFAULT_LOCALE].dict, path), DEFAULT_LOCALE, params);
    if (fallback != null) return fallback;
  }
  return key;
}

/** 该键是否有翻译；用于测试与缺失检查，不在界面里用。 */
export function hasKey(key: string, locale: Locale = current): boolean {
  return lookup(PACKS[locale].dict, key.split('.')) != null;
}
