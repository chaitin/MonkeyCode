/**
 * [INPUT]: 依赖协议往来、临时路径与动态标识的归一规则。
 * [OUTPUT]: 提供 Normalizer；运行实例与会话交付凭据分别编号，保持身份的稳定对照。
 * [POS]: 金样记录的环境隔离层，不丢弃业务字段或终端能力。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// 把一次运行里会变的值换成占位符，剩下的才拿去和金样比：
//   字面量（临时目录、端口、token、版本号）按调用方给的对照表换；
//   UUID 按首次出现的顺序编号成 <id:N>，同一个值在整份金样里编号相同；
//   严格的 ISO 时间（毫秒、Z 结尾，即 Date#toISOString 的形状）换成 <time>，别的写法原样保留，金样对不上就说明时间格式变了；
//   落在 2001–2286 年之间的毫秒时间戳整数换成 <ms>；
//   不透明的游标（键名在 OPAQUE_KEYS 里）换成 <cursor>：格式由实现决定，契约只要求原样传回能用。

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g
const ISO_TIME = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\b/g
const EPOCH_MS_MIN = 1e12
const EPOCH_MS_MAX = 1e13
const OPAQUE_KEYS = new Set(['cursor', 'olderCursor', 'newerCursor', 'nextCursor'])

export interface VolatilePattern {
  /** 带 g 标志；第一个捕获组是占位符的前缀 */
  pattern: RegExp
  label?: string
}

export class Normalizer {
  private readonly literals: [string, string][] = []
  private readonly ids = new Map<string, string>()
  private readonly patterns: VolatilePattern[]

  constructor(patterns: VolatilePattern[] = []) {
    this.patterns = patterns
  }

  /** 把一个字面量换成占位符；长的先换，免得短的把长的劈开 */
  literal(value: string, placeholder: string): this {
    if (!value) return this
    this.literals.push([value, placeholder])
    this.literals.sort((a, b) => b[0].length - a[0].length)
    return this
  }

  private id(prefix: string, value: string): string {
    const key = prefix + '\0' + value
    let label = this.ids.get(key)
    if (!label) {
      const count = [...this.ids.keys()].filter((existing) => existing.startsWith(prefix + '\0')).length + 1
      label = `<${prefix}:${count}>`
      this.ids.set(key, label)
    }
    return label
  }

  text(value: string): string {
    let out = value
    for (const [literal, placeholder] of this.literals) out = out.split(literal).join(placeholder)
    out = out.replace(UUID, (match) => this.id('id', match))
    for (const { pattern, label } of this.patterns) out = out.replace(pattern, (match, prefix: string) => this.id(label ?? prefix, match))
    return out.replace(ISO_TIME, '<time>')
  }

  value(value: unknown): unknown {
    if (typeof value === 'string') return this.text(value)
    if (typeof value === 'number') return Number.isInteger(value) && value >= EPOCH_MS_MIN && value < EPOCH_MS_MAX ? '<ms>' : value
    if (Array.isArray(value)) return value.map((item) => this.value(item))
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {}
      for (const [key, item] of Object.entries(value)) {
        if (key === 'runtimeInstanceId' && typeof item === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(item)) out[key] = this.id('runtime', item)
        else out[this.text(key)] = OPAQUE_KEYS.has(key) && typeof item === 'string' ? '<cursor>' : this.value(item)
      }
      // 交付凭据按会话随机生成；保留复用与隔离关系，不改写其他服务的认证头。
      if (out.name === 'monkey_deliverables' && out.headers && typeof out.headers === 'object') {
        const headers = out.headers as Record<string, unknown>
        if (typeof headers.Authorization === 'string' && /^Bearer \S+$/.test(headers.Authorization)) {
          headers.Authorization = `Bearer ${this.id('delivery-token', headers.Authorization)}`
        }
      }
      return out
    }
    return value
  }
}
