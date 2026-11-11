/**
 * [INPUT]: 真实工具展示转换与中英文工具文案。
 * [OUTPUT]: 验证批次对象分组、重复路径、补丁和笔记本文件名、安全路径及命令说明。
 * [POS]: 批次标题回归，不执行工具或连接运行时。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { describeTool, describeToolBatch } from '../src/entities/tool-call/presentation.ts'
import type { ToolCallView } from '../src/entities/tool-call/types.ts'
import zhCN from '../src/shared/i18n/locales/zh-CN.ts'
import enUS from '../src/shared/i18n/locales/en-US.ts'

const call = (name: string, input: unknown): ToolCallView => ({ id: name, name, title: name, input, status: 'completed' })

test('文件批次按动作保留对象，重复读取去重且不同目录的同名文件不合并', () => {
  const calls = [
    call('Read', { file_path: '/repo/src/a.ts' }),
    call('Read', { file_path: '/repo/src/a.ts', offset: 10 }),
    call('Edit', { file_path: '/repo/src/c.ts', description: '不能用说明替代文件名' }),
    call('Read', { file_path: '/repo/test/a.ts' }),
    call('Write', { file_path: '/repo/out/b.ts' }),
  ]
  const before = structuredClone(calls)
  assert.deepEqual(describeToolBatch(calls, '/repo', undefined, '，'), [
    { action: 'read', summary: 'a.ts，a.ts', fullSummary: 'src/a.ts，test/a.ts' },
    { action: 'edit', summary: 'c.ts', fullSummary: 'src/c.ts' },
    { action: 'write', summary: 'b.ts', fullSummary: 'out/b.ts' },
  ])
  assert.deepEqual(calls, before)
})

test('笔记本与多文件补丁展示文件名，不把修改正文当成文件', () => {
  const notebook = describeTool(call('NotebookEdit', { notebook_path: '/repo/notebooks/analysis.ipynb' }), '/repo')
  assert.equal(notebook.summary, 'analysis.ipynb')
  assert.equal(notebook.fullSummary, 'notebooks/analysis.ipynb')
  assert.deepEqual(notebook.target, { kind: 'file', path: 'notebooks/analysis.ipynb', directory: false })
  const patch = call('apply_patch', { patch: [
    '*** Begin Patch',
    '*** Update File: src/a.ts',
    '*** Move to: src/new-a.ts',
    '@@',
    '+*** Add File: not-a-file.ts',
    '*** Add File: src/b.ts',
    '+hello',
    '*** Delete File: /private/secret/old.ts',
    '*** End Patch',
  ].join('\n') })
  const described = describeTool(patch, '/repo')
  assert.equal(described.summary, 'a.ts, new-a.ts, b.ts, old.ts')
  assert.equal(described.fullSummary, 'src/a.ts, src/new-a.ts, src/b.ts, old.ts')
  assert.equal(described.target, undefined, '多个文件不能错误导航到其中一个')
  assert.doesNotMatch(JSON.stringify(describeToolBatch([patch], '/repo')), /private|secret|not-a-file/)
})

test('搜索和命令批次保留真实对象，未知工具不回显任意参数', () => {
  assert.deepEqual(describeToolBatch([
    call('Grep', { pattern: 'useState' }),
    call('Grep', { pattern: 'useEffect' }),
    call('Glob', { pattern: '**/*.tsx' }),
    call('Bash', { command: 'pnpm test', description: '运行前端测试' }),
    call('Bash', { command: 'pnpm build', description: '构建前端' }),
    call('mcp__server__custom_tool', { description: '不要显示', password: 'secret' }),
  ], '/repo', undefined, '，'), [
    { action: 'grep', summary: 'useState，useEffect', fullSummary: 'useState，useEffect' },
    { action: 'glob', summary: '**/*.tsx', fullSummary: '**/*.tsx' },
    { action: 'command', summary: '运行前端测试，构建前端', fullSummary: '运行前端测试，构建前端' },
    { action: 'other', summary: 'custom_tool', fullSummary: 'custom_tool' },
  ])
})

test('缺少对象时保留动作，批次对象分隔符适配界面语言', () => {
  assert.deepEqual(describeToolBatch([], '/repo'), [])
  assert.deepEqual(describeToolBatch([call('Read', {})], '/repo'), [{ action: 'read', summary: '', fullSummary: '' }])
  assert.equal(zhCN.tools.targetSeparator, '，')
  assert.equal(enUS.tools.targetSeparator, ', ')
})
