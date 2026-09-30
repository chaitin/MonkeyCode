interface PageTurnInput {
  type: string
  key: string
  code?: string
  meta?: boolean
  control?: boolean
  alt?: boolean
  isAutoRepeat?: boolean
}

/** 方向键和空格翻页；兼容 Electron/Chromium 版本返回的两种按下事件类型。 */
export function previewPageTurn(input: PageTurnInput): 1 | -1 | null {
  if ((input.type !== 'rawKeyDown' && input.type !== 'keyDown') || input.meta || input.control || input.alt) return null
  const key = input.key.toLowerCase()
  const code = input.code?.toLowerCase()
  if (key === 'arrowright' || key === 'right' || code === 'arrowright') return 1
  if (key === 'arrowleft' || key === 'left' || code === 'arrowleft') return -1
  if (input.key === ' ' || key === 'space' || code === 'space') return 1
  return null
}

/**
 * 宿主只消费 keyDown。rawKeyDown 上 preventDefault 会吞掉紧随的 keyDown，
 * 并把按键状态卡住，于是下一次按下不再送达，预览就只能翻一次页。
 */
export function consumePreviewPageTurn(input: PageTurnInput): 1 | -1 | null {
  if (input.type !== 'keyDown' || input.isAutoRepeat) return null
  return previewPageTurn(input)
}
