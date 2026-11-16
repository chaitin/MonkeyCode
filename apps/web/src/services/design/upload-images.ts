/**
 * [INPUT]: 依赖既有上传槽位、图片 data URL 与持久命令回调。
 * [OUTPUT]: 将图片正文转为分块上传凭证，批量参数递归保留结构。
 * [POS]: 设计请求正文缩减边界；文件字节不进入待确认命令或 MCP JSON。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
type Upload = (blob: Blob, format: string) => Promise<string>
const formats: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg' }
export async function uploadDesignImages(input: Record<string, unknown>, upload: Upload): Promise<Record<string, unknown>> {
  const walk = async (value: unknown): Promise<unknown> => {
    if (Array.isArray(value)) { const result: unknown[] = []; for (const item of value) result.push(await walk(item)); return result }
    if (!value || typeof value !== 'object') return value
    const record = value as Record<string, unknown>, out: Record<string, unknown> = {}
    for (const [key, child] of Object.entries(record)) out[key] = await walk(child)
    if (typeof out.dataUrl !== 'string') return out
    const match = /^data:(image\/[a-z+]+);base64,([\s\S]+)$/.exec(out.dataUrl)
    if (!match || !formats[match[1]!]) return out
    const raw = atob(match[2]!), bytes = Uint8Array.from(raw, char => char.charCodeAt(0))
    const blob = new Blob([bytes], { type: match[1] })
    const uploadId = await upload(blob, formats[match[1]!]!)
    delete out.dataUrl
    return { ...out, imageUploadId: uploadId }
  }
  return await walk(input) as Record<string, unknown>
}
