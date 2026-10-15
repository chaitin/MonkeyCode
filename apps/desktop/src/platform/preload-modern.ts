/**
 * [INPUT]: 依赖现代 Electron webUtils。
 * [OUTPUT]: 提供 getPathForFile，保留空路径与异常语义。
 * [POS]: 现代 preload 的文件路径适配；由 preload 入口注入 HostApi。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { webUtils } from 'electron'

export const getPathForFile = (file: File): string => webUtils.getPathForFile(file)
