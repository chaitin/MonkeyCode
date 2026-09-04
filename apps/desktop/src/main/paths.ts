import { join } from 'node:path'
import { app } from 'electron'

// 开发时从源码目录取，打包后由 electron-builder 的 extraResources 复制到 Resources/
export const resourcesDir = app.isPackaged ? process.resourcesPath : join(__dirname, '../../resources')
