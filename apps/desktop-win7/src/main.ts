/**
 * [INPUT]: 按顺序依赖 Node 16 兼容层、Win7 平台和共享主进程产物。
 * [OUTPUT]: 生成 Win7 out/main/index.js。
 * [POS]: 独立兼容入口；共享业务不包含 Electron 版本分支。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import './compat/install'
import './adapters/install'
// 独立业务产物避免 Rollup 将外部 MCP 的 require 提到兼容层之前。
require('./application.js')
