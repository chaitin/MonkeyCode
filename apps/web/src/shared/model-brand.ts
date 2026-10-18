/**
 * [INPUT]: 依赖生成的品牌图标和模型名称。
 * [OUTPUT]: 提供模型品牌匹配与隔离的图标 data URL。
 * [POS]: 模型展示的纯映射，图标资源由生成脚本维护。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { MODEL_BRAND_ICONS } from './model-brand-icons.ts'

// 模型的品牌图标。图标来自 @lobehub/icons-static-svg，由 scripts/model-brand-icons.mjs
// 抽成内联字符串（见该脚本开头对选型的说明）。这里只做「型号名 → 品牌」的匹配。

/** 型号名里的品牌线索。数组有序，先写更具体的规则。 */
const BRANDS: { pattern: RegExp; icon: string; name: string }[] = [
  { pattern: /deepseek/i, icon: 'deepseek', name: 'DeepSeek' },
  { pattern: /claude|anthropic/i, icon: 'claude', name: 'Claude' },
  { pattern: /gpt|openai|chatgpt|davinci|babbage|^o[1-9](?:[-.]|$)/i, icon: 'openai', name: 'OpenAI' },
  { pattern: /grok|\bxai\b/i, icon: 'grok', name: 'Grok' },
  { pattern: /kimi|moonshot/i, icon: 'kimi', name: 'Kimi' },
  { pattern: /qwen|qwq|tongyi/i, icon: 'qwen', name: 'Qwen' },
  { pattern: /minimax|\babab\b/i, icon: 'minimax', name: 'MiniMax' },
  { pattern: /glm|zhipu|chatglm/i, icon: 'zhipu', name: 'GLM' },
  { pattern: /hunyuan|^hy\d/i, icon: 'hunyuan', name: 'Hunyuan' },
  { pattern: /gemini|gemma|palm/i, icon: 'gemini', name: 'Gemini' },
  { pattern: /llama|meta-/i, icon: 'meta', name: 'Llama' },
  { pattern: /mistral|mixtral|codestral/i, icon: 'mistral', name: 'Mistral' },
  { pattern: /doubao|seed-/i, icon: 'doubao', name: 'Doubao' },
  { pattern: /ernie|wenxin/i, icon: 'wenxin', name: 'ERNIE' },
  { pattern: /baichuan/i, icon: 'baichuan', name: 'Baichuan' },
  { pattern: /spark|xinghuo/i, icon: 'spark', name: 'Spark' },
  { pattern: /\bstep-|stepfun/i, icon: 'stepfun', name: 'StepFun' },
  { pattern: /internlm|intern-/i, icon: 'internlm', name: 'InternLM' },
  { pattern: /command-[ar]|cohere/i, icon: 'cohere', name: 'Cohere' },
  { pattern: /(?:^|[^a-z])yi-/i, icon: 'yi', name: 'Yi' },
]

export interface ModelBrand {
  /** 可直接放进 img 的 src */
  icon: string
  name: string
}

const urls = new Map<string, string>()
/** SVG 走 data URL 而不是内联进页面：渐变用的 id 留在图片自己的文档里，不会互相覆盖 */
function iconUrl(key: string): string | null {
  const svg = MODEL_BRAND_ICONS[key]
  if (!svg) return null
  let url = urls.get(key)
  if (!url) {
    url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
    urls.set(key, url)
  }
  return url
}

/**
 * 按型号名猜品牌。传上游型号而不是显示名：显示名是用户自己起的。
 * 认不出返回 null，由调用方退回首字母。
 */
export function modelBrand(model: string): ModelBrand | null {
  if (!model) return null
  const match = BRANDS.find((brand) => brand.pattern.test(model))
  const icon = match && iconUrl(match.icon)
  return match && icon ? { icon, name: match.name } : null
}
