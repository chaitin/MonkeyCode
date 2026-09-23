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
