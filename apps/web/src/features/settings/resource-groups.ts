/**
 * [INPUT]: 依赖账号分组的 ID、名称、父节点及根分组常量。
 * [OUTPUT]: 提供共享分组列表上限、旧服务端能力判断与保留孤立节点的分组树。
 * [POS]: 通用资源共享和知识库授权共用的数据投影；不读取账号或写入授权。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { ROOT_GROUP_ID, type GroupSummary } from '@monkeyai/protocol'

/** 服务端分组查询允许的最大 limit。 */
export const GROUP_LIST_LIMIT = 100
export type GroupNode<T extends GroupSummary = GroupSummary> = { group: T; children: GroupNode<T>[] }
export const groupListUnsupported = (error: unknown) => (error as { data?: { reason?: unknown } } | null)?.data?.reason === 'group_list_unsupported'

export function groupTree<T extends GroupSummary>(groups: T[]): GroupNode<T>[] {
  const nodes = new Map(groups.map(group => [group.id, { group, children: [] as GroupNode<T>[] }]))
  const roots: GroupNode<T>[] = []
  for (const node of nodes.values()) {
    const parent = nodes.get(node.group.parent_id ?? '')
    const seen = new Set([node.group.id])
    let ancestor = parent
    while (ancestor && !seen.has(ancestor.group.id)) {
      seen.add(ancestor.group.id)
      ancestor = nodes.get(ancestor.group.parent_id ?? '')
    }
    // 父节点缺失或形成环时保留为顶层，不能让已有授权从界面消失。
    if (!parent || ancestor) roots.push(node)
    else parent.children.push(node)
  }
  const sort = (items: GroupNode<T>[]) => {
    items.sort((a, b) => Number(b.group.id === ROOT_GROUP_ID) - Number(a.group.id === ROOT_GROUP_ID) || a.group.name.localeCompare(b.group.name))
    items.forEach(node => sort(node.children))
  }
  sort(roots)
  return roots
}
