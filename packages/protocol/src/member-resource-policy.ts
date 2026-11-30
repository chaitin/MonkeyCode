/**
 * [INPUT]: 依赖账号设置接口的 value 信封和六类可共享资源。
 * [OUTPUT]: 校验每类资源的写入与共享策略，拒绝缺项和未知枚举。
 * [POS]: Web 和移动端共用的成员资源策略读边界。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ShareableResourceType } from './resources'

export type MemberResourceMode = 'allow' | 'approval' | 'deny'
export type MemberResourceRule = { write: MemberResourceMode; share: MemberResourceMode }
export type MemberResourcePolicy = Record<ShareableResourceType, MemberResourceRule>

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined
}

function mode(value: unknown): MemberResourceMode {
  if (value === 'allow' || value === 'approval' || value === 'deny') return value
  throw new Error('invalid_member_resource_policy')
}

export function parseMemberResourcePolicy(response: unknown): MemberResourcePolicy {
  const value = field(response, 'value')
  function rule(kind: ShareableResourceType): MemberResourceRule {
    const entry = field(value, kind)
    return { write: mode(field(entry, 'write')), share: mode(field(entry, 'share')) }
  }
  return { model: rule('model'), kb: rule('kb'), skill: rule('skill'), expert: rule('expert'), connector: rule('connector'), rule: rule('rule') }
}
