import { CLIENT_THEME_SCHEMA, type ClientTheme } from '../../../../packages/protocol/src/client-theme.ts'

const { properties, definitions } = CLIENT_THEME_SCHEMA
export const roles = definitions.palette.properties
export type Role = keyof typeof roles
export const keys = Object.keys(roles) as Role[]
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const exact = (v: Record<string, unknown>, names: readonly string[]) => Object.keys(v).length === names.length && names.every(k => Object.hasOwn(v, k))

// 只处理 v1 封闭对象；字段白名单、正则和范围取自协议，不接受任意样式文本。
export function themeError(value: unknown): string | null {
  if (!isRecord(value) || !exact(value, CLIENT_THEME_SCHEMA.required)) return '请输入完整的主题对象，不要粘贴整个品牌响应。'
  if (value.schema_version !== properties.schema_version.const) return '仅支持版本 1。'
  const id = value.id
  if (typeof id !== 'string' || id.length > properties.id.maxLength || !new RegExp(properties.id.pattern).test(id)) return '主题标识需要 1–64 位小写字母、数字、下划线或连字符，以字母或数字开头。'
  const r = value.revision
  if (typeof r !== 'number' || !Number.isInteger(r) || r < properties.revision.minimum || r > properties.revision.maximum) return '修订号必须是 1 至 2147483647 的整数。'
  for (const mode of ['light', 'dark'] as const) {
    const p = value[mode], name = mode === 'light' ? '浅色' : '深色'
    if (!isRecord(p) || !exact(p, keys)) return name + '色板有遗漏或未定义的角色。'
    for (const k of keys) {
      const v = p[k]
      if (typeof v !== 'string' || !new RegExp(roles[k].pattern).test(v)) return name + ' · ' + roles[k].description + '（' + k + '）的色号格式不正确。'
    }
  }
  return null
}
export type Snapshot = { serial: number; theme: ClientTheme | null }
