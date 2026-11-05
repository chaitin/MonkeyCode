/**
 * [INPUT]: 依赖 node:test、assert 与 protocol/browser 的参数、分块和能力协商函数。
 * [OUTPUT]: 验证工具参数边界、等待条件与截图恢复、搜索/下载准确参数及标签页 ID 来源指引、脚本调用、URL、消息分块和协议兼容；Agent 无浏览器面板参数或控制工具。
 * [POS]: 扩展使用的共享协议回归测试；不连接浏览器或桌面宿主。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { BROWSER_AGENT_TOOL_NAMES, BROWSER_EXTENSION_TOOL_NAMES, BROWSER_FRAME_LIMIT, BROWSER_LEGACY_TOOLS, BROWSER_PROTOCOL_VERSION, BROWSER_URL_LIMIT, BROWSER_TOOLS, BrowserMessageReader, browserCapabilities, browserMessageFrames, browserOrigin, negotiateBrowserProtocol, parseBrowserTool } from '@monkeyai/protocol/browser'

test('观察工具参数不能注入身份或脚本，脚本使用独立交互工具', () => {
  for (const field of ['sessionId', 'accountId', '_meta', 'script', '__proto__']) {
    const args = JSON.parse(JSON.stringify({ tabId: 't1' }).slice(0, -1) + `,"${field}":"evil"}`)
    assert.throws(() => parseBrowserTool('browser_snapshot', args), /invalid_browser_arguments/)
  }
  assert.equal(parseBrowserTool('browser_press_key', { tabId: 't', snapshotId: 's', key: 'Control+z' }).args.key, 'Control+z')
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

test('脚本工具说明明确必填参数、页面来源和正确示例，保持参数校验不变', () => {
  const tool = BROWSER_TOOLS.find(tool => tool.name === 'browser_evaluate')!
  assert.deepEqual(tool.inputSchema.required, ['tabId', 'expression'])
  assert.equal(tool.inputSchema.additionalProperties, false)
  assert.deepEqual(Object.keys(tool.inputSchema.properties), ['tabId', 'frameId', 'expression'])
  assert.match(tool.description, /Requires both tabId and expression/)
  assert.match(tool.description, /script is not a valid parameter/)
  assert.match(tool.description, /browser_tabs/)
  assert.match(tool.description, /never invent/)
  assert.match(tool.description, /no default tab/)
  assert.ok(tool.description.includes('{ tabId: tab.id, expression: "document.title" }'))
  assert.match(tool.inputSchema.properties.expression.description ?? '', /JavaScript code/)

  const args = { tabId: 't1', expression: 'document.title' }
  assert.deepEqual(parseBrowserTool('browser_evaluate', args).args, args)
  assert.deepEqual(parseBrowserTool('browser_evaluate', { ...args, frameId: 'f1' }).args, { ...args, frameId: 'f1' })
  for (const invalid of [
    { tabId: 't1', script: 'document.title' },
    { expression: 'document.title' },
    { tabId: 't1' },
    { ...args, script: 'document.title' },
  ]) assert.throws(() => parseBrowserTool('browser_evaluate', invalid), /invalid_browser_arguments/)
})

test('搜索说明明确 queries 数组，不接受猜测的 query 字段或标量', () => {
  const tool = BROWSER_TOOLS.find(tool => tool.name === 'browser_research')!
  assert.deepEqual(tool.inputSchema.required, ['queries'])
  assert.match(tool.description, /Requires queries: an array of 1 to 8 search strings/)
  assert.match(tool.description, /query is not a valid parameter/)
  assert.ok(tool.description.includes('{ queries: ["company official logo"] }'))
  assert.match(tool.inputSchema.properties.queries.description ?? '', /Use queries, not query/)
  const args = { queries: ['百智办公 logo'], engine: 'baidu' }
  assert.deepEqual(parseBrowserTool(tool.name, args).args, args)
  for (const invalid of [{ query: args.queries }, { queries: '百智办公 logo' }, { queries: [] }, { queries: args.queries, query: args.queries }]) {
    assert.throws(() => parseBrowserTool(tool.name, invalid), /invalid_browser_arguments/)
  }
})

test('标签页说明将返回的 id 映射到必填 tabId，下载不猜默认页或保存路径', () => {
  const tabs = BROWSER_TOOLS.find(tool => tool.name === 'browser_tabs')!
  assert.match(tabs.description, /Returns tab objects in data/)
  assert.match(tabs.description, /returned field is id, not tabId/)
  assert.match(tabs.description, /No tool implicitly selects the active tab/)
  for (const tool of BROWSER_TOOLS.filter(tool => Object.hasOwn(tool.inputSchema.properties, 'tabId'))) {
    assert.ok(tool.inputSchema.required.includes('tabId'), tool.name)
    assert.match(tool.inputSchema.properties.tabId.description ?? '', /copy the id field/)
    assert.match(tool.inputSchema.properties.tabId.description ?? '', /There is no default tab; never invent an ID/)
  }
  const download = BROWSER_TOOLS.find(tool => tool.name === 'browser_download')!
  assert.deepEqual(download.inputSchema.required, ['tabId', 'url'])
  assert.match(download.description, /Requires tabId and url/)
  assert.match(download.description, /file name, not a destination path/)
  assert.match(download.description, /use browser_downloads to wait for completion and obtain the local path/)
  assert.throws(() => parseBrowserTool(download.name, { url: 'https://example.com/logo.png' }), /invalid_browser_arguments/)
  assert.throws(() => parseBrowserTool(download.name, { tabId: 't1', url: 'https://example.com/logo.png', filename: '/tmp/logo.png' }), /invalid_browser_arguments/)
})

test('等待摘要明确必填条件，超时不能代替条件且文字和网址必须指定目标', () => {
  const tool = BROWSER_TOOLS.find(tool => tool.name === 'browser_wait')!
  assert.deepEqual(tool.inputSchema.required, ['tabId', 'condition'])
  assert.equal(tool.inputSchema.additionalProperties, false)
  assert.match(tool.description, /Requires tabId and condition/)
  assert.ok(tool.description.includes('{ tabId: tab.id, condition: "ready", timeoutMs: 3000 }'))
  assert.match(tool.description, /text and url also require value/)
  assert.match(tool.description, /timeoutMs is a maximum wait, not a sleep duration/)
  assert.match(tool.description, /do not ignore invalid input/)
  assert.match(tool.inputSchema.properties.condition.description ?? '', /Required/)
  for (const args of [
    { tabId: 't1', condition: 'ready', timeoutMs: 3000 },
    { tabId: 't1', condition: 'text', value: 'Welcome' },
    { tabId: 't1', condition: 'url', value: '/home' },
  ]) assert.deepEqual(parseBrowserTool(tool.name, args).args, args)
  for (const args of [
    { tabId: 't1', timeoutMs: 3000 },
    { tabId: 't1', condition: 'text' },
    { tabId: 't1', condition: 'url' },
    { tabId: 't1', condition: 'sleep', timeoutMs: 3000 },
  ]) assert.throws(() => parseBrowserTool(tool.name, args), /invalid_browser_arguments/)
})

test('截图摘要明确无需元素引用，状态过期只重试观察而不重放成功操作', () => {
  const tool = BROWSER_TOOLS.find(tool => tool.name === 'browser_screenshot')!
  assert.deepEqual(tool.inputSchema.required, ['tabId'])
  assert.deepEqual(Object.keys(tool.inputSchema.properties), ['tabId'])
  assert.match(tool.description, /No element snapshot is required/)
  assert.match(tool.description, /stale_ref/)
  assert.match(tool.description, /browser_snapshot/)
  assert.match(tool.description, /retry only the screenshot/)
  assert.match(tool.description, /do not replay successful navigation or input/)
})

test('原生桥接与扩展、桌面使用同一协议版本', () => {
  const native = readFileSync(new URL('../../browser-native-host/main.go', import.meta.url), 'utf8')
  assert.equal(Number(native.match(/const protocolVersion = (\d+)/)?.[1]), BROWSER_PROTOCOL_VERSION)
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

test('任务输入支持单条检索、长表单和绝对路径上传，保留参数身份边界', () => {
  assert.deepEqual(parseBrowserTool('browser_research', { queries: ['one focused query'] }).args.queries, ['one focused query'])
  const target = { tabId: 't', snapshotId: 's', ref: 'e1' }
  assert.equal(String(parseBrowserTool('browser_fill', { ...target, text: 'x'.repeat(65536) }).args.text).length, 65536)
  for (const path of ['/tmp/report.txt', 'C:\\reports\\report.txt']) assert.deepEqual(parseBrowserTool('browser_upload', { ...target, paths: [path] }).args.paths, [path])
  for (const args of [{ ...target }, { ...target, paths: ['relative.txt'] }, { ...target, paths: ['/tmp/a'], fileIds: ['f'] }]) assert.throws(() => parseBrowserTool('browser_upload', args), /invalid_browser_arguments/)
  assert.equal(BROWSER_EXTENSION_TOOL_NAMES.includes('browser_recover'), false)
  assert.equal(BROWSER_AGENT_TOOL_NAMES.includes('browser_recover'), true)
})

test('完整中文查询编码后的 URL 仍可导航、打开和下载；超出共享上限则拒绝', () => {
  const query = '中'.repeat(4096)
  parseBrowserTool('browser_research', { queries: [query] })
  const url = 'https://www.baidu.com/s?wd=' + encodeURIComponent(query)
  for (const name of ['browser_navigate', 'browser_builtin_open', 'browser_open_tab', 'browser_download']) {
    const args = name === 'browser_navigate' || name === 'browser_download' ? { tabId: 'tab', url } : { url }
    assert.equal(parseBrowserTool(name, args).args.url, url)
    assert.throws(() => parseBrowserTool(name, { ...args, url: 'https://example.com/' + 'x'.repeat(BROWSER_URL_LIMIT) }), /invalid_browser_arguments/)
  }
  assert.throws(() => browserOrigin('https://example.com/' + '中'.repeat(BROWSER_URL_LIMIT / 3)), /invalid_browser_url/)
})
