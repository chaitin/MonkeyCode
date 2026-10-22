/**
 * [INPUT]: 依赖父进程环境变量，可能包含 PowerShell 7 的模块搜索路径。
 * [OUTPUT]: 提供 windowsPowerShellEnvironment，复制环境并移除 PSModulePath 的所有大小写变体。
 * [POS]: Windows PowerShell 烟测的启动边界，让系统 PowerShell 重建自己的模块路径。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

// pwsh 只在直接启动 powershell.exe 时清理模块路径；经 Node 中转时必须在子进程边界清理。
export function windowsPowerShellEnvironment(environment = process.env) {
  return Object.fromEntries(Object.entries(environment).filter(([key]) => key.toUpperCase() !== 'PSMODULEPATH'))
}
