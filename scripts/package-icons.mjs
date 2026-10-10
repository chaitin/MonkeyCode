/**
 * [INPUT]: 依赖 macOS 产物的 icon.icns、桌面包名称与平台产物路径。
 * [OUTPUT]: 提供 macIconProblems 和 verifyMacIcon，检查 ICNS 容器与小尺寸兼容帧。
 * [POS]: 打包后的图标验证器；阻止 Finder 列表图标损坏的产物进入更新目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { electronBinary } from './package-fuses.mjs'

const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex')

// ---------- ICNS 容器与 Finder 小图标 ----------
// 26.15.2/26.15.3 把 PNG 写入 icp4/icp5/icp6；Apple 解码后会得到花屏。
// https://github.com/electron-userland/electron-builder/issues/9940
export function macIconProblems(data) {
  if (data.length < 8 || data.toString('ascii', 0, 4) !== 'icns' || data.readUInt32BE(4) !== data.length) {
    return ['ICNS 文件头或总长度无效']
  }
  const entries = new Map()
  for (let offset = 8; offset < data.length;) {
    if (offset + 8 > data.length) return ['ICNS 图标块头部不完整']
    const type = data.toString('ascii', offset, offset + 4)
    const length = data.readUInt32BE(offset + 4)
    if (length <= 8 || offset + length > data.length) return [`ICNS ${type} 图标块长度无效`]
    entries.set(type, data.subarray(offset + 8, offset + length))
    offset += length
  }
  const problems = []
  for (const type of ['icp4', 'icp5', 'icp6']) {
    if (entries.get(type)?.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
      problems.push(`${type} 使用了会导致 Finder 花屏的 PNG 编码`)
    }
  }
  // 接受 ARGB 帧或 RGB 帧加独立透明蒙版；Retina 帧不能替代普通屏幕帧。
  if (!entries.has('ic04') && !(entries.has('is32') && entries.has('s8mk'))) problems.push('缺少兼容的 16px 图标')
  if (!entries.has('ic05') && !(entries.has('il32') && entries.has('l8mk'))) problems.push('缺少兼容的 32px 图标')
  if (!entries.has('ic11')) problems.push('缺少 16px@2x 图标')
  if (!entries.has('ic12')) problems.push('缺少 32px@2x 图标')
  return problems
}

export function verifyMacIcon(project, target, output = join(project, 'apps/desktop/dist')) {
  if (target.os !== 'mac') return
  const { productName } = JSON.parse(readFileSync(join(project, 'apps/desktop/package.json'), 'utf8'))
  const icon = join(electronBinary(output, target, productName), 'Contents/Resources/icon.icns')
  if (!existsSync(icon)) throw new Error(`安装包缺少 macOS 应用图标：${icon}`)
  const problems = macIconProblems(readFileSync(icon))
  if (problems.length) throw new Error(`macOS 应用图标不兼容 Finder：\n  ${problems.join('\n  ')}\n请使用已修复图标转换的 electron-builder 重新打包。`)
  console.log('[package] macOS 小尺寸图标核对通过')
}
