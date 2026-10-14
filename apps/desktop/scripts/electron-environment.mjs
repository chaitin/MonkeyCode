/**
 * [INPUT]: 接收将传给 Electron 子进程的环境变量。
 * [OUTPUT]: 返回移除 ELECTRON_RUN_AS_NODE 的环境对象，以及仅显式测试开关启用的 Electron 启动参数。
 * [POS]: 桌面冒烟测试共用的进程启动边界；保证 Electron 以桌面应用运行。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export function electronEnvironment(source = process.env) {
  // Windows treats an empty ELECTRON_RUN_AS_NODE as enabled; omit every casing of the key.
  return Object.fromEntries(Object.entries(source).filter(([key]) => key.toUpperCase() !== 'ELECTRON_RUN_AS_NODE'))
}

// 仅供受限 CI 容器中的测试使用；默认保留 Electron sandbox。
export function electronSmokeArguments(entry, source = process.env) {
  return [...(source.MONKEYAI_TEST_NO_SANDBOX === '1' ? ['--no-sandbox'] : []), entry]
}
