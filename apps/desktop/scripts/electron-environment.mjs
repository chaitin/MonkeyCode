/**
 * [INPUT]: 接收将传给 Electron 子进程的环境变量。
 * [OUTPUT]: 返回移除 ELECTRON_RUN_AS_NODE 各大小写形式的新环境对象。
 * [POS]: 桌面冒烟测试共用的进程启动边界；保证 Electron 以桌面应用运行。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export function electronEnvironment(source = process.env) {
  // Windows treats an empty ELECTRON_RUN_AS_NODE as enabled; omit every casing of the key.
  return Object.fromEntries(Object.entries(source).filter(([key]) => key.toUpperCase() !== 'ELECTRON_RUN_AS_NODE'))
}
