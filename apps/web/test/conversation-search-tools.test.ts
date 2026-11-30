/**
 * [INPUT]: 工具搜索纯索引、真实调用记录 JSON 和受控全文读取。
 * [OUTPUT]: 验证等价 Unicode 写法在原始记录中的位置、工具语义范围、结构化文字中的隐藏字段过滤、多层转义与重复文字定位、版本保护、全文并发和关闭取消。
 * [POS]: 工具调用搜索回归，不调用模型或真实文件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { SessionHistoryPage, StoredMessage } from '@monkeyai/protocol'
import type { ToolCallView } from '../src/entities/tool-call/types'
import { createSourceLoader } from './helpers/load-source.ts'

const loader = createSourceLoader({})
const { ConversationSearchHistory } = loader.load(loader.source('features/sessions/conversation-search.ts')) as typeof import('../src/features/sessions/conversation-search')
const { toolSearchParts, toolRecordRange, toolSearchLabel } = loader.load(loader.source('entities/tool-call/tool-search.ts')) as typeof import('../src/entities/tool-call/tool-search')
const call = (id = 't', extra: Partial<ToolCallView> = {}): ToolCallView => ({ id, name: 'Bash', title: '执行命令', status: 'completed', ...extra })
const message: StoredMessage = { id: 'm', role: 'assistant', at: 2, parts: [{ type: 'text', text: '普通正文' }, { type: 'tool_call', toolCallId: 't' }] }
const page = (calls: ToolCallView[], eventSeq = 1): SessionHistoryPage => ({
  session: { id: 's', cwd: '/w', mode: 'auto', status: 'idle', createdAt: '', updatedAt: '' },
  messages: [message], toolCalls: Object.fromEntries(calls.map(call => [call.id, { kind: 'other', startedAt: 1, ...call, name: call.name ?? '' }])),
  eventSeq, olderCursor: null, newerCursor: null,
})

test('tool search includes visible semantic fields but not call identities, hidden handles or redacted values', () => {
  const history = new ConversationSearchHistory()
  history.add(page([call('t', { input: { command: 'pnpm build', file_path: '/work/report.md', nested: [{ enabled: false, limit: 0 }], sessionId: 'hidden-session', tabId: 'hidden-tab', password: '[REDACTED]' }, output: '失败 EACCES: 权限不足', summary: '检查构建结果' })]), null)
  for (const query of ['pnpm build', '/work/report.md', 'file_path', 'false', '0', 'EACCES', '检查构建结果']) {
    const hits = history.hits(query)
    assert.equal(hits.length, 1, query)
    assert.equal(hits[0]!.tool?.toolCallId, 't')
  }
  for (const query of ['hidden-session', 'hidden-tab', 'REDACTED', 'completed', 'toolCallId', '复制']) assert.equal(history.hits(query).length, 0, query)
  assert.equal(history.hits('普通正文')[0]!.tool, undefined)
})

test('decoded values map to their exact JSON fields including escapes, whitespace, repeated values and regex characters', () => {
  const text = 'C:\\work\\a[1].ts "quoted"\n\t第二行 😀'
  const tool = call('t', { input: { a: text, nested: [text, false, 0, null] }, output: text })
  const record = JSON.stringify(tool, null, 2)
  for (const part of toolSearchParts(tool)) {
    for (const query of ['C:\\work\\a[1].ts', '"quoted"', '第二行 😀', 'false', '0', 'null']) {
      const start = part.text.indexOf(query)
      if (start < 0) continue
      const range = toolRecordRange(tool, record, { target: { toolCallId: 't', partKey: part.key, ancestors: [] }, query, start, end: start + query.length })
      assert.ok(range, query)
      assert.equal(record.slice(...range), JSON.stringify(part.raw.slice(part.raw.indexOf(query.split(' ')[0]!), part.raw.indexOf(query.split(' ')[0]!) + query.length)).slice(1, -1), query)
    }
  }
  const parts = toolSearchParts(tool).filter(part => part.kind === 'value' && part.raw === text)
  const ranges = parts.map(part => toolRecordRange(tool, record, { target: { toolCallId: 't', partKey: part.key, ancestors: [] }, query: '第二行 😀', start: part.text.indexOf('第二行 😀'), end: part.text.length })!)
  assert.equal(new Set(ranges.map(range => range[0])).size, 3, '相同值应分别定位三个真实字段')
  const output = parts.find(part => part.path[0] === 'output')!
  const query = '"quoted" 第二行'
  const start = output.text.indexOf(query)
  const range = toolRecordRange(tool, record, { target: { toolCallId: 't', partKey: output.key, ancestors: [] }, query, start, end: start + query.length })!
  assert.equal(record.slice(...range), '\\"quoted\\"\\n\\t第二行')
})

test('serialized structures filter hidden values and map nested encoded text back to the original record', () => {
  const text = 'C:\\work\\报告.md "同名"\n第二行 😀'
  const nested = JSON.stringify({ snapshotId: 'hidden-nested-snapshot', label: text, token: '[已脱敏]' })
  const tool = call('t', { input: { nested }, output: JSON.stringify({ sessionId: 'hidden-output-session', nested, result: text, token: '[REDACTED]' }) })
  const history = new ConversationSearchHistory()
  history.add(page([tool]), null)
  for (const query of ['hidden-nested-snapshot', 'hidden-output-session', 'REDACTED', '已脱敏']) assert.equal(history.hits(query).length, 0, query)
  assert.equal(history.hits('第二行 😀').length, 3)
  const record = JSON.stringify(tool, null, 2)
  const offsets: number[] = []
  for (const part of toolSearchParts(tool).filter(part => part.raw === text)) {
    const query = '"同名" 第二行 😀'
    const start = part.text.indexOf(query)
    const range = toolRecordRange(tool, record, { target: { toolCallId: 't', partKey: part.key, ancestors: [] }, query, start, end: start + query.length })!
    assert.ok(range)
    let selected = record.slice(...range)
    for (let layer = 0; layer <= (part.encoded?.length ?? 0); layer++) selected = JSON.parse('"' + selected + '"')
    assert.equal(selected, '"同名"\n第二行 😀')
    offsets.push(range[0])
  }
  assert.equal(new Set(offsets).size, 3)
})

test('incomplete structured previews defer indexing until their filtered full output arrives', async () => {
  let complete!: (text: string) => void
  let changed!: () => void
  const history = new ConversationSearchHistory(undefined, '', () => changed(), () => new Promise(resolve => { complete = resolve }))
  history.add(page([call('t', { output: '{"snapshotId":"hidden-preview","text":"', outputTruncated: true })]), null)
  assert.equal(history.hits('hidden-preview').length, 0)
  await new Promise<void>(resolve => { changed = resolve; complete(JSON.stringify({ snapshotId: 'hidden-full', text: '完整可见正文' })) })
  assert.equal(history.hits('hidden-full').length, 0)
  assert.equal(history.hits('完整可见正文').length, 1)
})

test('overlaying visible tool calls keeps semantic text separate from the message body', () => {
  const history = new ConversationSearchHistory()
  const snapshot = page([call('t', { input: { command: '工具专属命令' }, output: '工具专属输出' })])
  history.add(snapshot, null)
  assert.equal(history.hits('工具专属命令', [message], true, 1, undefined, snapshot.toolCalls).length, 1)
  assert.equal(history.hits('工具专属输出', [message], true, 1, undefined, snapshot.toolCalls).length, 1)
  assert.equal(history.hits('普通正文', [message], true, 1, undefined, snapshot.toolCalls).length, 1)
})

test('nested calls are indexed once and retain parent expansion targets; newer tool-only snapshots win', () => {
  const history = new ConversationSearchHistory()
  const parent = call('t', { name: 'ExecuteCode', input: { code: '独有父脚本' } })
  const child = call('child', { parentToolCallId: 't', output: '旧工具输出' })
  history.add(page([parent, child]), null)
  const hit = history.hits('旧工具输出')[0]!
  assert.deepEqual(hit.tool?.ancestors, ['t'])
  assert.equal(hit.cursor, null)
  history.merge(page([parent, { ...child, output: '新工具输出' }], 3), null)
  history.merge(page([parent, child], 2), null)
  assert.equal(history.hits('旧工具输出').length, 0)
  assert.equal(history.hits('新工具输出').length, 1)
  assert.equal(history.hits('独有父脚本').length, 1)
})

test('localized card names use their own target and follow the current display label', () => {
  let readLabel = '读取文件'
  const translate = (key: string) => key === 'tools.actions.read' ? readLabel : key
  const history = new ConversationSearchHistory(undefined, '', undefined, undefined, tool => toolSearchLabel(tool, translate))
  history.add(page([call('t', { name: 'Read', title: 'Read', input: { file_path: '/w/report.md' } })]), null)
  const hit = history.hits('读取文件')[0]!
  assert.equal(hit.tool?.partKey, 'label')
  assert.equal(hit.tool?.toolCallId, 't')
  assert.equal(history.hits('复制').length, 0)
  readLabel = 'Read file'
  assert.equal(history.hits('读取文件').length, 0)
  assert.equal(history.hits('Read file').length, 1)
  assert.equal(toolSearchLabel(call('bash', { input: { description: '自定义命令说明' } }), translate), undefined)
})

test('summary notifications survive initial scan and stale snapshots without changing other tool fields', () => {
  const history = new ConversationSearchHistory()
  history.tools.summarize(['t'], '通知中的新小结')
  history.add(page([call('t', { summary: '过期小结', output: '正常工具输出' })], 3), null)
  assert.equal(history.hits('通知中的新小结').length, 1)
  history.tools.summarize(['t'], '再次更新的小结')
  history.merge(page([call('t', { summary: '过期小结', output: '正常工具输出' })], 3), null)
  assert.equal(history.hits('通知中的新小结').length, 0)
  assert.equal(history.hits('再次更新的小结').length, 1)
  assert.equal(history.hits('正常工具输出').length, 1)
})

test('truncated output is searched past the preview, shared across queries, and does not write into history payloads', async () => {
  let reads = 0
  let complete!: (text: string) => void
  let changed!: () => void
  const history = new ConversationSearchHistory(undefined, '', () => changed(), async () => { reads++; return new Promise<string>(resolve => { complete = resolve }) })
  const snapshot = page([call('t', { output: '预览', outputTruncated: true, outputLength: 100000 })])
  history.add(snapshot, null)
  assert.equal(history.tools.pending, 1)
  assert.equal(history.hits('尾部报错').length, 0)
  await new Promise<void>(resolve => { changed = resolve; complete('预览\n尾部报错') })
  assert.equal(history.tools.pending, 0)
  assert.equal(history.hits('尾部报错').length, 1)
  assert.equal(history.hits('预览').length, 1)
  assert.equal(reads, 1)
  assert.equal(snapshot.toolCalls.t!.output, '预览')
})

test('full-output reads are bounded and queued work stops when search closes', async () => {
  const resolvers: ((text: string) => void)[] = []
  let changed!: () => void
  const history = new ConversationSearchHistory(undefined, '', () => changed(), () => new Promise<string>(resolve => resolvers.push(resolve)))
  const snapshot = page(Array.from({ length: 4 }, (_, index) => call(index ? 'c' + index : 't', { parentToolCallId: index ? 't' : undefined, output: '预览', outputTruncated: true })))
  history.add(snapshot, null)
  assert.equal(resolvers.length, 2)
  history.dispose()
  changed = () => {}
  resolvers.forEach(resolve => resolve('完成'))
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
  assert.equal(resolvers.length, 2)
})

test('late older full output cannot overwrite a new snapshot, and failures remain explicit', async () => {
  const resolvers: ((text: string) => void)[] = []
  let changed!: () => void
  const history = new ConversationSearchHistory(undefined, '', () => changed(), () => new Promise<string>(resolve => resolvers.push(resolve)))
  history.add(page([call('t', { output: '旧预览', outputTruncated: true, outputLength: 100 })]), null)
  history.merge(page([call('t', { output: '新预览', outputTruncated: true, outputLength: 200 })], 2), null)
  await new Promise<void>(resolve => { changed = resolve; resolvers[1]!('新尾部') })
  await new Promise<void>(resolve => { changed = resolve; resolvers[0]!('旧尾部') })
  assert.equal(history.hits('新尾部').length, 1)
  assert.equal(history.hits('旧尾部').length, 0)
  const failed = new ConversationSearchHistory(undefined, '', () => changed(), async () => { throw new Error('FULL_OUTPUT_UNAVAILABLE') })
  await new Promise<void>(resolve => { changed = resolve; failed.add(page([call('t', { output: '仍可搜索预览', outputTruncated: true })]), null) })
  assert.equal(failed.tools.error, 'FULL_OUTPUT_UNAVAILABLE')
  assert.equal(failed.hits('仍可搜索预览').length, 1)
})

test('canonical equivalents locate original spelling in nested serialized tool output', () => {
  const text = '😀 "Cafe\u0301" / Café / 한 / [1].*'
  const tool = call('t', { output: JSON.stringify({ file: text }) })
  const record = JSON.stringify(tool, null, 2)
  const history = new ConversationSearchHistory()
  history.add(page([tool]), null)
  for (const [query, originals] of [
    ['CAFÉ', ['Cafe\u0301', 'Café']], ['cafe\u0301', ['Cafe\u0301', 'Café']], ['한', ['한']], ['[1].*', ['[1].*']],
  ] as const) {
    const hits = history.hits(query)
    assert.deepEqual(hits.map(hit => hit.match), originals)
    for (const hit of hits) {
      const range = toolRecordRange(tool, record, { target: hit.tool!, query, start: hit.start, end: hit.end })
      assert.ok(range)
      assert.equal(record.slice(...range), hit.match)
    }
  }
})
