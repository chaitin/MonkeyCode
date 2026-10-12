'use strict'
const { basename } = require('node:path')
const { version } = require('../package.json')

// electron-builder 的 win.signtoolOptions.sign 钩子（见 electron-builder.yml）。主程序、卸载程序、elevate.exe、安装包，
// 以及 after-pack.cjs 交来的 Resources/bin 四个随包程序，都从这里经公司签名平台签名（实现在 scripts/win-sign.mjs）。
// 没配平台（WIN_SIGN_SERVER/TOKEN）时跳过，产物不签名，只能本地试装；配了就必须签成功，
// 任何失败都让 electron-builder 失败，不会静默出一个没签名的包。发行包必须签由 scripts/package.mjs 在开工前把关。
async function sign(configuration, _packager, { load = () => import('../../../scripts/win-sign.mjs'), env = process.env, log = console.log } = {}) {
  const { signingPlatform, signFileWithPlatform } = await load()
  const platform = signingPlatform(env)
  if (!platform) {
    log(`  • 未配置签名平台，跳过签名  file=${configuration.path}`)
    return false
  }
  // electron-builder 对每种哈希算法各调一次；平台一次签完，第二次（isNest）不再上传
  if (configuration.isNest) return true
  const name = basename(configuration.path)
  await signFileWithPlatform(configuration.path, platform, { desc: platform.desc || `${configuration.name || 'MonkeyAI'} ${version} ${name}`, log })
  return true
}

module.exports = sign
module.exports.sign = sign
module.exports.default = sign
