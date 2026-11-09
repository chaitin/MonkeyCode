/** 原生栈动作判定；主对话共用页面，二级页返回时保留 key 与上下文。 */
import type { Route } from '../../App';
import { routeDepth, isAccountManagementRoute } from './page-transition';
import { sheetRequest } from '../store/sheets';

/** 当前弹层种类；没有请求时用 none，避免旧 identity 命中新弹层。 */
export function sheetKind(route?: Route): string {
  if (route?.name === 'sheet' && route.kind) return route.kind;
  return sheetRequest()?.kind ?? 'none';
}

/** 空白新建与已选任务是同一主页面的内容状态，不分别进入导航栈。 */
export function navigationScreenName(
  route: Pick<Route, 'name'>,
): Route['name'] {
  return route.name === 'chat' || route.name === 'newTask'
    ? 'tasks'
    : route.name;
}

export function routeIdentity(route: Route): string {
  if (navigationScreenName(route) === 'tasks') return 'tasks';
  if (route.name === 'workspace') return `${route.name}:${route.sessionId}`;
  if (route.name === 'pairing') return `pairing:${route.payload.pairingId}`;
  if (route.name === 'modelForm')
    return `${route.name}:${route.modelId ?? 'new'}`;
  if (route.name === 'settingsDetail')
    return `${route.name}:${route.page}:${route.resourceId ?? 'list'}`;
  // 弹层按种类区分：从模型弹层直接换成设备弹层时不该复用同一个 screen
  if (route.name === 'sheet') return `${route.name}:${sheetKind(route)}`;
  return route.name;
}

export function navigationOperation(
  history: Route[],
  next: Route,
):
  | { type: 'pop'; count: number }
  | { type: 'push' | 'replace' | 'reset' | 'params' } {
  const current = history[history.length - 1];
  if (!current || current.name === 'boot') return { type: 'reset' };
  /*
    欢迎页只在「栈里还没有它」时 reset：首启时清掉启动占位页。
    已经从欢迎页进过弹层再回来时不能再 reset —— 那会把整页重挂载，
    用户刚填的服务器地址被重置回默认值，看起来像自己白填了一遍。
  */
  if (next.name === 'intro' && !history.some(item => item.name === 'intro'))
    return { type: 'reset' };
  if (
    next.name === 'tasks' &&
    ((current.name === 'accounts' && !isAccountManagementRoute(current)) ||
      current.name === 'intro' ||
      current.name === 'pairing')
  )
    return { type: 'reset' };
  if (
    next.name === 'accounts' &&
    !isAccountManagementRoute(next) &&
    history.some(item => navigationScreenName(item) === 'tasks')
  )
    return { type: 'reset' };
  if (routeIdentity(current) === routeIdentity(next)) return { type: 'params' };
  let index = -1;
  history.forEach((item, i) => {
    if (routeIdentity(item) === routeIdentity(next)) index = i;
  });
  if (index >= 0 && index < history.length - 1)
    return { type: 'pop', count: history.length - index - 1 };
  return {
    type: routeDepth(next) > routeDepth(current) ? 'push' : 'replace',
  };
}
