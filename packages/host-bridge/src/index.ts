// 宿主能力接口。前端只依赖这个接口；Electron 的 preload 实现它并挂到 window.monkeyai，
// 浏览器版没有宿主，用 createBrowserHost() 的降级实现。
// 这里只放"宿主的事"：窗口、偏好、内嵌浏览器矩形、更新、登录唤起。会话相关一律走 ACP，不在这里。

export interface AppInfo {
  name: string
  version: string
  electron: string
  chrome: string
  node: string
  runtime: 'starting' | 'ready' | 'exited'
}

export interface HostApi {
  /** 宿主类型：electron 或 browser */
  readonly kind: 'electron' | 'browser'
  getAppInfo(): Promise<AppInfo>
}

declare global {
  interface Window {
    monkeyai?: HostApi
  }
}

/** 浏览器里没有宿主时的降级实现 */
export function createBrowserHost(): HostApi {
  return {
    kind: 'browser',
    getAppInfo: async () => ({
      name: 'MonkeyAI',
      version: 'web',
      electron: '-',
      chrome: navigator.userAgent.match(/Chrome\/([\d.]+)/)?.[1] ?? '-',
      node: '-',
      runtime: 'exited',
    }),
  }
}

/** 取当前宿主：有 preload 注入就用它，否则降级 */
export function getHost(): HostApi {
  return window.monkeyai ?? createBrowserHost()
}
