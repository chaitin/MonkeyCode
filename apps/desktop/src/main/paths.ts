/**
 * [INPUT]: 依赖 Electron 打包状态、应用资源路径与 Node 路径拼接。
 * [OUTPUT]: 导出桌面资源根目录 resourcesDir。
 * [POS]: 主进程静态资源定位边界；开发目录与发行目录在此统一。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { join } from 'node:path'
import { app } from 'electron'

// 开发时从源码目录取，打包后由 electron-builder 的 extraResources 复制到 Resources/
export const resourcesDir = app.isPackaged ? process.resourcesPath : join(__dirname, '../../resources')
