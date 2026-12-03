import { pageLanguage } from './languages';
import { isGlobalLocale, landingLinks } from './landing-content';
import { translator, type Messages } from './translate';
import groups from './islands.json';

const catalogs = import.meta.glob<Record<string, string>>('./locales/*.json', { eager: true, import: 'default' });

export function pageCopy(slug?: string) {
  const { code } = pageLanguage(slug);
  const messages = catalogs['./locales/' + code + '.json'];
  if (code !== 'zh-CN' && !messages) throw new Error('Missing landing locale: ' + code);
  const isGlobal = isGlobalLocale(code);
  const t = translator(messages ?? null);
  function copy(...names: (keyof typeof groups)[]): Messages {
    return messages ? Object.fromEntries(names.flatMap(name => groups[name].map(key => [key, t(key)]))) : null;
  }
  return { t, copy, isGlobal, links: landingLinks(code) };
}
