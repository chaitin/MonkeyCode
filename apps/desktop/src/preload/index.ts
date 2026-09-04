import { contextBridge, ipcRenderer } from 'electron'
import type { HostApi, HostPlatform, Prefs, ServerConfig } from '@monkeyai/host-bridge'

// preload 实现 @monkeyai/host-bridge 的 HostApi 并挂到 window.monkeyai。
// 只暴露宿主的事；参数在 main 侧校验。
const host: HostApi = {
  kind: 'electron',
  platform: process.platform as HostPlatform,
  getAppInfo: () => ipcRenderer.invoke('app:info'),
  getPrefs: () => ipcRenderer.invoke('prefs:get'),
  setPrefs: (patch: Prefs) => ipcRenderer.invoke('prefs:set', patch),
  getAuthStatus: () => ipcRenderer.invoke('auth:status'),
  login: (server: ServerConfig) => ipcRenderer.invoke('auth:login', server),
  logout: () => ipcRenderer.invoke('auth:logout'),
  listAccounts: () => ipcRenderer.invoke('accounts:list'),
  switchAccount: (id: string) => ipcRenderer.invoke('accounts:switch', id),
  removeAccount: (id: string) => ipcRenderer.invoke('accounts:remove', id),
  openExternal: (url: string) => ipcRenderer.invoke('shell:openExternal', url),
}

contextBridge.exposeInMainWorld('monkeyai', host)
