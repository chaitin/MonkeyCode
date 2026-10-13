/**
 * [INPUT]: 依赖shared/workspace-path 的跨平台路径转换。
 * [OUTPUT]: 提供转导共享工作区路径函数。
 * [POS]: workspace 路径入口；复用 shared 实现以保持路径规则一致。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export * from '../../shared/workspace-path.ts'
