/**
 * [INPUT]: 任务指令及其聊天来源标记。
 * [OUTPUT]: 识别明确分隔的步骤，保留引号内的正文。
 * [POS]: 供计划详情排版，原指令仍由计划库保存。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// 只为详情页排版；不把从旧正文识别出的步骤写回任务。
export function instructionSteps(prompt: string, fromChat: boolean): { lead?: string; items: string[] } | null {
  const lines = prompt.trim().split(/\r?\n/)
  if (lines.length > 1) {
    if (!lines.every((line, i) => line.startsWith((i + 1) + '. '))) return null
    return { items: lines.map((line, i) => line.slice(String(i + 1).length + 2)) }
  }
  if (!fromChat || /[\x60\r\n]/.test(prompt)) return null

  // 旧聊天任务可能带有一句总述，再以“先…；再…。发送后…”串起步骤。
  const start = /^(?:([^：:“”「」『』"。；]*[：:])\s*)?先/.exec(prompt)
  if (!start || /(?:原文|内容|正文|以下文字)[为是：:]?$/.test(start[1] ?? '')) return null
  const body = prompt.slice(start[0].length - 1)
  const pairs: Record<string, string> = { '“': '”', '‘': '’', '「': '」', '『': '』', '"': '"', '（': '）', '(': ')' }
  const closers: string[] = []
  const items: string[] = []
  let offset = 0
  for (const token of body.matchAll(/[“”‘’「」『』"()（）]|[；;。，,]\s*(?=再|然后|随后|最后|接着|发送后|完成后)/g)) {
    const ch = token[0]
    if (closers.length && ch === closers.at(-1)) closers.pop()
    else if (pairs[ch]) closers.push(pairs[ch])
    else if (/[”’」』）)]/.test(ch)) return null
    else if (!closers.length) {
      const end = token.index + ch.length
      items.push(body.slice(offset, end).trimEnd())
      offset = end
    }
  }
  if (closers.length || !items.length) return null
  items.push(body.slice(offset))
  return { lead: start[1], items }
}
