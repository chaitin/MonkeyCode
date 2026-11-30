/**
 * [INPUT]: 依赖现代文件路径适配与 HostApi 暴露函数。
 * [OUTPUT]: 安装现代 preload 的 HostApi，Windows 提供系统选择器，macOS 提供登录浏览器查询和打开接口；鸿蒙上另外暴露 window.ohosTitlebar。
 * [POS]: 现代 preload 入口；沙箱共享桥接不直接引用版本敏感 API。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { contextBridge, ipcRenderer } from 'electron'
import { getPathForFile } from '../platform/preload-modern'
import { exposeHostApi } from './bridge'

exposeHostApi(getPathForFile, undefined, process.platform === 'win32' || process.platform === 'darwin'
  ? process.platform
  : undefined)

// OpenHarmony：自绘标题栏的拖动与窗口三键。
// 只在鸿蒙注册——其他平台的标题栏由系统绘制，渲染层检测到没有这个对象就不画三键。
// 与 window.monkeyai 分开暴露，避免给 HostApi 契约增加平台专有字段。
if ((process.platform as string) === 'ohos') {
  const subscribe = <T>(channel: string, listener: (value: T) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, value: T) => listener(value)
    ipcRenderer.on(channel, handler)
    return () => ipcRenderer.removeListener(channel, handler)
  }
  contextBridge.exposeInMainWorld('ohosTitlebar', {
    dragStart: () => ipcRenderer.send('ohos:titlebar:drag-start'),
    dragEnd: () => ipcRenderer.send('ohos:titlebar:drag-end'),
    minimize: () => ipcRenderer.send('ohos:titlebar:minimize'),
    toggleMaximize: () => ipcRenderer.send('ohos:titlebar:toggle-maximize'),
    close: () => ipcRenderer.send('ohos:titlebar:close'),
    state: () => ipcRenderer.invoke('ohos:titlebar:state'),
    watchMaximized: (listener: (maximized: boolean) => void) => subscribe('ohos:titlebar:maximized', listener),
  })
}
