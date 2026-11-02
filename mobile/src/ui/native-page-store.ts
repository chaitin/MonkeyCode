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
