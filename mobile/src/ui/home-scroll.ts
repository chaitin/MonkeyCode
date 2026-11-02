/**
 * [INPUT]: 依赖 react-native 的 Animated。
 * [OUTPUT]: 每个 Tab 独立的滚动量，供对应导航与页面内大标题共用；
 *           以及「点当前 tab 回到顶部」的注册表。
 * [POS]: App 层（标题栏）与页面层（滚动容器）之间唯一的联系；不引入 context 与重渲染。
 * [PROTOCOL]:
 *   1. 转场期间新旧页同时存在，必须通过 tabScrollY(tab) 隔离滚动量；
 *      切 Tab 只 resetHomeScrollY(tab)，不能归零退场页。
 *   2. **点当前 tab 不能只归零滚动量**：列表还停在中间，标题却按 0 回到展开位，
 *      结果标题浮在列表中间、导航底色消失。正确做法是让列表自己滚回顶部，
 *      由 onScroll 把共享滚动量推回 0。注册表就是给这条路用的。
 *   3. 注册与注销成对出现（页面挂载时注册、卸载时注销）；注销时要比对函数
 *      引用，避免旧页面的注销把新页面的回调清掉。
 */

import { Animated } from 'react-native';

/** 任务页滚动量；保留旧导出，项目与设置须使用 tabScrollY(tab)。 */
export const homeScrollY = new Animated.Value(0);

/** 三个 tab 的稳定标识，与路由名一致。 */
export type TabKey = 'tasks' | 'projects' | 'settings';

const tabScrollValues: Record<TabKey, Animated.Value> = {
  tasks: homeScrollY,
  projects: new Animated.Value(0),
  settings: new Animated.Value(0),
};

/** 转场时新旧页同时存在，滚动量必须按 Tab 隔离，不能重置退场页。 */
export function tabScrollY(tab: TabKey): Animated.Value {
  return tabScrollValues[tab];
}

const toppers = new Map<TabKey, () => void>();

/**
 * 登记「这一页怎么滚回顶部」。
 *
 * @returns 注销函数
 */
export function registerTabScrollToTop(key: TabKey, scrollToTop: () => void): () => void {
  toppers.set(key, scrollToTop);
  return () => {
    // 只清自己登记的那个：后挂载的页面已经覆盖过，别把它的回调删掉
    if (toppers.get(key) === scrollToTop) toppers.delete(key);
  };
}

/**
 * 让指定 tab 滚回顶部。
 *
 * @returns 有没有页面接住（没接住说明该页当前没挂载）
 */
export function scrollTabToTop(key: TabKey): boolean {
  const scrollToTop = toppers.get(key);
  if (!scrollToTop) return false;
  scrollToTop();
  return true;
}

/** 切换 Tab / 回到首屏时归零。 */
export function resetHomeScrollY(tab: TabKey = 'tasks'): void {
  tabScrollValues[tab].setValue(0);
}

/** 测试与调试用。 */
export function resetTabScrollRegistryForTests(): void {
  toppers.clear();
}
