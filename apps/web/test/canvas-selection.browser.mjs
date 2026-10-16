import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { chromium } from 'playwright'
import sharp from 'sharp'

// 单独运行：node apps/web/test/canvas-selection.browser.mjs（需要 Playwright Chromium 或系统 Chrome）。
const files = ['design-canvas.css', 'canvas-groups.css', 'text-whiteboard.css', 'video-subtitles.css', 'video-playback.css']
const sources = files.map(file => readFileSync(new URL(`../src/features/design-canvas/${file}`, import.meta.url), 'utf8'))
const kinds = ['is-image', 'is-video', 'is-audio', 'is-text', 'is-group', 'is-media-project', '', 'is-slide', 'is-pass-through']

test('canvas selection strokes stay screen-sized in Chromium, including actual rendered pixels', async () => {
  const browser = await chromium.launch({ headless: true, ...(existsSync(chromium.executablePath()) ? {} : { channel: 'chrome' }) })
  let checks = 0, pixelChecks = 0
  try {
    for (const deviceScaleFactor of [1, 2]) {
      const page = await browser.newPage({ viewport: { width: 1200, height: 800 }, deviceScaleFactor })
      for (const reverse of [false, true]) {
        await page.setContent(`<style>:root { --background:#fff; --foreground:#111; --border:#aaa; --ring:#0077ee; --primary:#557711; --muted-foreground:#666; } ${(reverse ? [...sources].reverse() : sources).join('\n')}</style><div class="design-canvas-world"><div id="node" style="left:0;top:0;width:100px;height:50px"></div></div>`)
        for (const scale of [0.1, 0.25, 0.75, 1, 1.5, 2, 4, 8]) {
          const results = await page.evaluate(({ scale, kinds }) => {
            const world = document.querySelector('.design-canvas-world')
            world.style.transform = `translate(100px,100px) scale(${scale})`
            for (const [name, value] of Object.entries({ '--selection-outline-width': 1, '--selection-dash-width': 1.5, '--selection-dash-length': 8, '--selection-dash-cycle': 14, '--control-border-width': 1, '--resize-handle-size': 10, '--rotate-handle-size': 10 })) world.style.setProperty(name, `${value / scale}px`)
            const node = document.querySelector('#node'), list = []
            const sample = (name, expected, target = node, pseudo) => {
              const css = getComputedStyle(target, pseudo)
              list.push({ name, expected, shadow: css.boxShadow, outline: css.outlineStyle, border: css.borderTopWidth, borderColor: css.borderTopColor, backgroundSize: css.backgroundSize })
            }
            for (const kind of kinds) for (const state of ['', 'is-selected', 'is-node-editing', 'is-selected is-locked', 'is-selected is-html-editing']) {
              node.className = `design-canvas-node ${kind} ${state}`
              sample(`${kind} ${state}`, 1)
            }
            for (const [kind, state, width] of [['is-video', 'is-watermark-editing', 1.5], ['is-group', 'is-group-drop-target', 2], ['is-media-project', 'is-media-project-drop-target', 1.5], ['is-video', 'is-sequence-drop-target', 1.5], ['is-video', 'is-sequence-drop-rejected', 1.5]]) for (const selected of ['', 'is-selected']) {
              node.className = `design-canvas-node ${kind} ${state} ${selected}`
              sample(`${state} ${selected}`, width)
            }
            for (const className of ['design-canvas-marquee', 'design-crop-selection', 'design-canvas-resize', 'design-canvas-rotate', 'video-subtitle-hit is-selected', 'video-subtitle-inline']) {
              node.className = className
              sample(className, className === 'design-crop-selection' ? 2 : 1)
            }
            node.className = 'design-canvas-node is-video is-empty'
            for (const className of ['design-canvas-image-placeholder', 'design-canvas-video-placeholder']) {
              node.innerHTML = `<div class="${className}"></div>`
              sample(className, 1.5, node.firstElementChild, '::after')
            }
            node.innerHTML = ''
            return list
          }, { scale, kinds })
          for (const result of results) {
            assert.equal(result.outline, 'none', result.name)
            if (result.name.endsWith('placeholder')) {
              assert.equal(result.border, '0px', result.name)
              assert.ok(Math.abs(parseFloat(result.backgroundSize.split(',')[0].split(' ')[1]) * scale - 1.5) < 1e-5, result.name)
            } else {
              const spreads = [...result.shadow.matchAll(/0px 0px 0px ([\d.]+)px/g)].map(match => Number(match[1]) * scale)
              assert.ok(spreads.some(width => Math.abs(width - result.expected) < 1e-5), `${result.name} scale=${scale} ${result.shadow}`)
              if (result.border !== '0px') assert.equal(result.borderColor, 'rgba(0, 0, 0, 0)', result.name)
            }
            checks++
          }
        }
      }
      for (const scale of [1, 2, 4, 8]) {
        await page.evaluate(scale => {
          const world = document.querySelector('.design-canvas-world')
          world.style.transform = `translate(100px,100px) scale(${scale})`
          world.style.setProperty('--selection-outline-width', `${1 / scale}px`)
        }, scale)
        for (const kind of kinds) {
          await page.evaluate(kind => { document.querySelector('#node').className = `design-canvas-node ${kind} is-selected` }, kind)
          const { data, info } = await sharp(await page.screenshot()).removeAlpha().raw().toBuffer({ resolveWithObject: true })
          let dark = 0
          // 只采样外侧边框中点：避开圆角，也不能把视频自身的黑色背景算成描边。
          const x = (100 + 50 * scale) * deviceScaleFactor
          for (let y = 95 * deviceScaleFactor; y < 100 * deviceScaleFactor; y++) {
            const offset = (y * info.width + x) * info.channels
            if (data[offset] < 60 && data[offset + 1] < 60 && data[offset + 2] < 60) dark++
          }
          assert.equal(dark, deviceScaleFactor, `${kind} DPR=${deviceScaleFactor} scale=${scale}`)
          pixelChecks++
        }
      }
      await page.setContent(`<style>${sources.join('\n')}</style><div class="design-canvas-world"><svg class="design-pen-overlay" width="100" height="50" viewBox="0 0 1 1" preserveAspectRatio="none"><path class="design-pen-path" d="M .1 .5 L .9 .5" /></svg></div>`)
      for (const scale of [1, 2, 4, 8]) {
        const stroke = await page.evaluate(scale => {
          const world = document.querySelector('.design-canvas-world')
          world.style.transform = `translate(100px,100px) scale(${scale})`
          world.style.setProperty('--selection-outline-width', `${1 / scale}px`)
          return getComputedStyle(document.querySelector('.design-pen-path')).strokeWidth
        }, scale)
        assert.equal(parseFloat(stroke) * scale, 2)
        const { data, info } = await sharp(await page.screenshot()).removeAlpha().raw().toBuffer({ resolveWithObject: true })
        const x = (100 + 50 * scale) * deviceScaleFactor, center = (100 + 25 * scale) * deviceScaleFactor
        let orange = 0
        for (let y = center - 12 * deviceScaleFactor; y < center + 12 * deviceScaleFactor; y++) {
          const offset = (y * info.width + x) * info.channels
          if (data[offset] > 220 && data[offset + 1] > 70 && data[offset + 1] < 170 && data[offset + 2] < 90) orange++
        }
        assert.equal(orange, 2 * deviceScaleFactor, `钢笔路径 DPR=${deviceScaleFactor} scale=${scale}`)
        pixelChecks++
      }
      await page.setContent(`<style>${sources.join('\n')}</style><button id="fullscreen">全屏</button><div class="design-canvas-world" style="transform:translate(100px,100px) scale(4);--selection-outline-width:.25px;--control-border-width:.25px"><div class="design-video-picture"><button class="video-subtitle-hit is-selected" style="width:100px;height:30px"></button></div></div>`)
      await page.locator('#fullscreen').evaluate(button => { button.onclick = () => document.querySelector('.design-video-picture').requestFullscreen() })
      await page.click('#fullscreen')
      await page.waitForFunction(() => document.fullscreenElement !== null)
      const fullscreen = await page.evaluate(() => ({ line: getComputedStyle(document.fullscreenElement).getPropertyValue('--selection-outline-width'), shadow: getComputedStyle(document.querySelector('.video-subtitle-hit')).boxShadow }))
      assert.equal(fullscreen.line, '1px', '全屏脱离画布变换后须重置逆缩放')
      assert.match(fullscreen.shadow, /0px 0px 0px 1px/)
      await page.evaluate(() => document.exitFullscreen())
      await page.close()
    }
    console.log(`${checks} 项真实样式检查、${pixelChecks} 项描边像素检查及全屏重置检查通过`)
  } finally { await browser.close() }
})
