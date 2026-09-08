/** Runtime HTTP 元数据；不包含请求头、查询参数值、请求或响应正文。 */
export interface HttpRequestTrace {
  id: number
  at: string
  method: string
  url: string
  status: number | null
  durationMs: number
  error?: string
}
