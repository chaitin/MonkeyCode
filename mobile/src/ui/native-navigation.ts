/** 原生栈动作判定；回到已有页面时保留 key 与页面状态。 */
import type { Route } from '../../App';
import { transitionKind } from './page-transition';
import { sheetRequest } from '../store/sheets';

/** 当前弹层种类；没有请求时用 none，避免旧 identity 命中新弹层。 */
function sheetKind(): string {
  return sheetRequest()?.kind ?? 'none';
}

export function routeIdentity(route: Route): string {
  if (route.name === 'chat' || route.name === 'workspace')
    return `${route.name}:${route.sessionId}`;
  if (route.name === 'modelForm')
    return `${route.name}:${route.modelId ?? 'new'}`;
  // 弹层按种类区分：从模型弹层直接换成设备弹层时不该复用同一个 screen
  if (route.name === 'sheet') return `${route.name}:${sheetKind()}`;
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
    (current.name === 'accounts' || current.name === 'intro')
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
    type:
      transitionKind(current.name, next.name) === 'push' ? 'push' : 'replace',
  };
}
