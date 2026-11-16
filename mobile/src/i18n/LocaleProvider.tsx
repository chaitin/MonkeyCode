/**
 * [INPUT]: 依赖 i18n 核心与 store/ui 的语言偏好。
 * [OUTPUT]: useT()、useLocale()、LocaleProvider 与 setAppLocale()（写偏好并切换）。
 * [POS]: React 与 i18n 核心之间的唯一桥。t() 本身是稳定引用，语言变化靠
 *         useSyncExternalStore 订阅触发重渲染；测试不套 Provider 也能取到文案。
 * [PROTOCOL]: 语言是普通 UI 偏好（store/ui），与主题、字号同一条读写路径，
 *             不在 i18n 模块里另开持久化，避免两处状态打架。
 */

import React, { useLayoutEffect, useSyncExternalStore } from 'react';

import {
  asLocale,
  currentLocale,
  setLocale,
  subscribeLocale,
  t,
  type Locale,
} from './index';
import { setLocalePreference, useUI } from '../store/ui';

type Translate = (
  key: string,
  params?: Record<string, string | number>,
) => string;

/** 当前语言的翻译函数。t 是稳定引用，订阅只用来在切换语言时重渲染。 */
export function useT(): Translate {
  useSyncExternalStore(subscribeLocale, currentLocale, currentLocale);
  return t;
}

export function useLocale(): Locale {
  useSyncExternalStore(subscribeLocale, currentLocale, currentLocale);
  return currentLocale();
}

/** 写偏好并立刻切换文案；写盘失败不回滚内存值（与其它外观偏好一致）。 */
export function setAppLocale(locale: Locale): void {
  setLocale(locale);
  setLocalePreference(locale);
}

/**
 * 把偏好里的语言同步到 i18n 核心。
 *
 * 用 useLayoutEffect 而不是 useEffect：首屏必须在绘制前完成切换，
 * 否则会先闪一帧简中再变成目标语言。
 */
export function LocaleProvider({ children }: { children: React.ReactNode }) {
  const locale = asLocale(useUI().locale);

  useLayoutEffect(() => {
    setLocale(locale);
  }, [locale]);

  return <>{children}</>;
}
