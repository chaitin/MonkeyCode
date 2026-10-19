export interface ScriptTextMaterial { id: string; title: string; content: string }
export interface ScriptImageMaterial { id: string; title: string; sourcePath: string }
export type ScriptImageRole = 'reference_image' | 'first_frame' | 'last_frame'
export interface ScriptReferenceBinding { image: ScriptImageMaterial; role: ScriptImageRole }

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

export function scriptGenerationDuration(texts: ScriptTextMaterial[]): { duration?: number; error?: string } {
  if (texts.some(text => [...text.content.matchAll(/^###\s+可复制提示词\s*$/gm)].length > 1)) return { error: '附件包含多个执行任务，请选择单个正式任务，不能只发送第一段或直接拼接提交。' }
  const fields = texts.flatMap(text => text.content.split(/\r?\n/).flatMap(line => {
    const field = line.match(/^\s*-\s*(?:\*\*)?时长(?:\*\*)?[：:]\s*(.*)$/)
    return field ? [field[1]!] : []
  }))
  if (!fields.length) return {}
  if (fields.length !== 1) return { error: '多个镜头不能直接相加提交，请先规划正式多镜任务及其执行正文。' }
  const match = fields[0]!.match(/^(\d+(?:\.\d+)?)\s*(?:秒|s)\s*$/i)
  const duration = match ? Number(match[1]) : 0
  return duration > 0 ? { duration } : { error: '脚本时长尚未明确，请先确认生成任务时长。' }
}

export function scriptReferenceBindings(texts: ScriptTextMaterial[], images: ScriptImageMaterial[]): { bindings: ScriptReferenceBinding[]; errors: string[]; declared: boolean } {
  const bindings: ScriptReferenceBinding[] = []
  const errors: string[] = []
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
    if (/待补|PLAN-|待续接|不可提交/.test(field)) errors.push(`${text.title}：参考素材尚未准备好，请先补齐真实图片。`)
    const slots = field.split(/(?=REF-[\w/-]+)/).map((slot, index) => ({ slot, index, order: Number(slot.match(/^REF-[\w/-]+[（(]顺序[：:]\s*(\d+)[）)]/)?.[1] ?? 0) }))
    const ordered = slots.filter(slot => slot.order > 0).sort((a, b) => a.order - b.order)
    if (ordered.some((slot, index) => slot.order !== index + 1)) errors.push(`${text.title}：参考图顺序必须从 1 连续编号且不能重复。`)
    slots.sort((a, b) => (a.order || a.index + 1) - (b.order || b.index + 1))
    let found = false
    for (const { slot } of slots) {
      const paths = [...slot.matchAll(/(?:\.monkeyai\/design\/[^/\s《》（）()；;]+\/)?assets\/[^\s《》（）()；;<>"`]+?\.(?:png|jpe?g|webp|gif|svg)\b/gi)].map(match => match[0])
      for (const path of paths) {
        found = true
        const candidates = images.filter(image => image.sourcePath === path || path.startsWith('assets/') && image.sourcePath.endsWith(`/${path}`))
        if (candidates.length !== 1) {
          errors.push(`${text.title}：${candidates.length ? '图片路径不唯一' : '画布中缺少参考图'} ${path}`)
          continue
        }
        const role: ScriptImageRole = /用途[：:]\s*起始帧/.test(slot) ? 'first_frame' : /用途[：:]\s*结束帧/.test(slot) ? 'last_frame' : 'reference_image'
        const image = candidates[0]!
        if (!bindings.some(binding => binding.image.id === image.id && binding.role === role)) bindings.push({ image, role })
      }
    }
    if (!found && !/待补|PLAN-/.test(field)) errors.push(`${text.title}：输入参考图没有可匹配的画布图片路径，请更新脚本绑定。`)
  }
  return { bindings, errors: [...new Set(errors)], declared }
}

export function scriptReferenceErrors(plan: ReturnType<typeof scriptReferenceBindings>, mode: string, references: Array<{ role: string; sourcePath: string }>): string[] {
  const errors = [...plan.errors]
  for (const binding of plan.bindings) {
    // 多参考模式下首尾画面同样作为参考图传入，由执行正文声明各自职责。
    const role = mode === 'reference_image_to_video' ? 'reference_image' : binding.role
    if (!references.some(reference => reference.sourcePath === binding.image.sourcePath && reference.role === role)) errors.push(`脚本参考未挂载：${binding.image.title}`)
  }
  if (plan.declared && !errors.length && mode === 'reference_image_to_video') {
    const expected = [...new Set(plan.bindings.map(binding => binding.image.sourcePath))]
    const images = references.filter(reference => reference.role === 'reference_image')
    if (images.length !== expected.length || images.some((reference, index) => reference.sourcePath !== expected[index])) errors.push('脚本参考顺序或数量与实际挂载不一致，请按脚本匹配参考图。')
  }
  return errors
}
