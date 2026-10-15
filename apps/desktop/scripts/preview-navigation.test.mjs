/**
 * [INPUT]: 依赖平台默认 frame 导航策略。
 * [OUTPUT]: 验证主 frame 与 about:blank/srcdoc 的例外。
 * [POS]: 主窗口 frame 保护的纯函数回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { preventPreviewNavigation } from '../src/platform/frame-navigation.ts'

test('HTML preview frames cannot navigate to a server, local file, or the host app', () => {
  for (const url of ['https://example.invalid/?data=value', 'http://localhost:5180', 'file:///private/file', 'app://monkeyai/', 'data:text/html,test', 'javascript:alert(1)']) {
    let blocked = false
    preventPreviewNavigation({
      isMainFrame: false,
      url,
      preventDefault: () => {
        blocked = true
      },
    })
    assert.equal(blocked, true, url)
  }
})

test('preview documents can initialize and main-window navigation keeps its existing handler', () => {
  for (const event of [
    { isMainFrame: false, url: 'about:srcdoc' },
    { isMainFrame: false, url: 'about:blank#preview' },
    { isMainFrame: true, url: 'app://monkeyai/sessions/s' },
  ]) {
    preventPreviewNavigation({ ...event, preventDefault: () => assert.fail('unexpected navigation block') })
  }
})
