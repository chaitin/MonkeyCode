import type { UserSummary } from '@monkeyai/protocol'

export { resourceCategory, groupResources, RESOURCE_CATEGORIES } from '@monkeyai/protocol/resource-ownership'
export type { ResourceCategory } from '@monkeyai/protocol'

const resourceNames = new Intl.Collator('zh-CN-u-co-pinyin', { numeric: true, sensitivity: 'base' })
export const compareResourceNames = (a: { id: string; name: string }, b: { id: string; name: string }) => resourceNames.compare(a.name, b.name) || a.id.localeCompare(b.id)

export function resourceOwnerSummary(user?: UserSummary | null): string {
  return [...new Set([user?.name?.trim(), user?.email?.trim()].filter(Boolean))].join(' · ')
}
