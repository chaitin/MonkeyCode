import type { ToolKind } from '@agentclientprotocol/sdk'
import { codePointLength, truncateCodePoints } from '@monkeyai/protocol/text'

// ---------- 工具展示 ----------

function pick(input: unknown, keys: string[]): string | undefined {
  if (!input || typeof input !== 'object') return undefined
  const o = input as Record<string, unknown>
  for (const k of keys) if (typeof o[k] === 'string' && o[k]) return o[k] as string
  return undefined
}

export function toolTitle(name: string, input: unknown): string {
  const ids = name === 'ToolLoad' && input && typeof input === 'object' && 'ids' in input && Array.isArray(input.ids) ? input.ids.filter(id => typeof id === 'string').join(', ') : undefined
  const target = ids || pick(input, ['command', 'file_path', 'path', 'pattern', 'query', 'url', 'description', 'prompt', 'name', 'skill', 'id'])
  return target ? `${name} ${codePointLength(target) > 120 ? truncateCodePoints(target, 120) + '…' : target}` : name
}

export function toolKind(name: string): ToolKind {
  switch (name) {
    case 'Read':
    case 'Glob':
    case 'Grep':
    case 'McpListResources':
    case 'McpReadResource':
    case 'LSP':
    case 'ToolSearch':
    case 'SkillSearch':
    case 'CapabilitySearch':
      return name === 'Read' ? 'read' : 'search'
    case 'ToolLoad':
    case 'SkillLoad':
    case 'Skill':
      return 'read'
    case 'Write':
    case 'Edit':
    case 'NotebookEdit':
      return 'edit'
    case 'Bash':
    case 'PowerShell':
    case 'TaskStop':
      return 'execute'
    case 'WebFetch':
    case 'WebSearch':
    case 'browser_research':
    case 'mcp__monkeyai_browser__browser_research':
      return 'fetch'
    case 'Agent':
      return 'think'
    case 'EnterPlanMode':
    case 'ExitPlanMode':
      return 'switch_mode'
    default:
      return 'other'
  }
}

export function toolLocations(name: string, input: unknown): { path: string }[] {
  const p = pick(input, ['file_path', 'path', 'notebook_path'])
  return p && ['Read', 'Write', 'Edit', 'NotebookEdit'].includes(name) ? [{ path: p }] : []
}
