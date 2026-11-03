/**
 * [INPUT]: 无运行时依赖，仅 React context。
 * [OUTPUT]: useSheetDismiss()：弹层内容里请求「关闭当前弹层」的入口。
 * [POS]: 弹层面板与外部关闭动作之间的连接；遮罩点击与 X 走同一条关闭路径。
 * [PROTOCOL]:
 *   1. 只在自建页面容器的弹层里有值；native-stack 的 formSheet 由系统负责点外关闭。
 *   2. 没 Provider 时返回空操作——内容组件在其它容器里也能直接渲染。
 *   3. 授权弹层（webauth）不接 Provider：那一步被误触关掉会让登录一直挂起。
 */

import { createContext, useContext } from 'react';

export const SheetDismissContext = createContext<(() => void) | null>(null);

export function useSheetDismiss(): () => void {
  const dismiss = useContext(SheetDismissContext);
  return dismiss ?? noop;
}

function noop(): void {}
