/**
 * [INPUT]: 依赖 electron-builder 的待签文件及共享签名平台适配。
 * [OUTPUT]: 为宿主、runtime 与 WinPTY agent 签名，保留已有签名并传播失败。
 * [POS]: 两版 Windows 安装包共用的签名钩子；资源路径不决定签名权限。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
'use strict'
const { basename } = require('node:path')
const { version } = require('../package.json')

// electron-builder 的 win.signtoolOptions.sign 钩子（见 electron-builder.yml）。electron-builder 对每个要签的 Windows 文件调它：
// 复制 extraResources 时签 Resources/bin 的四个随包程序，改完主程序资源后签主程序，然后卸载程序、elevate.exe，最后安装包；
// 实现在 scripts/win-sign.mjs，经公司签名平台完成。已经带签名的文件直接跳过：同一文件被重复交来不会再撞平台，
// 第三方自带签名的程序也不去覆盖。没配平台（WIN_SIGN_SERVER/TOKEN）时跳过，产物不签名，只能本地试装；
// 配了就必须签成功，任何失败都让 electron-builder 失败，不会静默出一个没签名的包。发行包必须签由 scripts/package.mjs 开工前把关。
async function sign(configuration, _packager, { load = () => import('../../../scripts/win-sign.mjs'), env = process.env, log = console.log } = {}) {
  const { signingPlatform, signFileWithPlatform, hasAuthenticodeSignature } = await load()
  const platform = signingPlatform(env)
  if (!platform) {
    log(`  • 未配置签名平台，跳过签名  file=${configuration.path}`)
    return false
  }
  // electron-builder 对每种哈希算法各调一次；平台一次签完，第二次（isNest）不再上传
  if (configuration.isNest) return true
  const name = basename(configuration.path)
  if (hasAuthenticodeSignature(configuration.path)) {
    log(`[win-sign] ${name} 已带签名，跳过`)
    return true
  }
  await signFileWithPlatform(configuration.path, platform, { desc: platform.desc || `${configuration.name || 'MonkeyAI'} ${version} ${name}`, log })
  return true
}

module.exports = sign
module.exports.sign = sign
module.exports.default = sign
