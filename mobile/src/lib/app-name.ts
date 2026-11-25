/**
 * [INPUT]: 依赖 Intl 取系统语言，无外部依赖。
 * [OUTPUT]: 按系统语言给出应用名（中文「百智办公」，其余「MonkeyAI」）。
 * [POS]: JS 侧应用名的唯一来源；与 Android 的 res/values 下各语言 strings.xml 保持同一规则。
 * [PROTOCOL]: 改名时三处要同步：本文件、Android strings.xml、iOS InfoPlist.strings。
 */

/** 中文变体统一用中文名，与 Android 的 values-zh-rCN / rTW / rHK 三份资源一致。 */
import { OEM } from '../oem';
import { currentLocale, t } from '../i18n';

// 名字来自构建期 OEM 常量（Babel 内联的 APP_OEM_JSON）；默认 profile 仍是「百智办公 / MonkeyAI」。
export const NAME_ZH = OEM?.names['zh-CN'] ?? '百智办公';
export const NAME_DEFAULT = OEM?.names['en-US'] ?? 'MonkeyAI';

/**
 * 从 locale 推断应用名。
 *
 * 接受 `zh-CN`、`zh_Hans_CN`、`zh-Hant-TW` 等写法：Android 的 locale 用下划线，
 * BCP 47 用连字符，两边都要认。只判断语言子标签，不细分文种——三份中文资源同名。
 */
export function appNameForLocale(locale: string | null | undefined): string {
  if (!locale) return NAME_DEFAULT;
  const language = locale.toLowerCase().replace(/_/g, '-').split('-')[0];
  return language === 'zh' ? NAME_ZH : NAME_DEFAULT;
}

/**
 * 读取系统语言。
 *
 * Hermes 带 Intl，但不同平台对 resolvedOptions 的支持不完全一致，
 * 任何一步抛错都退回英文名，不让启动页因为取语言失败而崩掉。
 */
export function systemLocale(): string | null {
  try {
    const resolved = new Intl.DateTimeFormat().resolvedOptions().locale;
    return typeof resolved === 'string' && resolved ? resolved : null;
  } catch {
    return null;
  }
}

export function appName(): string {
  return appNameForLocale(OEM ? currentLocale() : systemLocale());
}

/** 欢迎页使用界面语言；未注入 profile 时保留原字典中的繁体等本地化名称。 */
export function welcomeAppName(): string {
  return OEM ? appNameForLocale(currentLocale()) : t('c7.appName');
}
