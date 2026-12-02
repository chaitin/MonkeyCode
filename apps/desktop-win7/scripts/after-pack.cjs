/**
 * [INPUT]: 依赖 electron-builder 已组装的应用与兼容包校验器。
 * [OUTPUT]: 拒绝混入现代资源、错误原生模块或未转换前端。
 * [POS]: 签名前的组装门禁；签名完成后 package.mjs 再核对一次。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
exports.default = async context => {
  if (context.electronPlatformName !== 'win32' || context.packager.config.electronVersion !== '22.3.27') throw new Error('Invalid legacy package target')
  const { rmSync } = require('node:fs')
  const { join } = require('node:path')
  rmSync(join(context.appOutDir, 'resources/default_app.asar'), { force: true })
  const { verifyWin7Package } = await import('../../../scripts/verify-win7-package.mjs')
  const config = context.packager.config
  const unsigned = config.forceCodeSigning === false && config.win?.signExecutable === false
  await verifyWin7Package(context.appOutDir, { afterPack: true, unsigned })
}
