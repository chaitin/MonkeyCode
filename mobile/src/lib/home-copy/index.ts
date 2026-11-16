/**
 * [INPUT]: 依赖九份问候语与推荐文案文件、当前语言与 i18n 的 Locale 类型。
 * [OUTPUT]: homeGreetings()、homeRecommendations()、chooseHomeRecommendations()、
 *           launchRecommendations() 与 getHomeGreeting() 的文案来源。
 * [POS]: 创意文案池的唯一入口。组件不再直接 import 某个语种的文件。
 * [PROTOCOL]: 创意文案与界面文案分开放：界面文案走 i18n 的 t()，这里走整池替换，
 *             因为首页要的是「同一时段的整句话池」，不能按句子拆开拼。
 *             非简中条目不足时整体回退简中，不混排两种语言。
 */

import type { Locale } from '../../i18n';
import { currentLocale } from '../../i18n';
import type { HomeGreetingPeriod, HomeRecommendation } from './types';

import { greetings as greetingsZhCN } from './greetings.zh-CN';
import { greetings as greetingsZhTW } from './greetings.zh-TW';
import { greetings as greetingsZhHK } from './greetings.zh-HK';
import { greetings as greetingsEnUS } from './greetings.en-US';
import { greetings as greetingsJaJP } from './greetings.ja-JP';
import { greetings as greetingsKoKR } from './greetings.ko-KR';
import { greetings as greetingsFrFR } from './greetings.fr-FR';
import { greetings as greetingsThTH } from './greetings.th-TH';
import { greetings as greetingsRuRU } from './greetings.ru-RU';

import { recommendations as recZhCN } from './recommendations.zh-CN';
import { recommendations as recZhTW } from './recommendations.zh-TW';
import { recommendations as recZhHK } from './recommendations.zh-HK';
import { recommendations as recEnUS } from './recommendations.en-US';
import { recommendations as recJaJP } from './recommendations.ja-JP';
import { recommendations as recKoKR } from './recommendations.ko-KR';
import { recommendations as recFrFR } from './recommendations.fr-FR';
import { recommendations as recThTH } from './recommendations.th-TH';
import { recommendations as recRuRU } from './recommendations.ru-RU';

const GREETINGS: Record<Locale, readonly HomeGreetingPeriod[]> = {
  'zh-CN': greetingsZhCN,
  'zh-TW': greetingsZhTW,
  'zh-HK': greetingsZhHK,
  'en-US': greetingsEnUS,
  'ja-JP': greetingsJaJP,
  'ko-KR': greetingsKoKR,
  'fr-FR': greetingsFrFR,
  'th-TH': greetingsThTH,
  'ru-RU': greetingsRuRU,
};

const RECOMMENDATIONS: Record<Locale, readonly HomeRecommendation[]> = {
  'zh-CN': recZhCN,
  'zh-TW': recZhTW,
  'zh-HK': recZhHK,
  'en-US': recEnUS,
  'ja-JP': recJaJP,
  'ko-KR': recKoKR,
  'fr-FR': recFrFR,
  'th-TH': recThTH,
  'ru-RU': recRuRU,
};

/** 三个封面各至少要有一条，否则推荐卡会缺图。 */
const COVERS = ['report', 'travel', 'data'] as const;

function usable<T extends { cover: string }>(pool: readonly T[]): boolean {
  return COVERS.every(cover => pool.some(item => item.cover === cover));
}

/**
 * 取当前语言的问候语池。
 *
 * 池子必须覆盖全部时段，否则某个时间点会取不到问候语；
 * 哪个语言的池子不完整就整体回退简中，避免同一屏里混两种语言。
 */
export function homeGreetings(): readonly HomeGreetingPeriod[] {
  const pool = GREETINGS[currentLocale()] ?? [];
  const complete =
    pool.length > 0 &&
    pool.every(period => period.greetings.length > 0) &&
    pool.length === GREETINGS['zh-CN'].length;
  return complete ? pool : GREETINGS['zh-CN'];
}

/** 取当前语言的推荐池；封面不齐时回退简中。 */
export function homeRecommendations(): readonly HomeRecommendation[] {
  const pool = RECOMMENDATIONS[currentLocale()] ?? [];
  return usable(pool) ? pool : RECOMMENDATIONS['zh-CN'];
}

/**
 * 一次取三条：封面类别各一条，保证卡片图文不重样，再随机决定左右顺序。
 */
export function chooseHomeRecommendations(): HomeRecommendation[] {
  const pool = homeRecommendations();
  const selected = COVERS.map(cover => {
    const options = pool.filter(task => task.cover === cover);
    return options[Math.floor(Math.random() * options.length)];
  });
  for (let i = selected.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [selected[i], selected[j]] = [selected[j], selected[i]];
  }
  return selected;
}

/**
 * 本次启动的首屏批次。
 *
 * 启动时算一次而不是每次渲染都算：首页重绘不该让推荐卡跳来跳去。
 */
export const LAUNCH_RECOMMENDATIONS = chooseHomeRecommendations();
