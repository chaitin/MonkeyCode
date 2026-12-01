/**
 * [INPUT]: 依赖技能目录、作者提交的名称、归属分类、默认启用状态和排序快照。
 * [OUTPUT]: 导出技能索引、检索、标签筛选与排序函数。
 * [POS]: 技能列表的纯查询层；筛选使用实时状态，排序可沿用本次进入分区时的默认值。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { resourceCategory } from '@monkeyai/protocol/resource-ownership'
import { resourceBaseName, resourceNameVariants, resourceSearchText } from './localized'
import type { ResourceCategory } from '@monkeyai/protocol'
import type { ConfigView, ServerSkill } from './store'

export const SKILL_BATCH_SIZE = 30
export const UNTAGGED = '__untagged__'
export interface SkillQuery { text: string; tags: string[]; source: ResourceCategory; defaultOnly: boolean }
export const emptySkillQuery = (source: ResourceCategory = 'team'): SkillQuery => ({ text: '', tags: [], source, defaultOnly: false })
const normalize = (text: string) => text.normalize('NFKC').trim().toLocaleLowerCase()
const collator = new Intl.Collator('zh-CN-u-co-pinyin', { numeric: true, sensitivity: 'base' })
export const compareSkillNames = (a: { name: string; id: string }, b: { name: string; id: string }) => collator.compare(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

export interface SkillEntry {
  id: string
  name: string
  description: string
  category: ResourceCategory
  tags: { id: string; name: string }[]
  server?: ServerSkill
  /** 命令名：服务端解析 SKILL.md 得到的原始 name，不翻译；列表显示成「显示名 /命令名」 */
  command: string
  /** name 是显示的名称，用于排序；names 是所有语言的名称（含命令名），用于匹配 */
  search: { name: string; names: string; tags: string; description: string }
}

export function indexSkills(config: Pick<ConfigView, 'server' | 'skills'>, userId?: string, authorItems?: ReadonlyMap<string, { name: string }>): SkillEntry[] {
  return [
    ...config.server.skills.map(skill => {
      const category = resourceCategory(skill, userId)
      // 服务端技能的名称、描述按所有语言检索，切换界面语言前后都能搜到
      return { id: skill.resourceId, name: skill.name, description: skill.description, category, tags: category === 'team' ? skill.tags : [], server: skill,
        command: resourceBaseName(skill),
        text: { name: [resourceNameVariants(skill), category === 'mine' && authorItems?.get(skill.id)?.name].filter(Boolean).join(' '), description: resourceSearchText(skill) } }
    }),
    ...config.skills.map(skill => ({ id: skill.id, name: skill.name, description: skill.description, category: 'mine' as const, tags: [], command: skill.name,
      text: { name: skill.name, description: skill.description } })),
  ].map(({ text, ...skill }) => ({ ...skill, search: { name: normalize(skill.name), names: normalize(text.name), tags: normalize(skill.tags.map(t => t.name).join(' ')), description: normalize(text.description) } })).sort(compareSkillNames)
}

export function querySkills(entries: SkillEntry[], query: SkillQuery, defaults: Record<string, boolean> = {}, defaultOrder?: ReadonlyMap<string, boolean>) {
  const needle = normalize(query.text), words = needle.split(/\s+/u).filter(Boolean)
  const selectedForOrder = (skill: SkillEntry) => defaultOrder?.get(skill.id) ?? defaults[skill.id] === true
  // 完全匹配、前缀匹配按显示的名称排；其他语言的名称命中排在其后
  const rank = (s: SkillEntry) => !needle || s.search.name === needle ? 0 : s.search.name.startsWith(needle) ? 1 : s.search.names.includes(needle) ? 2 : s.search.tags.includes(needle) ? 3 : 4
  const tagCounts = new Map<string, { id: string; name: string; count: number }>()
  let untagged = 0
  const filtered = entries.filter(skill => {
    if (skill.category !== query.source) return false
    if (query.defaultOnly && defaults[skill.id] !== true) return false
    if (!words.every(word => [skill.search.names, skill.search.tags, skill.search.description].some(value => value.includes(word)))) return false
    if (query.source !== 'team') return true
    if (!skill.tags.length) untagged++
    for (const tag of skill.tags) {
      const value = tagCounts.get(tag.id)
      if (value) value.count++
      else tagCounts.set(tag.id, { ...tag, count: 1 })
    }
    return !query.tags.length || skill.tags.some(tag => query.tags.includes(tag.id)) || !skill.tags.length && query.tags.includes(UNTAGGED)
  })
  // Keep selected tags reachable even when other filters have no matching skills.
  if (query.source === 'team') for (const skill of entries) if (skill.category === 'team') for (const tag of skill.tags) if (query.tags.includes(tag.id) && !tagCounts.has(tag.id)) tagCounts.set(tag.id, { ...tag, count: 0 })
  if (needle || filtered.some(selectedForOrder)) filtered.sort((a, b) =>
    rank(a) - rank(b) || Number(selectedForOrder(b)) - Number(selectedForOrder(a)) || compareSkillNames(a, b))
  return { entries: filtered, tags: [...tagCounts.values()].sort(compareSkillNames), untagged }
}
