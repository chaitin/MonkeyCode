/**
 * [INPUT]: 依赖现代桌面端的签名钩子 apps/desktop/scripts/win-sign.cjs。
 * [OUTPUT]: 以本包内路径导出同一个签名钩子，供 electron-builder 的 win.signtoolOptions.sign 使用。
 * [POS]: Win7 安装包的签名入口；electron-builder 26 要求钩子模块位于 workspace root 内，
 *        而 pnpm workspace 根在上两级，`../desktop/scripts/win-sign.cjs` 会被判为越界。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
'use strict'

// 只做转发，不复制实现：签名平台配置、已签名文件跳过、失败传播都留在原钩子里。
// 这里的 require 是模块相对路径，不受 electron-builder 的 cwd 影响；钩子内部的
// `import('../../../scripts/win-sign.mjs')` 也仍按原文件位置解析，指向仓库根 scripts/。
module.exports = require('../../desktop/scripts/win-sign.cjs')
