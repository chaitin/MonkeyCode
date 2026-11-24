/**
 * [INPUT]: 本机 Vite 会话夹具、桌面端 Electron 的 WebContentsView 和静图布局断言。
 * [OUTPUT]: 对照壁纸开关的整窗合成层，校验界面缩放，并在回复增长时采样发送按钮像素。
 * [POS]: theme-background.browser.mjs 启动的独立桌面进程，用户数据由父进程隔离和回收。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { app, BrowserWindow, WebContentsView } from 'electron'
import { verifyStaticWallpaper } from './helpers/workspace-layout.mjs'

async function paintedWindowLayers(contents) {
  const cdp = contents.debugger
  const { root } = await cdp.sendCommand('DOM.getDocument', { depth: 0 })
  const nodes = new Map()
  for (const selector of ['#root', '.theme-background']) {
    const { nodeId } = await cdp.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector })
    if (!nodeId) continue
    const { node } = await cdp.sendCommand('DOM.describeNode', { nodeId })
    nodes.set(node.backendNodeId, selector)
  }
  const tree = new Promise(resolve => {
    const changed = (_event, method, params) => {
      if (method !== 'LayerTree.layerTreeDidChange' || !params.layers) return
      cdp.off('message', changed)
      resolve(params.layers)
    }
    cdp.on('message', changed)
  })
  await cdp.sendCommand('LayerTree.enable')
  const layers = await tree
  await cdp.sendCommand('LayerTree.disable')
  // 以文档滚动层为同一图层树的尺寸基准，避免依赖设备像素比。
  const viewport = layers.find(layer => layer.backendNodeId === root.backendNodeId && layer.width && layer.height)
  assert.ok(viewport, '应取得文档的整窗合成层')
  return layers.filter(layer => layer.drawsContent && nodes.has(layer.backendNodeId) &&
    layer.width >= viewport.width && layer.height >= viewport.height).map(layer => nodes.get(layer.backendNodeId))
}

async function buttonCoverage(contents, bounds) {
  const pixels = (await contents.capturePage(bounds)).toBitmap()
  assert.ok(pixels.length, '应取得原生窗口像素')
  let dark = 0
  for (let i = 0; i < pixels.length; i += 4) {
    if (Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) < 140) dark++
  }
  return dark / (pixels.length / 4)
}

async function verify() {
  const url = new URL('/test/session-controls-preview.html?background&scene=session&sidebar&theme=light', app.commandLine.getSwitchValue('preview-origin'))
  app.dock?.hide()
  const window = new BrowserWindow({ width: 1198, height: 820, useContentSize: true, show: false, titleBarStyle: 'hidden' })
  // 原生宿主先建立显示表面，子视图才能获得可见帧。
  await window.loadURL('about:blank')
  const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } })
  const contents = view.webContents
  const evaluate = fn => contents.executeJavaScript(`(${fn})()`)
  const waitFor = async (condition, message) => {
    const deadline = Date.now() + 15_000
    while (!await evaluate(condition)) {
      assert.ok(Date.now() < deadline, message)
      await delay(25)
    }
  }
  const [width, height] = window.getContentSize()
  window.contentView.addChildView(view)
  view.setBounds({ x: 0, y: 0, width, height })
  window.showInactive()
  try {
    await contents.loadURL(url.href)
    await waitFor(() => !document.hidden && Boolean(document.querySelector('.composer-send')), '未显示会话输入框')
    contents.debugger.attach('1.3')
    await contents.debugger.sendCommand('DOM.enable')
    const plain = await paintedWindowLayers(contents)
    await evaluate(async () => {
      const { usePrefs } = await import('/src/shared/prefs/store.ts')
      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#deeade'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      usePrefs.setState({ customBackground: { image: canvas.toDataURL(), blur: 3, opacity: 65 } })
    })
    await waitFor(() => Boolean(document.querySelector('.theme-background img')?.naturalWidth), '静图未完成加载')
    // 先抓取已绘制的壁纸帧，再读合成树，避免读到启用壁纸前的提交。
    await contents.capturePage()
    const extra = (await paintedWindowLayers(contents)).filter(node => !plain.includes(node))
    assert.deepEqual(extra, [], '静图不应为壁纸或应用根节点新增整窗绘制层')

    for (const zoom of [0.85, 1.2, 1]) {
      contents.setZoomFactor(zoom)
      const viewportWidth = await evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(innerWidth)))))
      assert.ok(Math.abs(viewportWidth - width / zoom) < 1, `视口应应用 ${zoom * 100}% 缩放`)
      await verifyStaticWallpaper(evaluate)
    }

    const bounds = await evaluate(() => {
      const { x, y, width, height } = document.querySelector('.composer-send').getBoundingClientRect()
      return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) }
    })
    const baseline = await buttonCoverage(contents, bounds)
    assert.ok(baseline > 0.3 && baseline < 0.95, '浅色壁纸上应可见墨色圆形按钮')
    await evaluate(async () => {
      const { useSessions } = await import('/src/features/sessions/store.ts')
      const id = 'preview-session'
      const timer = setInterval(() => {
        const view = useSessions.getState().views[id]
        const messages = view.messages.map(message => message.id === 'assistant'
          ? { ...message, parts: [{ type: 'text', text: message.parts[0].text + ' 继续输出' }] }
          : message)
        useSessions.setState(state => ({ views: { ...state.views, [id]: { ...view, messages } } }))
      }, 32)
      window.addEventListener('pagehide', () => clearInterval(timer), { once: true })
    })
    for (let i = 0; i < 60; i++) {
      await delay(16)
      const coverage = await buttonCoverage(contents, bounds)
      assert.ok(Math.abs(coverage - baseline) < 0.1, `回复更新第 ${i + 1} 次采样的按钮占比为 ${coverage}，初始为 ${baseline}`)
    }
    const rendered = await evaluate(() => document.querySelector('[data-message-id="assistant"]').textContent)
    assert.ok(rendered.includes('继续输出 继续输出'), '采样期间应渲染多次回复更新')
    console.log(`通过 Electron ${process.versions.electron} 静图合成、85%/120%/100% 缩放和 60 次原生画面采样`)
  } finally {
    contents.close()
    window.destroy()
  }
}

app.whenReady().then(verify).then(() => app.exit(0), error => {
  console.error(error)
  app.exit(1)
})
