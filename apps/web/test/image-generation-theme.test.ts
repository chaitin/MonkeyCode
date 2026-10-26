/**
 * [INPUT]: 依赖真实生成点阵、隔离 DOM 与可记录的画布替身。
 * [OUTPUT]: 验证根节点主题变化后按新底色重采点色，暗底白点不会留在亮底上。
 * [POS]: 生成占位的主题切换回归，不生成图片。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement, act } from 'react'
import { fileURLToPath } from 'node:url'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

function parseColor(value: string): [number, number, number, number] {
  const hex = value.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)
  if (hex) {
    const raw = hex[1].length === 3 ? hex[1].split('').map(channel => channel + channel).join('') : hex[1]
    return [parseInt(raw.slice(0, 2), 16), parseInt(raw.slice(2, 4), 16), parseInt(raw.slice(4, 6), 16), 255]
  }
  const rgb = value.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i)
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), 255]
  return [0, 0, 0, 255]
}

test('dither dots are resampled when the document theme changes', async t => {
  const dom = createMarkdownDom()
  const paints: string[] = []
  let background = 'rgb(28, 28, 30)'
  const nativeStyle = window.getComputedStyle.bind(window)
  window.matchMedia = (query: string) => ({
    matches: query.includes('prefers-reduced-motion'),
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent() { return false },
  })
  window.getComputedStyle = ((element: Element) => {
    const style = nativeStyle(element)
    return new Proxy(style, {
      get(target, prop, receiver) {
        if (prop === 'backgroundColor') return background
        const value = Reflect.get(target, prop, receiver)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
  }) as typeof window.getComputedStyle
  window.HTMLCanvasElement.prototype.getContext = function () {
    let fill = '#000000'
    let pixel = new Uint8ClampedArray([0, 0, 0, 255])
    return {
      set fillStyle(value: string) { fill = value },
      get fillStyle() { return fill },
      fillRect() { pixel = Uint8ClampedArray.from(parseColor(fill)) },
      getImageData() { return { data: pixel } },
      clearRect() {},
      setTransform() {},
      beginPath() {},
      arc() {},
      fill() { paints.push(fill) },
      globalAlpha: 1,
    }
  } as unknown as typeof HTMLCanvasElement.prototype.getContext

  const loader = createSourceLoader({
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
  })
  const { ImageGeneration } = loader.load(fileURLToPath(new URL('../../../packages/ui/src/components/image-generation.tsx', import.meta.url)))
  const container = document.createElement('div')
  document.body.append(container)
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(container)
  t.after(async () => {
    await act(async () => root.unmount())
    container.remove()
    dom.close()
  })

  await act(async () => { root.render(createElement(ImageGeneration, { status: 'generating', showStatus: false })) })
  assert.equal(paints.at(-1), '#f5f6f8', 'dark field uses light dots')

  background = 'rgb(250, 250, 248)'
  await act(async () => { document.documentElement.dataset.theme = 'century-blue' })
  await dom.settle()
  assert.equal(paints.at(-1), '#1c1c1e', 'switching to a light theme resamples dark dots without refresh')
})
