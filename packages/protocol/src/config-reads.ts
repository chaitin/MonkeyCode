/**
 * [INPUT]: 依赖共享错误码与配置视图的修订语义。
 * [OUTPUT]: 定义配置回执、资源查询白名单与读取协商，校验最低视图修订。
 * [POS]: 远程配置的传输契约；变更结果与完整显示视图分开返回。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { ErrorCode } from './errors.ts'

export interface ConfigReadSupport { version: 1; maxBytes: number; resources?: 1 }
export const CONFIG_RESOURCE_READ_METHODS = [
  '_monkeyai/config/models/get',
  '_monkeyai/resources/get',
  '_monkeyai/resources/experts/details',
  '_monkeyai/resources/skills/content',
  '_monkeyai/resources/skills/tags',
  '_monkeyai/resources/experts/tags',
  '_monkeyai/resources/connectors/tags',
  '_monkeyai/resources/image',
  '_monkeyai/resources/skills/packages',
  '_monkeyai/resources/skills/manifest',
] as const
export function isConfigResourceRead(method: string): boolean { return (CONFIG_RESOURCE_READ_METHODS as readonly string[]).includes(method) }
export interface ConfigReadReference { _meta: { configRead: { version: 1; viewRevision: number } } }
const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))

export function configReadRevision(value: unknown): number | undefined {
  if (!object(value) || !object(value._meta) || !Object.hasOwn(value._meta, 'configRead')) return undefined
  const ref = value._meta.configRead
  if (!object(ref) || ref.version !== 1 || !Number.isSafeInteger(ref.viewRevision) || Number(ref.viewRevision) < 0) throw new Error(ErrorCode.configReadFailed)
  return Number(ref.viewRevision)
}
