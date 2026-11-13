import type React from 'react';
import type { Route } from '../../App';

type RenderPage = (route: Route) => React.ReactNode;
type PageEntry = { route: Route; revision: number };

let renderer: RenderPage | null = null;
const pages = new Map<string, PageEntry>();
const listeners = new Map<string, Set<() => void>>();
/**
 * 常驻页面：被别的页面盖住时仍要跟随发布闭包更新。
 *
 * 只有主页面需要这一档（鸿蒙的侧栏抽屉挂在主页面 Surface 里，
 * 设置页盖上来以后回调仍得是最新的）。普通二级页在重新可见时
 * 一定会走一次 publish，不需要中间状态。
 */
const liveKeys = new Set<string>();

function notifyPage(key: string) {
  listeners.get(key)?.forEach(listener => listener());
}

export function publishNativePage(
  key: string,
  route: Route,
  render: RenderPage,
  options?: { live?: boolean },
) {
  renderer = render;
  const revision = (pages.get(key)?.revision ?? 0) + 1;
  pages.set(key, { route, revision });
  if (options?.live) liveKeys.add(key);
  notifyPage(key);
  /*
    只额外唤醒常驻页面，不再全局广播：以前每次导航 / App 重渲染都会
    把栈里所有已挂载页面（包括被 hide 的设置页）一起重渲染，正好压在
    原生转场的同一批帧上。
  */
  liveKeys.forEach(liveKey => {
    if (liveKey === key) return;
    const page = pages.get(liveKey);
    if (!page) return;
    pages.set(liveKey, { route: page.route, revision: page.revision + 1 });
    notifyPage(liveKey);
  });
}
export function nativePageContent(key: string): React.ReactNode {
  const page = pages.get(key);
  return page && renderer ? renderer(page.route) : null;
}
export function nativePageRevision(key: string): number {
  return pages.get(key)?.revision ?? 0;
}
export function subscribeNativePage(key: string, listener: () => void) {
  let listenersForKey = listeners.get(key);
  if (!listenersForKey) {
    listenersForKey = new Set();
    listeners.set(key, listenersForKey);
  }
  listenersForKey.add(listener);
  return () => {
    const current = listeners.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) listeners.delete(key);
  };
}
export function clearNativePages() {
  renderer = null;
  pages.clear();
  liveKeys.clear();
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
