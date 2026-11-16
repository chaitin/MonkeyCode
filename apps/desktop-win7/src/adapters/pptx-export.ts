/**
 * [INPUT]: 仅依赖共享 PPTX 导出的类型契约和协议错误码。
 * [OUTPUT]: 提供同签名的保存与工作区 PPTX 导出入口，拒绝兼容宿主上的可编辑 PPTX 导出。
 * [POS]: 构建时替换共享导出模块；Win7 不包含设计技能与 sharp，不加载导出实现。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { ErrorCode } from '@monkeyai/protocol'

export const exportSlideDeck: typeof import('../../../desktop/src/main/pptx-export').exportSlideDeck = async () => {
  throw new Error(ErrorCode.editableExportEngineUnavailable)
}

export const exportSlideDeckToWorkspace: typeof import('../../../desktop/src/main/pptx-export').exportSlideDeckToWorkspace = async () => {
  throw new Error(ErrorCode.editableExportEngineUnavailable)
}
