import { resolve } from 'node:path'
import type { SessionFileChange, StoredToolCall } from '@monkeyai/protocol'

export function successfulFileChanges(tool: StoredToolCall, cwd: string, messageId: string): SessionFileChange[] {
  if (tool.status !== 'completed' || tool.isError || /^Error(?:\b|:)/.test(tool.output ?? '')) return []
  const input = tool.input as Record<string, unknown> | null
  if (!input || typeof input !== 'object') return []
  const changes: { path: string; operation: SessionFileChange['operation'] }[] = []
  if (['Write', 'Edit', 'NotebookEdit'].includes(tool.name)) {
    const path = [input.file_path, input.path, input.notebook_path].find((value) => typeof value === 'string' && value)
    if (typeof path === 'string') changes.push({ path, operation: tool.name === 'Write' && tool.output?.startsWith('Created ') ? 'created' : 'updated' })
  } else if (tool.name === 'apply_patch' && typeof input.patch === 'string') {
    let previous: { path: string; operation: SessionFileChange['operation'] } | undefined
    for (const line of input.patch.split('\n')) {
      const match = /^\*\*\* (Add File|Update File|Delete File|Move to): (.+)$/.exec(line.replace(/\r$/, ''))
      if (!match) continue
      if (match[1] === 'Move to') {
        if (previous?.operation !== 'updated') continue
        previous.operation = 'deleted'
        changes.push({ path: match[2], operation: 'created' })
      } else {
        previous = { path: match[2], operation: match[1] === 'Add File' ? 'created' : match[1] === 'Delete File' ? 'deleted' : 'updated' }
        changes.push(previous)
      }
    }
  }
  return changes.filter((change) => !change.path.includes('\0')).map((change) => ({ ...change, path: resolve(cwd, change.path), toolCallId: tool.id, messageId }))
}

export function mergeFileChanges(previous: SessionFileChange[], next: SessionFileChange[]): SessionFileChange[] {
  const key = (path: string) => (process.platform === 'win32' ? path.toLowerCase() : path)
  const files = new Map(previous.map((file) => [key(file.path), file]))
  for (const file of next) files.set(key(file.path), file)
  return [...files.values()]
}
