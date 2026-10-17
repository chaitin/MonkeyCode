/**
 * [INPUT]: 依赖工作台页面、键盘事件与共享快捷键规范。
 * [OUTPUT]: 校验快捷键并把原生视图中的按键转发到所属工作台。
 * [POS]: 原生预览与界面的键盘接缝；不按当前窗口猜测目标页面。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { WorkspaceOwner } from './workbench-owner'
import type { Input } from 'electron'
import { normalizeCombo, strokeCombo } from '@monkeyai/host-bridge'
import { ErrorCode } from '@monkeyai/protocol'
import { handle } from './ipc'

// 内嵌浏览器和 HTML 预览是独立的 WebContentsView，焦点在里面时主窗口的页面收不到任何键盘事件，
// 全局快捷键就会"时灵时不灵"。渲染层把当前生效的组合键报上来，这里拦下来再转发回页面。

const MAX_HOTKEYS = 32
let combos = new Set<string>()

export function validateHotkeys(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_HOTKEYS) throw new Error(ErrorCode.invalidHotkeys)
  return value.map((entry) => {
    const combo = typeof entry === 'string' ? normalizeCombo(entry) : null
    if (!combo) throw new Error(ErrorCode.invalidHotkeys)
    return combo
  })
}

/** 命中全局快捷键时发回页面并返回 true，调用方据此 preventDefault，别让按键再落到原生视图里 */
export function forwardHotkey(owner: WorkspaceOwner, input: Input): boolean {
  if (input.type !== 'keyDown' || owner.isDestroyed()) return false
  const combo = strokeCombo(
    { key: input.key, code: input.code, meta: input.meta, control: input.control, alt: input.alt, shift: input.shift },
    process.platform === 'darwin',
  )
  if (!combo || !combos.has(combo)) return false
  owner.webContents.send('app:hotkey', combo)
  return true
}

export function setupHotkeys(): void {
  handle('hotkeys:set', (args): [string[]] => [validateHotkeys(args[0])], (_event, list) => {
    combos = new Set(list)
  })
}
