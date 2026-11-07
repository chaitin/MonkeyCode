/**
 * [INPUT]: 无运行时依赖。
 * [OUTPUT]: 页面层级与导航方向判定。
 * [POS]: 原生栈动作的业务依据；实际转场由 native-stack/screens 执行。
 * [PROTOCOL]: 新增路由时必须同步 ROUTE_DEPTH，否则方向会判错（表现为往反方向滑）。
 */

import type { Route } from '../../App';

/**
 * 每个页面的层级。
 *
 * 只用于判定「前进 / 后退」，与业务无关：
 * - 数字变大 = 前进（新页从右侧进来）
 * - 数字变小 = 后退（新页从左侧回来）
 * - 数字相同 = 平级，用淡入淡出（例如设置 ↔ 账号管理）
 */
export const ROUTE_DEPTH: Record<string, number> = {
  boot: 0,
  // 首次启动与账号页都在「还没有主界面」这一层，互相之间不位移
  intro: 0,
  accounts: 0,
  pairing: 1,
  tasks: 1,
  // 设置从主页面推进，项目仍与主对话平级。
  settings: 2,
  settingsDetail: 3,
  projects: 1,
  projectsManage: 2,
  // 已有对话与空白新建共用主页面，任务选择只更新内容。
  chat: 1,
  newTask: 1,
  // 选择项目/目录属于二级流程。
  project: 3,
  directory: 3,
  // 对话页的下钻
  workspace: 3,
  // 没有可连设备时的整页引导：与任务页同级，切换时淡入淡出（不是「推进来」）
  noDevice: 1,
  // 设置的下钻
  models: 3,
  modelForm: 4,
  appearance: 3,
  roleConfig: 3,
  /*
    底部弹层：层级比任何页面都高，保证从哪一页打开都是「推进」。
    实际转场不走这一档——RouteNavigator 给它是 formSheet + 从下滑入。
  */
  sheet: 9,
} satisfies Record<Route['name'], number>;

export type TransitionKind = 'push' | 'pop' | 'fade';

/** 根据前后两个路由名判定过渡方向。 */
export function transitionKind(from: string, to: string): TransitionKind {
  const a = ROUTE_DEPTH[from] ?? 1;
  const b = ROUTE_DEPTH[to] ?? 1;
  if (b > a) return 'push';
  if (b < a) return 'pop';
  return 'fade';
}

/** Account management belongs to the conversation; sign-in remains an auth root. */
export function isAccountManagementRoute(route: Route): boolean {
  return route.name === 'accounts' && route.returnTo !== undefined;
}
export function routeDepth(route: Route): number {
  if (route.name === 'settingsDetail') return route.resourceId ? 4 : 3;
  if (route.name === 'pairing') return routeDepth(route.returnTo) + 1;
  return isAccountManagementRoute(route)
    ? ROUTE_DEPTH.tasks + 1
    : ROUTE_DEPTH[route.name];
}

export function isSettingsRoute(route: Route): boolean {
  return [
    'settings',
    'settingsDetail',
    'models',
    'modelForm',
    'appearance',
    'roleConfig',
  ].includes(route.name);
}
