/**
 * [INPUT]: 依赖协议技能命令、输入正文与选区位置。
 * [OUTPUT]: 提供 SlashQuery、压缩命令常量，以及命令解析、补全、内置命令识别与候选排序函数。
 * [POS]: 会话输入框的命令语法层；只计算文本和候选，技能启用与下载交给调用方。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { SkillCommand } from '@monkeyai/protocol'

export interface SlashQuery { start: number; end: number; query: string }
/** 客户端内置命令：输入框识别后本地执行，不发给引擎 */
export const COMPACT_COMMAND = 'compact'
export const validSkillCommand = (name: string) => Boolean(name) && !/[\s/\\]/u.test(name)

/** Only the leading command token is completed. Paths and text later in a message remain ordinary input. */
export function slashQuery(text: string, caret: number, selectionEnd = caret): SlashQuery | null {
  const match = /^(\s*)\/([^\s]*)/u.exec(text)
  if (!match || /[/\\]/u.test(match[2]) || caret !== selectionEnd || caret !== match[0].length) return null
  return { start: match[1].length, end: match[0].length, query: match[2] }
}

export function beginSkillCommand(text: string): { text: string; caret: number } {
  const token = /^(\s*)\/([^\s]*)/u.exec(text)
  if (token && !/[/\\]/u.test(token[2])) return { text, caret: token[0].length }
  return { text: text ? '/ ' + text : '/', caret: 1 }
}

/** 输入开头的命令 token，不看光标位置：下载完技能再补全时，光标可能已经离开 */
export function leadingSkillQuery(text: string): SlashQuery | null {
  const match = /^(\s*)\/([^\s]*)/u.exec(text)
  if (!match || /[/\\]/u.test(match[2])) return null
  return { start: match[1].length, end: match[0].length, query: match[2] }
}

export function completeSkillCommand(text: string, query: SlashQuery, name: string): { text: string; caret: number } {
  if (!validSkillCommand(name)) throw new Error('Invalid skill command')
  const head = text.slice(0, query.start) + '/' + name
  const tail = text.slice(query.end) || ' '
  return { text: head + tail, caret: head.length + 1 }
}

/** 内置命令排在技能前面；同名技能让位，避免 /compact 被技能包顶掉 */
export function withBuiltinCommands(commands: SkillCommand[], builtins: Pick<SkillCommand, 'name' | 'description'>[]): SkillCommand[] {
  const names = new Set(builtins.map(c => c.name.toLocaleLowerCase()))
  return [...builtins.map(c => ({ ...c, builtin: true as const })), ...commands.filter(c => !names.has(c.name.toLocaleLowerCase()))]
}

/** 整条输入恰好是一个内置命令时返回它的名字；带参数的输入照常发送 */
export function builtinCommand(text: string, commands: SkillCommand[]): string | null {
  const match = /^\s*\/(\S+)\s*$/u.exec(text)
  if (!match) return null
  const name = match[1].toLocaleLowerCase()
  return commands.find(c => c.builtin && c.name.toLocaleLowerCase() === name)?.name ?? null
}

export function matchSkillCommands(commands: SkillCommand[], query: string): SkillCommand[] {
  const needle = query.toLocaleLowerCase()
  const rank = (s: SkillCommand) => s.name.toLocaleLowerCase() === needle ? 0 : s.name.toLocaleLowerCase().startsWith(needle) ? 1 : 2
  // 启用、下载都在选中后完成，不影响排序；未下载的 name 是目录显示名，可能带空格，不按命令名校验
  return commands.filter(s => (s.resolveId || validSkillCommand(s.name)) && [s.name, s.title, s.description].filter(Boolean).join(' ').toLocaleLowerCase().includes(needle))
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
}
