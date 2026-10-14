/**
 * [INPUT]: 依赖服务端下发的语言标签 → 文本映射与界面当前语言。
 * [OUTPUT]: 导出 pickLocalized、localizedVariants，按界面语言挑选服务端文本。
 * [POS]: 服务端资源多语言的挑选规则；只读，不改动原始映射。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

const base = (tag: string) => tag.toLowerCase().split('-')[0]

/**
 * 按界面语言从服务端多语言映射里挑文本：先找完全相同的语言标签（不分大小写），再找同语种
 * （界面 zh-CN 时 zh、zh-TW 也算，en-US 时 en、en-GB 也算），都没有就用基础文本。
 * 映射里不保证每种语言都有，不能跨语种回退到别的翻译，宁可用基础文本。
 */
export function pickLocalized(values: Record<string, string> | undefined, language: string, fallback: string): string {
  if (!values) return fallback
  const entries = Object.entries(values).filter(([, text]) => typeof text === 'string' && text.trim())
  if (!entries.length) return fallback
  const wanted = language.toLowerCase()
  const exact = entries.find(([tag]) => tag.toLowerCase() === wanted)
  if (exact) return exact[1]
  const family = base(language)
  const plain = entries.find(([tag]) => tag.toLowerCase() === family)
  if (plain) return plain[1]
  return entries.find(([tag]) => base(tag) === family)?.[1] ?? fallback
}

/** 基础文本加所有翻译，搜索时用：切换语言前后都能按任一语言的名字搜到 */
export function localizedVariants(values: Record<string, string> | undefined, fallback: string): string {
  return [fallback, ...Object.values(values ?? {}).filter(text => typeof text === 'string')].join(' ')
}
