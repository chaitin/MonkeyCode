interface PageTurnInput {
  type: string
  key: string
  code?: string
  meta?: boolean
  control?: boolean
  alt?: boolean
  isAutoRepeat?: boolean
}

/** 左/上返回，右/下/空格前进；兼容 Electron/Chromium 版本返回的两种按下事件类型。 */
export function previewPageTurn(input: PageTurnInput): 1 | -1 | null {
  if ((input.type !== 'rawKeyDown' && input.type !== 'keyDown') || input.meta || input.control || input.alt) return null
  const key = input.key.toLowerCase()
  const code = input.code?.toLowerCase()
  if (key === 'arrowright' || key === 'right' || code === 'arrowright' || key === 'arrowdown' || key === 'down' || code === 'arrowdown') return 1
  if (key === 'arrowleft' || key === 'left' || code === 'arrowleft' || key === 'arrowup' || key === 'up' || code === 'arrowup') return -1
  if (input.key === ' ' || key === 'space' || code === 'space') return 1
  return null
}

/**
 * Electron/Chromium 在不同平台可能只发送 rawKeyDown 或 keyDown；两者都要识别。
 * 调用方只转发，不执行 preventDefault；翻页后的导航必须让当前按键周期正常结束。
 */
export function consumePreviewPageTurn(input: PageTurnInput): 1 | -1 | null {
  return previewPageTurn(input)
}
