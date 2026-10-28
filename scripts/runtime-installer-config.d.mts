/**
 * [INPUT]: 依赖公开发行环境配置。
 * [OUTPUT]: 声明 runtimeInstallerConfig 的构建接口。
 * [POS]: 两版 electron-vite 使用同一配置函数的类型边界。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export function runtimeInstallerConfig(environment?: Record<string, string | undefined>): { base: string; keys: Record<string, string> }
