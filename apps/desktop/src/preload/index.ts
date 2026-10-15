/**
 * [INPUT]: 依赖现代文件路径适配与 HostApi 暴露函数。
 * [OUTPUT]: 安装现代 preload 的 HostApi。
 * [POS]: 现代 preload 入口；沙箱共享桥接不直接引用版本敏感 API。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { getPathForFile } from '../platform/preload-modern'
import { exposeHostApi } from './bridge'

exposeHostApi(getPathForFile)
