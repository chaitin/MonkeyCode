/**
 * [INPUT]: 依赖工作区图片路径与拖动数据字符串。
 * [OUTPUT]: 提供图片拖动类型、序列化和参数校验。
 * [POS]: 工作区文件树到消息输入区的拖动元数据约定，不传输图片字节。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export const WORKSPACE_IMAGE_DRAG_TYPE = 'application/x-monkeyai-workspace-image'

export interface WorkspaceImageDragData {
  sessionId: string
  path: string
  name: string
}

export function isWorkspaceImagePath(path: string): boolean {
  return /\.(png|jpe?g|webp)$/i.test(path)
}

export function serializeWorkspaceImageDrag(data: WorkspaceImageDragData): string {
  return JSON.stringify(data)
}

export function parseWorkspaceImageDrag(value: string): WorkspaceImageDragData | null {
  try {
    const data = JSON.parse(value) as Partial<WorkspaceImageDragData>
    if (typeof data.sessionId !== 'string' || !data.sessionId || typeof data.path !== 'string' || !data.path || typeof data.name !== 'string' || !data.name) return null
    if (!isWorkspaceImagePath(data.path)) return null
    return { sessionId: data.sessionId, path: data.path, name: data.name }
  } catch {
    return null
  }
}
