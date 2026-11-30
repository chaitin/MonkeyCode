/**
 * [INPUT]: 读取脚本附件正文、画布图片路径和本次提交的生成模式与参考图。
 * [OUTPUT]: 提取执行提示词和时长，匹配参考图角色与顺序，返回原因码、脚本标题与素材路径供界面翻译。
 * [POS]: 视频生成输入框的脚本解析。识别现有脚本约定，普通文本附件直接参与提示词组合。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export interface ScriptTextMaterial { id: string; title: string; content: string }
export interface ScriptImageMaterial { id: string; title: string; sourcePath: string }
export type ScriptImageRole = 'reference_image' | 'first_frame' | 'last_frame'
export interface ScriptReferenceBinding { image: ScriptImageMaterial; role: ScriptImageRole }

type ReferenceProblem = 'pending' | 'numbering' | 'ambiguous' | 'missing' | 'noPaths' | 'unattached' | 'orderMismatch'
export interface ScriptReferenceIssue { key: ReferenceProblem; title?: string; path?: string }
type DurationProblem = 'multipleTasks' | 'multipleShots' | 'durationMissing'

/** 只提取明确的执行正文，普通文本附件仍逐字保留，不猜测或删改创作内容。 */
export function videoScriptPrompt(content: string): string {
  const lines = content.split(/\r?\n/)
  const starts = lines.flatMap((line, index) => /^###\s+可复制提示词\s*$/.test(line) ? [index] : [])
  if (starts.length !== 1) return content
  const start = starts[0]!
  const end = lines.findIndex((line, index) => index > start && /^#{1,3}\s/.test(line))
  const body = lines.slice(start + 1, end < 0 ? undefined : end).map(line => line.replace(/^> ?/, '')).join('\n').trim()
  return body || content
}

export function videoPromptWithTexts(prompt: string, texts: ScriptTextMaterial[]): string {
  return [prompt, ...texts.map(text => videoScriptPrompt(text.content))].map(content => content.trim()).filter(Boolean).join('\n\n')
}

export function scriptGenerationDuration(texts: ScriptTextMaterial[]): { duration?: number; error?: DurationProblem } {
  if (texts.some(text => [...text.content.matchAll(/^###\s+可复制提示词\s*$/gm)].length > 1)) return { error: 'multipleTasks' }
  const fields = texts.flatMap(text => text.content.split(/\r?\n/).flatMap(line => {
    const field = line.match(/^\s*-\s*(?:\*\*)?时长(?:\*\*)?[：:]\s*(.*)$/)
    return field ? [field[1]!] : []
  }))
  if (!fields.length) return {}
  if (fields.length !== 1) return { error: 'multipleShots' }
  const match = fields[0]!.match(/^(\d+(?:\.\d+)?)\s*(?:秒|s)\s*$/i)
  const duration = match ? Number(match[1]) : 0
  return duration > 0 ? { duration } : { error: 'durationMissing' }
}

export function scriptReferenceBindings(texts: ScriptTextMaterial[], images: ScriptImageMaterial[]): { bindings: ScriptReferenceBinding[]; errors: ScriptReferenceIssue[]; declared: boolean } {
  const bindings: ScriptReferenceBinding[] = []
  const errors: ScriptReferenceIssue[] = []
  function report(key: ReferenceProblem, title: string, path?: string) {
    if (!errors.some(issue => issue.key === key && issue.title === title && issue.path === path)) {
      errors.push({ key, title, ...(path ? { path } : {}) })
    }
  }
  let declared = false
  for (const text of texts) {
    const lines = text.content.split(/\r?\n/)
    const start = lines.findIndex(line => /^\s*-\s*(?:\*\*)?输入参考图(?:\*\*)?[：:]/.test(line))
    if (start < 0) continue
    let end = start + 1
    while (end < lines.length && !/^\s*(?:#{1,6}\s|-\s*(?:\*\*)?[^：:]+(?:\*\*)?[：:])/.test(lines[end]!)) end++
    const field = lines.slice(start, end).join('\n')
    if (/创作者已明确选择文生视频/.test(field)) continue
    declared = true
    if (/待补|PLAN-|待续接|不可提交/.test(field)) report('pending', text.title)
    const slots = field.split(/(?=REF-[\w/-]+)/).map((slot, index) => ({ slot, index, order: Number(slot.match(/^REF-[\w/-]+[（(]顺序[：:]\s*(\d+)[）)]/)?.[1] ?? 0) }))
    const ordered = slots.filter(slot => slot.order > 0).sort((a, b) => a.order - b.order)
    if (ordered.some((slot, index) => slot.order !== index + 1)) report('numbering', text.title)
    slots.sort((a, b) => (a.order || a.index + 1) - (b.order || b.index + 1))
    let found = false
    for (const { slot } of slots) {
      const paths = [...slot.matchAll(/(?:\.monkeyai\/design\/[^/\s《》（）()；;]+\/)?assets\/[^\s《》（）()；;<>"`]+?\.(?:png|jpe?g|webp|gif|svg)\b/gi)].map(match => match[0])
      for (const path of paths) {
        found = true
        const candidates = images.filter(image => image.sourcePath === path || path.startsWith('assets/') && image.sourcePath.endsWith(`/${path}`))
        if (candidates.length !== 1) {
          report(candidates.length ? 'ambiguous' : 'missing', text.title, path)
          continue
        }
        const role: ScriptImageRole = /用途[：:]\s*起始帧/.test(slot) ? 'first_frame' : /用途[：:]\s*结束帧/.test(slot) ? 'last_frame' : 'reference_image'
        const image = candidates[0]!
        if (!bindings.some(binding => binding.image.id === image.id && binding.role === role)) bindings.push({ image, role })
      }
    }
    if (!found && !/待补|PLAN-/.test(field)) report('noPaths', text.title)
  }
  return { bindings, errors, declared }
}

export function scriptReferenceErrors(plan: ReturnType<typeof scriptReferenceBindings>, mode: string, references: Array<{ role: string; sourcePath: string }>): ScriptReferenceIssue[] {
  const errors = [...plan.errors]
  for (const binding of plan.bindings) {
    // 多参考模式下首尾画面同样作为参考图传入，由执行正文声明各自职责。
    const role = mode === 'reference_image_to_video' ? 'reference_image' : binding.role
    if (!references.some(reference => reference.sourcePath === binding.image.sourcePath && reference.role === role)) errors.push({ key: 'unattached', title: binding.image.title })
  }
  if (plan.declared && !errors.length && mode === 'reference_image_to_video') {
    const expected = [...new Set(plan.bindings.map(binding => binding.image.sourcePath))]
    const images = references.filter(reference => reference.role === 'reference_image')
    if (images.length !== expected.length || images.some((reference, index) => reference.sourcePath !== expected[index])) errors.push({ key: 'orderMismatch' })
  }
  return errors
}
