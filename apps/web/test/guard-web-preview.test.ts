/**
 * [INPUT]: 依赖共享 HTML 字节预算、媒体处理、幻灯片适配函数与源码加载器。
 * [OUTPUT]: 验证宽度适配、纵向滚动、已有 viewport 保留及加工后发布字节预算。
 * [POS]: test 的网页预览适配回归入口；检查注入 HTML 的布局约束。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MAX_HTML_ARTIFACT_BYTES, MAX_HTML_PREVIEW_BYTES, presentPrototypeMedia } from '@monkeyai/protocol/html-artifact'
import { fitSlidePreview } from '../src/pages/fit-slide-preview.ts'
import { createSourceLoader } from './helpers/load-source.ts'

const loader = createSourceLoader({})
const { guardWebPreview } = loader.load(loader.source('pages/guard-web-preview.ts'))

test('web preview fits the window width and stays vertically scrollable', () => {
  const guarded = guardWebPreview('<html><head></head><body><main style="width:1440px;height:900px;overflow:hidden">page</main></body></html>')
  assert.match(guarded, /name="viewport"/)
  assert.match(guarded, /data-monkeyai-responsive-guard/)
  assert.match(guarded, /overflow:auto!important/)
  assert.match(guarded, /document\.documentElement/)
  assert.match(guarded, /window\.innerWidth/)
  assert.match(guarded, /overflow-y','auto'/)
  assert.doesNotMatch(guarded, /overflowY='hidden'/)
})

test('the maximum accepted HTML leaves room for all browser preview transforms', () => {
  const shell = '<html><head></head><body><video controls></video></body></html>'
  const content = shell.replace('</body>', `${'x'.repeat(MAX_HTML_ARTIFACT_BYTES - Buffer.byteLength(shell))}</body>`)
  assert.equal(Buffer.byteLength(content), MAX_HTML_ARTIFACT_BYTES)
  for (const transform of [guardWebPreview, (html: string) => fitSlidePreview(html, 1920, 1080)]) {
    assert.ok(Buffer.byteLength(presentPrototypeMedia(transform(content))) <= MAX_HTML_PREVIEW_BYTES)
  }
})

test('an authored viewport is kept and the fit guard is still injected', () => {
  const guarded = guardWebPreview('<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body>page</body></html>')
  assert.equal(guarded.match(/name="viewport"/g)?.length, 1)
  assert.match(guarded, /data-monkeyai-responsive-guard/)
})
