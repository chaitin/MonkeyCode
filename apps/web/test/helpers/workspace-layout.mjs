/**
 * [INPUT]: 工作台预览、浏览器 Page 或 Electron 渲染进程的页面求值接口。
 * [OUTPUT]: 校验静图居中铺满、壁纸切换不移动内容及四边停靠的预览与落位尺寸。
 * [POS]: 工作区浏览器回归的共享断言；独立浏览器脚本与已连接浏览器复用，只修改隔离夹具状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'

export async function verifyStaticWallpaper(evaluate) {
  const layout = await evaluate(() => {
    const layer = document.querySelector('.theme-background')
    const image = getComputedStyle(layer.querySelector('img'))
    const { x, y, width, height } = layer.getBoundingClientRect()
    return {
      position: getComputedStyle(layer).position, x, y, width, height,
      imageWidth: parseFloat(image.width), imageHeight: parseFloat(image.height),
      fit: image.objectFit, center: image.objectPosition, viewportWidth: innerWidth, viewportHeight: innerHeight,
    }
  })
  assert.equal(layout.position, 'absolute', '静图位于视口原点，使用绝对定位')
  assert.deepEqual([layout.x, layout.y], [0, 0])
  assert.deepEqual([layout.fit, layout.center], ['cover', '50% 50%'])
  // innerWidth/innerHeight 取整，非整数缩放下图层和图片尺寸保留 CSS 小数像素。
  for (const [width, height] of [[layout.width, layout.height], [layout.imageWidth, layout.imageHeight]]) {
    assert.ok(Math.abs(width - layout.viewportWidth) < 1 && Math.abs(height - layout.viewportHeight) < 1,
      `静图应铺满视口：实际 ${width} × ${height}，视口 ${layout.viewportWidth} × ${layout.viewportHeight}`)
  }
}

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
