/**
 * [INPUT]: 依赖 File 原型的旧版 path getter、共享 preload 桥接与能力范围。
 * [OUTPUT]: 暴露 Win7 HostApi；不信任页面提供的同名 File.path 属性。
 * [POS]: 沙箱 preload 的注入入口；不加载 Node 兼容层或主进程平台。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { exposeHostApi } from '../../desktop/src/preload/bridge'
import { features } from './features'

const pathGetter = Object.getOwnPropertyDescriptor(File.prototype, 'path')?.get
exposeHostApi(file => {
  if (!pathGetter) throw new Error('Native file path API is unavailable')
  const path: unknown = pathGetter.call(file)
  return typeof path === 'string' ? path : ''
}, features)
