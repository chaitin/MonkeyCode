/**
 * [INPUT]: 依赖画布存储、会话、节点活动和上传凭证；服务类型仅作类型引用。
 * [OUTPUT]: 定义素材与预览协作者需要的存储和授权操作。
 * [POS]: 组合根注入的画布上下文；协作者不反向构造服务或持有另一套状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { DesignSessions } from '../sessions.ts'
import type { CanvasStore } from './store.ts'
import type { CanvasActivity } from './activity.ts'
import type { CanvasExportUploads } from './export-uploads.ts'
import type { DesignCanvasService } from './service.ts'
export interface CanvasServiceContext {
  sessions: DesignSessions
  canvases: CanvasStore
  activity: CanvasActivity
  exportUploads: CanvasExportUploads
  trustedPreview(url: string): Promise<boolean>
  fetch: typeof globalThis.fetch
  location(sessionId: string): Promise<{ workspace: string; canvasId: string; designType?: string }>
  wrap<T>(run: () => T): T
  imageTarget: DesignCanvasService['imageTarget']
  createVideo: DesignCanvasService['createVideo']
}
