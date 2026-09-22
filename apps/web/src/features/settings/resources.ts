import type { UserSummary } from '@monkeyai/protocol'

export { resourceCategory, groupResources, RESOURCE_CATEGORIES } from '@monkeyai/protocol/resource-ownership'
export type { ResourceCategory } from '@monkeyai/protocol'

export function resourceOwnerSummary(user?: UserSummary | null): string {
  return [...new Set([user?.name?.trim(), user?.email?.trim()].filter(Boolean))].join(' · ')
}
