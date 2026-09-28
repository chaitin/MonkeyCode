import catalog from './engine-models.json' with { type: 'json' }
import type { ThinkingEffort } from './models'

// 内置引擎 internal/provider/models.json 的桌面副本，由 scripts/engine-models.mjs 随引擎一起同步。
// 键是型号、`model:` 通配规则或 `host:` 接口主机名；思考字段供思考菜单，容量与图片输入供新增模型时预填。

export interface EngineModelEntry {
  context_window?: number
  max_output?: number
  supports_images?: boolean
  thinking_control?: string
  thinking_efforts?: ThinkingEffort[]
  protocols?: Record<string, Pick<EngineModelEntry, 'thinking_control' | 'thinking_efforts'>>
}

const models = catalog.models as Record<string, EngineModelEntry>

/** 生成这份能力表的引擎源码版本 */
export const ENGINE_MODELS_REVISION: string = catalog.revision

/** 与引擎的 catalogLookup 一致：先精确匹配型号，再按最长的 `model:` 通配规则，最后按接口主机名；都没有返回空记录 */
export function engineModelEntry(model: string, baseUrl?: string): EngineModelEntry {
  if (Object.hasOwn(models, model)) return models[model]
  const matches = Object.keys(models).filter(key => key.startsWith('model:')).sort((a, b) => b.length - a.length)
  for (const key of matches) {
    const pattern = key.slice(6).replace(/[.+^${}()|\[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
    if (new RegExp('^' + pattern + '$', 'i').test(model)) return models[key]
  }
  try { return models['host:' + new URL(baseUrl!).hostname.toLowerCase()] ?? {} } catch { return {} }
}
