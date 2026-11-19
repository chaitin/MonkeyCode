/**
 * [INPUT]: 只依赖 App 的 Route 形状（type-only 引入）。
 * [OUTPUT]: conversationScopeKey（账号 + 设备身份）与 isConversationRoute（是否停在对话页）。
 * [POS]: App 层「换设备 / 换账号后回新对话页」的判据；不碰导航栈，可单测。
 * [PROTOCOL]: 一个会话归属「服务器 + 用户 + 设备」，三者任一变化都算换了作用域；
 *             只有 chat / workspace 会被移走，设置、任务页原地不动。
 */

import type { Route } from '../../App';

/** 会话作用域：谁、在哪台服务器、哪台设备上。缺一项都算不同的作用域。 */
export interface ConversationScope {
  serverUrl?: string | null;
  userId?: string | null;
  machineId?: string | null;
}

/**
 * 作用域身份串。
 *
 * 只用来比较「还是不是同一个作用域」，不参与缓存键（缓存键见 store/devices
 * 的 archiveScopeFor）。分隔符用换行：地址和用户 id 里都不会出现它，
 * 拼起来不会有两个不同作用域撞成同一个字符串。
 */
export function conversationScopeKey(scope: ConversationScope): string {
  return [scope.serverUrl, scope.userId, scope.machineId]
    .map(value => (value ?? '').trim())
    .join('\n');
}

/** 路由是否停在对话页（会话正文或工作区）。 */
export function isConversationRoute(route: Pick<Route, 'name'>): boolean {
  return route.name === 'chat' || route.name === 'workspace';
}
