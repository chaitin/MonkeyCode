export const languages = [
  { code: 'en-US', path: 'en', label: 'English' },
  { code: 'zh-CN', path: '', label: '简体中文' },
  { code: 'ja-JP', path: 'ja', label: '日本語' },
  { code: 'zh-TW', path: 'zh-tw', label: '繁體中文' },
  { code: 'ko-KR', path: 'ko', label: '한국어' },
  { code: 'es-419', path: 'es-419', label: 'Español' },
  { code: 'fr-FR', path: 'fr', label: 'Français' },
  { code: 'de-DE', path: 'de', label: 'Deutsch' },
  { code: 'ru-RU', path: 'ru', label: 'Русский' },
  { code: 'ar', path: 'ar', label: 'العربية' },
] as const;

export type Language = typeof languages[number];
export type Locale = Language['code'];
export const preferenceKey = 'monkeyai-landing-language';
const byCode = (code: Locale) => languages.find(item => item.code === code)!;
export const defaultPage = byCode('zh-CN');
export const pageLanguage = (slug?: string) => languages.find(item => item.path === slug) ?? defaultPage;
export const homePath = (base: string, language: Language) =>
  base.replace(/\/?$/, '/') + (language.path ? language.path + '/' : '');

export const localizedPath = (base: string, language: Language, pathname: string) =>
  homePath(base, language) + (pathname.startsWith('/') ? pathname.slice(1) : pathname);

// Preserve the exact encoding of pairing parameters when removing the UI-only hint.
export function withoutLocaleHint(search: string) {
  const query = search.slice(1).split('&').filter(part => !/^_landingLocale(?:=|$)/.test(part)).join('&');
  return query ? '?' + query : '';
}

export function preferredLanguage(stored: string | null, browser: readonly string[]): Language {
  const saved = languages.find(item => item.code === stored);
  if (saved) return saved;
  for (const tag of browser) {
    const parts = tag.trim().toLowerCase().replaceAll('_', '-').split('-');
    if (parts[0] === 'zh') return parts.some(p => ['hant', 'tw', 'hk', 'mo'].includes(p)) ? byCode('zh-TW') : defaultPage;
    const match = languages.find(item => item.code.split('-')[0] === parts[0]);
    if (match) return match;
  }
  return byCode('en-US'); // Same unmatched-language fallback as the admin app.
}
