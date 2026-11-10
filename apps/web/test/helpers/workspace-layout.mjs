/**
 * [INPUT]: 已打开文件工具的真实会话预览，以及浏览器 Page 的 evaluate 接口。
 * [OUTPUT]: 验证壁纸开关不增加嵌套外框、不移动内容；无保存尺寸时，四边停靠预览与落位尺寸一致。
 * [POS]: 工作区浏览器回归的共享断言；独立浏览器脚本与已连接浏览器复用，只修改隔离夹具状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'

export async function verifyWorkspaceWallpaper(page) {
  const result = await page.evaluate(async () => {
    const { usePrefs } = await import('/src/shared/prefs/store.ts')
    const original = usePrefs.getState().customBackground
    const settle = async () => { await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame) }
    const read = () => Object.fromEntries([
      '.session-workspace-shell', '.session-workspace-tools',
      '.workbench-pane[data-tool="files"]', '.workbench-pane[data-tool="files"] .workspace-panel',
    ].map(selector => {
      const node = document.querySelector(selector), style = getComputedStyle(node), rect = node.getBoundingClientRect()
      return [selector, { x: rect.x, y: rect.y, width: rect.width, height: rect.height, border: style.borderWidth, background: style.backgroundColor, image: style.backgroundImage, radius: style.borderRadius }]
    }))
    try {
      usePrefs.setState({ customBackground: null })
      await settle()
      const before = read()
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 8
      const context = canvas.getContext('2d')
      context.fillStyle = '#446677'
      context.fillRect(0, 0, 8, 8)
      usePrefs.setState({ customBackground: { image: canvas.toDataURL(), opacity: 25, blur: 3 } })
      await settle()
      return { before, after: read() }
    } finally {
      usePrefs.setState({ customBackground: original })
      await settle()
    }
  })
  for (const [selector, before] of Object.entries(result.before)) {
    for (const property of ['x', 'y', 'width', 'height', 'border', 'radius']) {
      assert.equal(result.after[selector][property], before[property], `壁纸不改变 ${selector} 的 ${property}`)
    }
  }
  for (const selector of ['.session-workspace-tools', '.workbench-pane[data-tool="files"] .workspace-panel']) {
    assert.equal(result.after[selector].border, '0px', `${selector} 不重复绘制外框`)
  }
  for (const selector of ['.session-workspace-shell', '.workbench-pane[data-tool="files"]']) {
    assert.equal(result.after[selector].background, 'rgba(0, 0, 0, 0)', `${selector} 不盖住壁纸`)
    assert.equal(result.after[selector].image, 'none', `${selector} 不残留主题颗粒底图`)
  }
  return result
}

export async function verifyDefaultDockPreview(page) {
  const results = []
  for (const side of ['left', 'right', 'top', 'bottom']) {
    const result = await page.evaluate(async side => {
      const { usePrefs } = await import('/src/shared/prefs/store.ts')
      const { writeSessionUiState } = await import('/src/shared/session-ui-state.ts')
      const settle = async () => { await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame) }
      const startSide = side === 'left' || side === 'right' ? 'top' : 'left'
      writeSessionUiState('preview-account:preview-session', { workspaceChatSide: startSide, workspaceChatWidth: undefined, workspaceChatHeight: undefined })
      usePrefs.setState({ designChatWidth: undefined, designChatHeight: undefined, workspaceChatWidth: undefined, workspaceChatHeight: undefined, hydrated: !usePrefs.getState().hydrated })
      await settle()
      const handle = document.querySelector('.workspace-chat-dock-handle')
      const chat = document.querySelector('.session-workspace-chat'), body = document.querySelector('.session-workspace')
      const rect = chat.getBoundingClientRect(), bounds = body.getBoundingClientRect(), grip = handle.getBoundingClientRect()
      const x = grip.x + grip.width / 2, y = grip.y + grip.height / 2
      const centerX = side === 'left' ? bounds.left + 10 : side === 'right' ? bounds.right - 10 : bounds.left + bounds.width / 2
      const centerY = side === 'top' ? bounds.top + 10 : side === 'bottom' ? bounds.bottom - 10 : bounds.top + bounds.height / 2
      const targetX = centerX - rect.width / 2 + x - rect.left
      const targetY = centerY - rect.height / 2 + y - rect.top
      const pointer = (type, clientX, clientY) => new PointerEvent(type, { bubbles: true, pointerId: 41, button: 0, clientX, clientY })
      handle.dispatchEvent(pointer('pointerdown', x, y))
      window.dispatchEvent(pointer('pointermove', targetX, targetY))
      await settle()
      const band = side === 'top' || side === 'bottom'
      const previewSide = body.dataset.dockPreview
      const preview = parseFloat(getComputedStyle(body, '::after')[band ? 'height' : 'width'])
      window.dispatchEvent(pointer('pointerup', targetX, targetY))
      await settle()
      const landed = chat.getBoundingClientRect()[band ? 'height' : 'width']
      return { side, previewSide, preview, landed, layout: body.className }
    }, side)
    assert.equal(result.previewSide, side, `预览目标应为 ${side}`)
    assert.ok(result.layout.includes(`is-chat-${side}`), `松手后应停靠 ${side}`)
    assert.ok(Math.abs(result.preview - result.landed) < 1, `${side} 预览 ${result.preview}px 与落位 ${result.landed}px 应一致`)
    results.push(result)
  }
  return results
}
