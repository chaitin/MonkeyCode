/**
 * [INPUT]: 视频文件的来源会话、精确设备引用、路径与面板激活状态。
 * [OUTPUT]: 共用懒加载、错误恢复、互斥播放与流式下载的视频预览。
 * [POS]: 文件查看区媒体入口；不读取二进制源码，不创建画布容器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { DeviceFileRef } from '@monkeyai/protocol'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import { WorkspaceVideoPlayer } from '@/shared/ui/WorkspaceVideoPlayer'

export function VideoFilePreview({ scope, path, fileRef, active }: { scope: WorkspaceScope; path: string; fileRef?: DeviceFileRef; active: boolean }) {
  return <WorkspaceVideoPlayer key={JSON.stringify([scope.accountId, scope.sessionId, scope.device, path, fileRef])} sessionId={scope.sessionId} path={path} fileRef={fileRef} active={active} lazy={false} />
}
