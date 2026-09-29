/** 方向键和空格翻页；兼容 Electron/Chromium 版本返回的两种按下事件类型。 */
export function previewPageTurn(input: { type: string; key: string; code?: string; meta?: boolean; control?: boolean; alt?: boolean }): 1 | -1 | null {
  if ((input.type !== 'rawKeyDown' && input.type !== 'keyDown') || input.meta || input.control || input.alt) return null
  const key = input.key.toLowerCase()
  const code = input.code?.toLowerCase()
  if (key === 'arrowright' || key === 'right' || code === 'arrowright') return 1
  if (key === 'arrowleft' || key === 'left' || code === 'arrowleft') return -1
  if (input.key === ' ' || key === 'space' || code === 'space') return 1
  return null
}
