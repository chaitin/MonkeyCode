/**
 * [INPUT]: 依赖真实工具输入、已有 Edit 转换及工作区路径规则。
 * [OUTPUT]: 提取当前文件的写入文本、修改片段或补丁；没有基线时不合成完整差异。
 * [POS]: FileChanges 的纯数据适配层；执行结果和技术日志不进入文件正文。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ToolCallView } from '@/entities/tool-call/types'
import { editReplacements, inputRecord } from '@/entities/tool-call/presentation'
import { fileTreePath } from './file-tree'

export type FileChange = { kind: 'write' | 'notebook'; content: string } | { kind: 'edit'; edits: { before: string; after: string; all: boolean }[] } | { kind: 'patch'; content: string; added: boolean } | { kind: 'deleted' } | { kind: 'unavailable' }

export function sessionFileChange(call: ToolCallView | undefined, path: string, cwd: string): FileChange {
  if (!call || call.status !== 'completed') return { kind: 'unavailable' }
  const input = inputRecord(call.input)
  if (call.name === 'Write' && typeof input.content === 'string') return { kind: 'write', content: input.content }
  const edits = call.name === 'Edit' ? editReplacements(input) : []
  if (edits.length) return { kind: 'edit', edits }
  if (call.name === 'NotebookEdit' && typeof input.new_source === 'string') return { kind: 'notebook', content: input.new_source }
  if (call.name !== 'apply_patch') return { kind: 'unavailable' }
  const patch = typeof call.input === 'string' ? call.input : typeof input.patch === 'string' ? input.patch : typeof input.input === 'string' ? input.input : ''
  const sections = patch.split(/(?=^\*\*\* (?:Add|Update|Delete) File: )/m)
  for (const section of sections) {
    const header = /^\*\*\* (Add|Update|Delete) File: (.+)\r?$/m.exec(section)
    if (!header) continue
    const move = /^\*\*\* Move to: (.+)\r?$/m.exec(section)
    if (![header[2].trim(), ...(move ? [move[1].trim()] : [])].some(candidate => fileTreePath(candidate, cwd) === fileTreePath(path, cwd))) continue
    if (header[1] === 'Delete') return { kind: 'deleted' }
    return { kind: 'patch', added: header[1] === 'Add', content: section.slice(section.indexOf('\n') + 1).split('\n').filter(line => !line.startsWith('*** ')).join('\n') }
  }
  return { kind: 'unavailable' }
}

export interface FileDiffLine { text: string; kind: 'add' | 'remove' | 'context' | 'hunk'; before?: number; after?: number }
export function diffLines(content: string, gitHeaders = true): FileDiffLine[] {
  let before: number | undefined, after: number | undefined, inHunk = false
  const lines = content.replace(/\n$/, '').split('\n')
  return lines.flatMap((line): FileDiffLine[] => {
    if (line.startsWith('@@')) {
      const range = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
      before = range ? Number(range[1]) : undefined
      after = range ? Number(range[2]) : undefined
      inHunk = true
      return [{ text: line, kind: 'hunk' }]
    }
    if (gitHeaders && line.startsWith('diff --git ')) { inHunk = false; return [] }
    if (gitHeaders && !inHunk && /^(?:diff |index |--- |\+\+\+ |[a-z])/.test(line)) return []
    if (line.startsWith('+')) return [{ text: line.slice(1), kind: 'add', after: after === undefined ? undefined : after++ }]
    if (line.startsWith('-')) return [{ text: line.slice(1), kind: 'remove', before: before === undefined ? undefined : before++ }]
    if (line.startsWith(' ')) return [{ text: line.slice(1), kind: 'context', before: before === undefined ? undefined : before++, after: after === undefined ? undefined : after++ }]
    return []
  })
}
