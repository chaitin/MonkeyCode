import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ConversationRule } from '@monkeyai/protocol'
import { resourceRoot } from './resource-paths.ts'
import { readJson, writeJson } from './files.ts'

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const managedPath = /^(?:(?:team|user)\/(?:[a-f0-9]{64}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\.md|user\/local\/my-rules\.md)$/

export const ruleFilesDir = (profileDir: string) => join(resourceRoot(profileDir), 'rules')

function relativeRulePath(rule: ConversationRule): string {
  if (rule.origin === 'local' && rule.referenceId === 'local/my-rules') return 'user/local/my-rules.md'
  const id = uuid.test(rule.referenceId) ? rule.referenceId.toLowerCase() : createHash('sha256').update(rule.id).digest('hex')
  return (rule.source === 'team' ? 'team/' : 'user/') + id + '.md'
}

export const ruleFilePath = (profileDir: string, rule: ConversationRule) => join(ruleFilesDir(profileDir), relativeRulePath(rule))

/** Materialize the catalog, independently of any conversation's enabled choices. */
export function syncRuleFiles(profileDir: string, rules: ConversationRule[], prune: boolean): void {
  const directory = ruleFilesDir(profileDir)
  const indexPath = join(directory, '.monkeyai-managed.json')
  const index = readJson<unknown>(indexPath) ?? []
  if (!Array.isArray(index) || index.some(value => typeof value !== 'string')) throw new Error('Invalid managed rule index')
  const previous = index.filter(path => managedPath.test(path)) as string[]
  const next = new Map<string, string>()
  for (const rule of rules) {
    const path = relativeRulePath(rule)
    if (next.has(path)) throw new Error('Duplicate rule file: ' + rule.id)
    next.set(path, rule.content)
  }
  for (const [relativePath, content] of next) {
    const path = join(directory, relativePath)
    try { if (readFileSync(path, 'utf8') === content) continue }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    const temporary = path + '.' + randomUUID() + '.tmp'
    try {
      writeFileSync(temporary, content, { mode: 0o600 })
      renameSync(temporary, path)
    } finally { rmSync(temporary, { force: true }) }
  }
  if (prune) for (const path of previous) if (!next.has(path)) rmSync(join(directory, path), { force: true })
  const paths = [...new Set([...(prune ? [] : previous), ...next.keys()])].sort()
  if (JSON.stringify(paths) !== JSON.stringify(index)) writeJson(indexPath, paths)
}
