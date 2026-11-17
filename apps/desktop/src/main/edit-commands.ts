/**
 * [INPUT]: 依赖共享错误码、编辑命令和页面的 CSS 坐标及缩放倍数。
 * [OUTPUT]: 提供编辑命令白名单校验与原生图片复制的坐标转换。
 * [POS]: 页面右键菜单到主进程编辑能力的校验边界，不直接修改剪贴板。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { ErrorCode } from '@monkeyai/protocol'

// 右键菜单画在渲染层（和终端那套菜单同一套样式），但动作留在原生：
// webContents 的编辑命令作用在窗口当前焦点元素上，保留浏览器的撤销栈，
// 粘贴也会走真正的 paste 事件，composer 才能把剪贴板里的图片变成附件。

export const EDIT_COMMANDS = ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll'] as const

export type EditCommand = (typeof EDIT_COMMANDS)[number]

export function editCommand(value: unknown): EditCommand {
  if (typeof value !== 'string' || !EDIT_COMMANDS.includes(value as EditCommand)) throw new Error(ErrorCode.invalidEditCommand)
  return value as EditCommand
}

/**
 * 页面给的是视口 CSS 像素，copyImageAt 要的是缩放后的布局坐标（Cmd/Ctrl +- 放大过就不是 1:1）。
 * 缩放倍数拿不到时按 1 处理，至少不会把坐标算成 NaN 丢掉整次复制。
 */
export function imagePoint(x: number, y: number, zoom: number): { x: number; y: number } {
  const factor = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
  return { x: Math.round(x * factor), y: Math.round(y * factor) }
}
