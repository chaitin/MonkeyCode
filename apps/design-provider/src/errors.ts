/** 只提取错误文案与原因链，不序列化堆栈或请求对象。 */
export function errorDetail(error: unknown): string {
  const messages: string[] = []
  const seen = new Set<unknown>()
  for (let current = error; current != null && !seen.has(current) && seen.size < 6;) {
    seen.add(current)
    const value = typeof current === 'object' ? current as { message?: unknown; data?: { reason?: unknown }; cause?: unknown } : undefined
    const message = typeof value?.data?.reason === 'string' ? value.data.reason
      : typeof value?.message === 'string' ? value.message : String(current)
    if (message && !messages.includes(message)) messages.push(message)
    current = value?.cause
  }
  return messages.join('\n原因：') || 'Unknown error'
}
