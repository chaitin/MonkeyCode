/**
 * [INPUT]: 依赖协议的设计任务选择与状态类型。
 * [OUTPUT]: 提供 designFromPayload，将会话能力负载转换为设计状态。
 * [POS]: 会话摘要与画布状态之间的纯转换；不读取设计服务。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { DesignTaskSelection, DesignTaskState } from '@monkeyai/protocol'

/**
 * 会话负载（session/new 时点名给设计能力的选择，加上它补的画布身份）里能看出来的设计状态；
 * 之后的风格选择要向设计能力要 design_state。旧版本的会话把整份状态迁成了负载，原样可用
 */
export function designFromPayload(payload: Record<string, unknown> | undefined, sessionId: string): DesignTaskState | undefined {
  if (!payload || (typeof payload.localDesignPath !== 'string' && typeof payload.canvasId !== 'string')) return undefined
  const selection = payload as unknown as Partial<DesignTaskState> & DesignTaskSelection
  return {
    ...selection,
    ...(selection.designType ? { designTypeSource: 'user' as const } : {}),
    templateRef: selection.templateRef ?? null,
    designSystemRef: selection.designSystemRef ?? null,
    mediaModelId: selection.mediaModelId ?? null,
    phase: selection.phase ?? 'BRIEFING',
    designSessionId: sessionId,
    localDesignPath: selection.localDesignPath ?? '',
    snapshot: selection.snapshot ?? { localVersion: 0, remoteVersion: 0, status: 'local' },
    provider: selection.provider ?? { status: 'unavailable' },
  }
}
