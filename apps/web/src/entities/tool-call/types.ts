/**
 * [INPUT]: 消费会话流中的工具调用投影。
 * [OUTPUT]: 提供 ToolCallView，区分输出预览与全文长度。
 * [POS]: 会话、审批和工作区共用的工具展示契约，不依赖 store。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { StoredToolCall } from '@monkeyai/protocol'

export interface ToolCallView {
  searchSources?: StoredToolCall['searchSources']
  scheduleList?: StoredToolCall['scheduleList']
  schedulePreview?: string
  scheduleEmpty?: boolean
  deferredDetail?: boolean
  id: string
  title: string
  name?: string
  /** 代码模式里发起这次内层调用的 ExecuteCode；普通工具调用为空 */
  parentToolCallId?: string
  kind?: string
  status: 'pending' | 'in_progress' | 'completed' | 'failed'
  input?: unknown
  /** 可能只是前若干字符；完整长度见 outputLength，全文按需经运行时读取 */
  output?: string
  outputTruncated?: boolean
  outputLength?: number
  /** 引擎给这一批工具的展示小结；执行过程的标题取段内最新的那句 */
  summary?: string
}
