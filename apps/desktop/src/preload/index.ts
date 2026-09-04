import { contextBridge, ipcRenderer } from 'electron'
import { ACP_PORT_MESSAGE, type HostApi, type HostPlatform, type Prefs, type ServerConfig } from '@monkeyai/host-bridge'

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
  cancelLogin: () => ipcRenderer.invoke('auth:cancelLogin'),
  logout: () => ipcRenderer.invoke('auth:logout'),
  listAccounts: () => ipcRenderer.invoke('accounts:list'),
  switchAccount: (id: string) => ipcRenderer.invoke('accounts:switch', id),
  removeAccount: (id: string) => ipcRenderer.invoke('accounts:remove', id),
  openExternal: (url: string) => ipcRenderer.invoke('shell:openExternal', url),
  pickFolder: () => ipcRenderer.invoke('dialog:pickFolder'),
  connectAcp: () => ipcRenderer.invoke('acp:connect'),
}

contextBridge.exposeInMainWorld('monkeyai', host)

// MessagePort 不能穿过 contextBridge，只能用 window.postMessage 的 transfer 交给页面
ipcRenderer.on('acp:port', (event) => {
  window.postMessage({ type: ACP_PORT_MESSAGE }, '*', event.ports)
})
