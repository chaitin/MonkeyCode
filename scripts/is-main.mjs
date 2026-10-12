/**
 * [INPUT]: 依赖 process.argv 与模块 URL。
 * [OUTPUT]: 提供 isMain，判断模块是否作为命令入口被直接执行。
 * [POS]: 各脚本共用的入口判断；按真实路径比较，经软链调用时也不会静默什么都不做。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { existsSync, realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export function isMain(moduleUrl, entry = process.argv[1]) {
  if (!entry || !existsSync(entry)) return false
  return moduleUrl === pathToFileURL(realpathSync(entry)).href
}
