import { contextBridge, ipcRenderer } from 'electron'

// preload 只暴露一个 api 对象；每个方法后面都要有 schema 校验（骨架阶段先留空）。
const api = {
  getAppInfo: () => ipcRenderer.invoke('app:info'),
}

contextBridge.exposeInMainWorld('monkeyai', api)

export type MonkeyAIApi = typeof api
