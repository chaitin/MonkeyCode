/**
 * [INPUT]: 依赖固定 Electron 归档或安装前置检测脚本。
 * [OUTPUT]: 校验 Win7 安装构建的运行环境和输入。
 * [POS]: 兼容宿主的安装构建边界。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
exports.default = async context => {
  const { prepareWin7Electron } = await import('../../../scripts/electron-win7.mjs')
  if (context.electronPlatformName !== 'win32' || context.arch !== 1) throw new Error('Legacy packages require Windows x64')
  context.packager.config.electronDist = await prepareWin7Electron()
}
