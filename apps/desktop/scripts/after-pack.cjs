'use strict'
const { readdirSync } = require('node:fs')
const { join } = require('node:path')

// electron-builder 的 afterPack 钩子：Windows 上只给顶层 exe/dll 和 app.asar.unpacked 签名，Resources/bin 下的
// Go 二进制（monkeyai-runtime、ohmyagent、monkeyai-browser-host）不在范围内。配了证书（WIN_CSC_LINK）时这里补签；
// 没配证书 signIf 自己会跳过。macOS 由 osx-sign 逐个文件签，Linux 不签，都不用管。

/** 要补签的目录（相对 appOutDir） */
const BIN_DIR = join('resources', 'bin')

async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return
  const bin = join(context.appOutDir, BIN_DIR)
  let names = []
  try { names = readdirSync(bin) } catch { return }
  for (const name of names.filter(name => name.toLowerCase().endsWith('.exe')).sort()) {
    await context.packager.signIf(join(bin, name))
  }
}

module.exports = afterPack
module.exports.default = afterPack
