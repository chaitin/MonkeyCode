import type React from 'react';
import type { Route } from '../../App';

let renderer: ((route: Route) => React.ReactNode) | null = null;
const routes = new Map<string, Route>();
const listeners = new Set<() => void>();
let revision = 0;
export function publishNativePage(key: string, route: Route, render: (route: Route) => React.ReactNode) {
  renderer = render;
  routes.set(key, route);
  revision += 1;
  listeners.forEach(listener => listener());
}
export function nativePageContent(key: string): React.ReactNode {
  const route = routes.get(key);
  return route && renderer ? renderer(route) : null;
}
export const nativePageSnapshot = () => revision;
export function subscribeNativePages(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function clearNativePages() {
  renderer = null;
  routes.clear();
}

/**
 * 弹层关闭请求。
 *
 * 页面 Surface 与导航 Surface 是不同的 root，拿不到同一个 React 树里的回调，
 * 但它们共用同一个 JS 运行时——所以用模块级监听把「点遮罩关闭」送出去，
 * 不必为此再走一次原生事件。
 */
let dismissSheetHandler: (() => void) | null = null;

export function setSheetDismissHandler(handler: (() => void) | null) {
  dismissSheetHandler = handler;
}

/** 请求关闭当前弹层；没有处理器时（例如旧容器）什么都不做。 */
export function requestSheetDismiss(): void {
  dismissSheetHandler?.();
}
