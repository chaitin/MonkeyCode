import { contextBridge, ipcRenderer } from 'electron'
import type { HostApi } from '@monkeyai/host-bridge'

// preload 实现 @monkeyai/host-bridge 的 HostApi 并挂到 window.monkeyai。
// 只暴露宿主的事；每个方法后面都要有 schema 校验（骨架阶段先留空）。
const host: HostApi = {
  kind: 'electron',
  getAppInfo: () => ipcRenderer.invoke('app:info'),
}

contextBridge.exposeInMainWorld('monkeyai', host)
