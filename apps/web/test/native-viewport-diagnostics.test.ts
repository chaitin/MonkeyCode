/**
 * [INPUT]: 依赖 JSDOM、原生视口诊断适配器和内存日志接收器。
 * [OUTPUT]: 验证遮挡来源、状态去重、失败重试与迟到失败隔离。
 * [POS]: web/test 的预览诊断回归；文件落盘与 IPC 校验由桌面日志测试覆盖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import type { NativeViewportDiagnostic } from '@monkeyai/host-bridge'
import { createNativeViewportReporter } from '../src/features/workspace/native-viewport-diagnostics.ts'
import type { NativeViewportObstruction } from '../src/features/workspace/native-viewport.ts'

const { JSDOM } = createRequire(import.meta.url)('jsdom')

test('diagnostics identify blockers, record changes once and exclude page contents', t => {
  const dom = new JSDOM('<!doctype html><body><section><div role="menu" data-slot="dropdown-menu-content" data-open>PRIVATE_TEXT<input value="PRIVATE_INPUT"><a href="https://private.test/?token=SECRET">link</a></div></section></body>')
  t.after(() => dom.window.close())
  const popup = dom.window.document.querySelector('[role="menu"]') as HTMLElement
  const reports: NativeViewportDiagnostic[] = []
  const report = createNativeViewportReporter('browser', async entry => { reports.push(entry) })
  const viewport = { x: 500, y: 100, width: 500, height: 600 }
  const blocker = (element: HTMLElement): NativeViewportObstruction => ({ element, reason: 'hit-test', bounds: new dom.window.DOMRect(450, 200, 300, 200), overlap: { x: 500, y: 200, width: 250, height: 200 }, style: dom.window.getComputedStyle(element) })
  report('visible', viewport, null, false)
  report('obscured', viewport, blocker(popup), false)
  report('obscured', { ...viewport, height: 601 }, blocker(popup), false)
  assert.equal(reports.length, 2, 'repeated layout measurements do not flood the log')
  const entry = reports[1]!
  assert.equal(entry.surface, 'browser')
  assert.equal(entry.viewportId, reports[0]!.viewportId)
  assert.equal(entry.obstruction?.element.tag, 'div')
  assert.equal(entry.obstruction?.element.slot, 'dropdown-menu-content')
  assert.equal(dom.window.document.querySelector(entry.obstruction!.element.path), popup, 'the structural path locates the actual source element')
  assert.equal(entry.obstruction?.open, true)
  assert.equal(entry.obstruction?.closed, false)
  assert.equal(entry.obstruction?.style.opacity, '1')
  assert.deepEqual(entry.obstruction?.overlap, { x: 500, y: 200, width: 250, height: 200 })
  assert.doesNotMatch(JSON.stringify(reports), /PRIVATE_TEXT|PRIVATE_INPUT|SECRET|private\.test/)

  const replacement = popup.cloneNode(true) as HTMLElement
  popup.replaceWith(replacement)
  report('obscured', viewport, blocker(replacement), false)
  assert.equal(reports.length, 3, 'a different element is recorded even at the same DOM path')
  assert.notEqual(reports[2]!.obstruction!.element.instance, entry.obstruction!.element.instance)
  report('obscured', viewport, { ...blocker(replacement), reason: 'inert' }, false)
  assert.equal(reports.length, 4, 'a changed rule is recorded while the viewport remains obscured')
  report('obscured', viewport, { ...blocker(replacement), reason: 'inert' }, true)
  assert.equal(reports.length, 5, 'a cached frame becoming available replaces a placeholder state')
  report('visible', viewport, null, true)
  report('released', viewport, null, true)
  assert.deepEqual(reports.slice(-2).map(value => [value.state, value.obstruction]), [['visible', null], ['released', null]])
  viewport.width = 900
  assert.equal(reports[0]!.viewport.width, 500, 'log entries are snapshots of geometry, not shared mutable objects')
})

test('missing or failing diagnostic hosts do not interrupt viewport decisions', async () => {
  const bounds = { x: 0, y: 0, width: 100, height: 100 }
  for (const send of [undefined, () => { throw new Error('preload unavailable') }, () => Promise.reject(new Error('IPC unavailable'))]) {
    const report = createNativeViewportReporter('html', send)
    assert.doesNotThrow(() => report('visible', bounds, null, false))
    assert.doesNotThrow(() => report('hidden', bounds, null, false))
  }
  await new Promise(resolve => setImmediate(resolve))
})

test('failed diagnostic sends can retry the same state and successful sends remain deduplicated', async () => {
  const bounds = { x: 0, y: 0, width: 100, height: 100 }
  for (const asynchronous of [false, true]) {
    let attempts = 0
    const received: NativeViewportDiagnostic[] = []
    const report = createNativeViewportReporter('browser', entry => {
      if (++attempts === 1) {
        if (asynchronous) return Promise.reject(new Error('temporary IPC error'))
        throw new Error('temporary preload error')
      }
      received.push(entry)
      return Promise.resolve()
    })
    report('visible', bounds, null, false)
    await new Promise(resolve => setImmediate(resolve))
    report('visible', bounds, null, false)
    await new Promise(resolve => setImmediate(resolve))
    report('visible', bounds, null, false)
    assert.equal(attempts, 2, 'the next measurement retries a failure, but not a successful record')
    assert.equal(received.length, 1)
  }
})

test('late failures cannot clear a newer deduplication state, including an A to B to A change', async () => {
  const bounds = { x: 0, y: 0, width: 100, height: 100 }
  const pending: Array<{ resolve(): void; reject(error: Error): void }> = []
  const report = createNativeViewportReporter('browser', () => new Promise<void>((resolve, reject) => { pending.push({ resolve, reject }) }))
  report('visible', bounds, null, false)
  report('visible', bounds, null, false)
  assert.equal(pending.length, 1, 'an in-flight send also suppresses duplicates')
  report('hidden', bounds, null, false)
  report('visible', bounds, null, false)
  pending[0]!.reject(new Error('old visible send failed'))
  pending[1]!.reject(new Error('old hidden send failed'))
  await new Promise(resolve => setImmediate(resolve))
  report('visible', bounds, null, false)
  assert.equal(pending.length, 3, 'old failures leave the newer visible send deduplicated')
  pending[2]!.reject(new Error('current visible send failed'))
  await new Promise(resolve => setImmediate(resolve))
  report('visible', bounds, null, false)
  assert.equal(pending.length, 4, 'only the latest failed send makes its state retryable')
  pending[3]!.resolve()
  await new Promise(resolve => setImmediate(resolve))
  report('visible', bounds, null, false)
  assert.equal(pending.length, 4)
})
