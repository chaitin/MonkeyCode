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
