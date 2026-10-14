/**
 * [INPUT]: 依赖 node:test、assert 与 protocol/browser 的参数、分块和能力协商函数。
 * [OUTPUT]: 验证工具参数边界、URL、消息分块和协议兼容；Agent 无浏览器面板参数或控制工具。
 * [POS]: 扩展使用的共享协议回归测试；不连接浏览器或桌面宿主。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BROWSER_AGENT_TOOL_NAMES, BROWSER_EXTENSION_TOOL_NAMES, BROWSER_FRAME_LIMIT, BROWSER_LEGACY_TOOLS, BROWSER_PROTOCOL_VERSION, BROWSER_TOOLS, BrowserMessageReader, browserCapabilities, browserMessageFrames, browserOrigin, negotiateBrowserProtocol, parseBrowserTool } from '@monkeyai/protocol/browser'

test('tool input cannot introduce an identity or executable expression', () => {
  for (const field of ['sessionId', 'accountId', '_meta', 'script', '__proto__']) {
    const args = JSON.parse(JSON.stringify({ tabId: 't1' }).slice(0, -1) + `,"${field}":"evil"}`)
    assert.throws(() => parseBrowserTool('browser_snapshot', args), /invalid_browser_arguments/)
  }
  assert.throws(() => parseBrowserTool('browser_press_key', { tabId: 't', snapshotId: 's', key: 'Meta+Q' }))
  assert.throws(() => parseBrowserTool('browser_wait', { tabId: 't', condition: 'text', value: 'ok', timeoutMs: Infinity }))
  assert.throws(() => parseBrowserTool('browser_builtin_open', { url: 'file:///etc/passwd' }), /invalid_browser_url/)
  assert.deepEqual(parseBrowserTool('browser_research', { queries: ['a', 'b', 'c'] }).args, { queries: ['a', 'b', 'c'] })
  assert.deepEqual(parseBrowserTool('browser_builtin_open', { url: 'https://example.com/source' }).args, { url: 'https://example.com/source' })
  for (const visible of [true, false]) {
    assert.throws(() => parseBrowserTool('browser_research', { queries: ['a', 'b', 'c'], visible }), /invalid_browser_arguments/)
    assert.throws(() => parseBrowserTool('browser_builtin_open', { url: 'https://example.com/source', visible }), /invalid_browser_arguments/)
  }
  for (const name of ['browser_builtin_set_visibility', 'browser_builtin_get_visibility']) {
    assert.throws(() => parseBrowserTool(name, {}), /unsupported_capability/)
    assert.equal(BROWSER_AGENT_TOOL_NAMES.some(tool => tool === name), false)
    assert.equal(BROWSER_TOOLS.some(tool => tool.name === name), false)
  }
  for (const name of ['browser_research', 'browser_builtin_open']) {
    assert.equal(Object.hasOwn(BROWSER_TOOLS.find(tool => tool.name === name)!.inputSchema.properties, 'visible'), false)
  }
})

test('origin matching retains scheme and port and rejects credentials and non-web schemes', () => {
  assert.equal(browserOrigin('https://example.com:8443/path?q=1'), 'https://example.com:8443')
  for (const url of ['file:///tmp/a', 'javascript:alert(1)', 'https://u:p@example.com/', 'chrome://settings']) assert.throws(() => browserOrigin(url))
  assert.notEqual(browserOrigin('https://example.com.evil.test'), browserOrigin('https://example.com'))
})

test('chunking round-trips large Unicode/control data within the native frame limit', () => {
  const message = { type: 'response' as const, id: 'reply', result: { data: '\u0000中文😀'.repeat(60_000) } }
  const frames = browserMessageFrames(message, 'chunks')
  const reader = new BrowserMessageReader()
  let result: unknown
  for (const frame of frames) {
    assert.ok(Buffer.byteLength(frame) <= BROWSER_FRAME_LIMIT)
    result = reader.read(JSON.parse(frame))
  }
  assert.deepEqual(result, message)
})

test('out of order, expired and duplicate chunks are rejected', () => {
  const first = { type: 'chunk', id: 'chunks', index: 0, total: 2, data: '{' }
  const reader = new BrowserMessageReader()
  assert.equal(reader.read(first, 0), null)
  assert.throws(() => reader.read(first, 1), /invalid_bridge_chunk/)
  assert.throws(() => reader.read({ ...first, index: 1, data: '}' }, 11_000), /invalid_bridge_chunk/)
  assert.throws(() => reader.read({ ...first, id: undefined }), /invalid_bridge_chunk/)
})

test('mixed component versions negotiate only the shared protocol and explicitly supported tools', () => {
  const current = BROWSER_PROTOCOL_VERSION
  assert.equal(negotiateBrowserProtocol(current), current)
  assert.equal(negotiateBrowserProtocol(current + 1, 1), current, 'a newer peer still speaks this version')
  // A peer stuck on an older version, or one that has moved past this one, cannot talk.
  for (const range of [[current + 1, current + 1], [current - 1, current - 1], [0, 0], [current, -1], [Infinity, 1], [current + 0.5, current]]) assert.throws(() => negotiateBrowserProtocol(range[0], range[1]), /version_mismatch/)
  assert.deepEqual(browserCapabilities(undefined), BROWSER_LEGACY_TOOLS)
  assert.deepEqual(browserCapabilities(['browser_snapshot', 'browser_future', 'browser_snapshot']), ['browser_snapshot'])
  assert.deepEqual(browserCapabilities([]), [])
  assert.equal(BROWSER_AGENT_TOOL_NAMES.includes('browser_focus_tab'), false, 'agents cannot bring a browser window to the foreground')
  assert.equal(BROWSER_EXTENSION_TOOL_NAMES.includes('browser_focus_tab'), true, 'the desktop UI keeps its explicit view-page control')
  assert.equal(BROWSER_EXTENSION_TOOL_NAMES.includes('browser_research'), false)
  assert.equal(BROWSER_EXTENSION_TOOL_NAMES.includes('browser_builtin_open'), false)
  for (const value of [null, 'browser_click', [null], ['browser.evaluate'], new Array(129).fill('browser_tabs')]) assert.throws(() => browserCapabilities(value), /invalid_browser_capabilities/)
})
