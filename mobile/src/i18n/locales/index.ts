/**
 * [INPUT]: 无外部依赖。
 * [OUTPUT]: 把 i18n 核心的全部语言注册进运行时，并导出简中键树。
 * [POS]: 语言资源的装配点；新增语言时只改这里和 locales/ 下的文件。
 * 九份字典共享键与插值，缺键时回退简中。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

import { registerLocale, type Dictionary, type Locale } from '../index';
import { zhCN } from './zh-CN';
import { zhTW } from './zh-TW';
import { zhHK } from './zh-HK';
import { enUS } from './en-US';
import { jaJP } from './ja-JP';
import { koKR } from './ko-KR';
import { frFR } from './fr-FR';
import { thTH } from './th-TH';
import { ruRU } from './ru-RU';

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

let installed = false;

/**
 * 注册全部字典。
 *
 * 幂等：App 启动、测试与语言切换各调一次都不会重复注册。
 * 单独一个函数而不是模块副作用，方便测试只注册需要的语言。
 */
export function installLocales(): void {
  if (installed) return;
  for (const [locale, dict] of Object.entries(PACKS)) {
    registerLocale(locale as Locale, dict);
  }
  installed = true;
}

export { zhCN };
