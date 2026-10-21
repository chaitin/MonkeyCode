/// <reference types="vite/client" />

declare global {
  interface Window {
    /** Electron preload 暴露的宿主接口；浏览器里不存在 */
    monkeyai?: import('@monkeyai/host-bridge').HostApi
  }
}
