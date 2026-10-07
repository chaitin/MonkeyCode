import type { SessionUpdate, ToolKind } from '@agentclientprotocol/sdk'
import type { CompactionPart, ErrorPart } from '@monkeyai/protocol'
import { TOOL_OUTPUT_PREVIEW_CHARS } from '@monkeyai/protocol/sessions'
import { codePointLength, truncateCodePoints } from '@monkeyai/protocol/text'
import type { EngineEvent } from '../engines/types.ts'
import { toolTitle, toolKind, toolLocations } from '../engines/ohmyagent/tool-display.ts'
import { taskNotificationText } from '../engines/ohmyagent/task-notification.ts'
import { compactionPart } from '../engines/ohmyagent/compaction.ts'
import { errorPart } from '../engines/ohmyagent/errors.ts'
import { toolProgressSummary, toolUseSummary, type ToolProgressSummary, type ToolUseSummary } from '../engines/ohmyagent/tool-summary.ts'
import type { StoredToolCall } from '../store/sessions.ts'

// 引擎事件 → ACP 会话更新的翻译。只做映射，不碰存储与连接；调用方负责发送与落盘。

/** 会话更新通知 _meta 里的输出截断标记 */
export type ToolOutputMeta = { outputTruncated: true; outputLength: number }

/**
 * 发给客户端的工具调用只带输出头部；磁盘上的记录不截断，全文经 _monkeyai/session/tool_output 按需读取。
 */
export function previewToolCall(t: StoredToolCall): StoredToolCall {
  const meta = toolOutputMeta(t)
  return meta ? { ...t, output: truncateCodePoints(t.output!, TOOL_OUTPUT_PREVIEW_CHARS), ...meta } : t
}

/** 输出长度按码点计 */
export function toolOutputMeta(t: StoredToolCall): ToolOutputMeta | undefined {
  if (t.output === undefined || t.output.length <= TOOL_OUTPUT_PREVIEW_CHARS) return undefined
  const length = codePointLength(t.output)
  return length > TOOL_OUTPUT_PREVIEW_CHARS ? { outputTruncated: true, outputLength: length } : undefined
}

export interface EngineEventOutcome {
  updates: SessionUpdate[]
  /** 本条工具更新的输出被截断时，附在通知 _meta 里 */
  toolOutput?: ToolOutputMeta
  /** 需要写进会话元信息的错误 */
  lastError?: string
  /** 该错误已作为 ErrorPart 进入转录，界面不必再出横幅 */
  lastErrorInTranscript?: boolean
  /** 工具执行进度快照。瞬态，不进 ACP 更新流，由调用方单独发一条扩展通知 */
  progress?: ToolProgressSummary
  /** 工具批次小结。历史由投影写在工具记录上，这里只管实时补发 */
  toolSummary?: ToolUseSummary
  /** 无法识别的事件类型 */
  unhandled?: string
}

export interface EngineEventSession {
  id: string
  /** 本条助手消息已流式送出的正文，用于 model_done 对账 */
  streamed: string
  title?: string
  titleSource?: string
  updatedAt: string
}

export function toolCallUpdate(t: StoredToolCall, withOutput: boolean): SessionUpdate {
  const base = {
    toolCallId: t.id,
    title: t.title,
    name: t.name,
    kind: t.kind as ToolKind,
    status: t.status,
    rawInput: t.input,
    locations: toolLocations(t.name, t.input),
  }
  if (!withOutput) return { sessionUpdate: 'tool_call', ...base }
  const preview = previewToolCall(t)
  return {
    sessionUpdate: 'tool_call_update',
    ...base,
    content: preview.output ? [{ type: 'content', content: { type: 'text', text: preview.output } }] : [],
    rawOutput: preview.output,
  }
}

/** 压缩记录的 ACP 形式：规模放在更新自己的 _meta 里，实时与历史回放共用 */
export function compactionUpdate(part: CompactionPart, compactionId: string): SessionUpdate {
  const { type: _type, ...details } = part
  return { sessionUpdate: 'compaction_update', compactionId, status: 'completed', _meta: details }
}

/**
 * 错误记录的 ACP 形式。ACP 的 SessionUpdate 是封闭 union，没有 error 变体，自造会让客户端
 * zod 解析失败、整条通知被静默丢弃；所以借 agent_message_chunk 的壳，真正的载荷放在
 * 更新自己的 _meta 里（和 compaction 同一套路）。text 是给不认识 _meta 的老客户端看的降级文案。
 */
export function errorUpdate(part: ErrorPart): SessionUpdate {
  const { type: _type, ...details } = part
  return { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `\n\n⚠️ ${part.reason}` }, _meta: details }
}

/**
 * 翻译一条引擎事件。会更新 session.streamed（流式对账计数）。
 * pendingTool 用于把工具结果并回已记录的调用。
 */
export function translateEngineEvent(ev: EngineEvent, session: EngineEventSession, pendingTool: (toolCallId: string) => StoredToolCall | undefined): EngineEventOutcome {
  const data = (ev.data ?? {}) as Record<string, unknown>
  const text = (update: SessionUpdate): EngineEventOutcome => ({ updates: [update] })
  switch (ev.type) {
    case 'model_delta': {
      const chunk = String(data.text ?? '')
      if (!chunk) return { updates: [] }
      session.streamed += chunk
      return text({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: chunk } })
    }
    case 'thinking_delta': {
      const chunk = String(data.text ?? '')
      if (!chunk) return { updates: [] }
      return text({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: chunk } })
    }
    case 'model_done': {
      // 权威全文对账：流式片段可能在背压下丢失
      const full = String(data.text ?? '')
      if (!full) return { updates: [] }
      const streamedThisMessage = session.streamed
      const updates: SessionUpdate[] = []
      if (full.startsWith(streamedThisMessage) && full.length > streamedThisMessage.length) {
        updates.push({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: full.slice(streamedThisMessage.length) } })
      }
      // 一条 turn 里可能有多段 model_done（工具调用之间），累计流式计数从头开始
      session.streamed = ''
      return { updates }
    }
    case 'tool_call': {
      const id = String(data.id ?? ev.tool_call_id)
      const name = String(data.name ?? '')
      const input = data.input
      const t: StoredToolCall = { id, name, title: toolTitle(name, input), kind: toolKind(name), status: 'in_progress', input, startedAt: Date.now() }
      return text(toolCallUpdate(t, false))
    }
    case 'tool_result': {
      const id = ev.tool_call_id ?? ''
      const previous = pendingTool(id)
      const t: StoredToolCall = previous
        ? { ...previous }
        : { id, name: String(data.name ?? ''), title: String(data.name ?? id), kind: 'other', status: 'in_progress', startedAt: Date.now() }
      t.status = data.is_error ? 'failed' : 'completed'
      t.output = typeof data.content === 'string' ? data.content : JSON.stringify(data.content ?? '')
      t.isError = Boolean(data.is_error)
      t.endedAt = Date.now()
      return { updates: [toolCallUpdate(t, true)], toolOutput: toolOutputMeta(t) }
    }
    case 'agent_result': {
      const id = ev.tool_call_id ?? ''
      const previous = pendingTool(id)
      const t: StoredToolCall = previous
        ? { ...previous }
        : { id, name: String(data.name ?? ''), title: String(data.name ?? id), kind: 'other', status: 'in_progress', startedAt: Date.now() }
      t.output = String(data.content ?? '')
      t.status = data.status === 'error' ? 'failed' : 'completed'
      return { updates: [toolCallUpdate(t, true)], toolOutput: toolOutputMeta(t) }
    }
    case 'todo_update': {
      const todos = (data.todos as Record<string, unknown>[]) ?? []
      return text({
        sessionUpdate: 'plan',
        entries: todos.map((t) => ({
          content: String(t.subject ?? t.content ?? t.title ?? t.description ?? ''),
          status: t.status === 'completed' || t.status === 'done' ? 'completed' : t.status === 'in_progress' ? 'in_progress' : 'pending',
          priority: 'medium',
        })),
      })
    }
    case 'usage': {
      const used = Number(data.context_used ?? 0)
      const size = Number(data.context_window ?? 0)
      if (Number.isFinite(used) && used >= 0 && size > 0) return text({ sessionUpdate: 'usage_update', used, size })
      return { updates: [] }
    }
    case 'session_summary': {
      // 原始消息已先写入并投影；将最新自动标题同步给客户端。
      if (typeof data.summary !== 'string' || !data.summary.trim() || session.titleSource === 'user') return { updates: [] }
      return text({ sessionUpdate: 'session_info_update', title: session.title, updatedAt: session.updatedAt })
    }
    case 'send_user_message': {
      const message = String(data.message ?? '')
      if (!message) return { updates: [] }
      return text({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: message } })
    }
    case 'task_notification':
      return text({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: taskNotificationText(data) } })
    // 两种工具摘要都不是 ACP 更新：进度条瞬态可覆盖，批次小结要补挂到已发出的工具卡上。
    // 这里必须显式识别，否则会落到 default 一直刷 unhandled 日志——引擎在 stdio 模式下恒发它们。
    case 'tool_progress_summary': {
      const progress = toolProgressSummary(data)
      return progress ? { updates: [], progress } : { updates: [] }
    }
    case 'tool_use_summary': {
      const toolSummary = toolUseSummary(data)
      return toolSummary ? { updates: [], toolSummary } : { updates: [] }
    }
    case 'compaction': {
      // 记录压缩的时间位置与规模；跳过的手动压缩由请求结果告知客户端，微压缩不展示
      const part = compactionPart(data)
      return part ? text(compactionUpdate(part, String(ev.seq ?? Date.now()))) : { updates: [] }
    }
    case 'error': {
      if (data.kind === 'transient_retry') return text({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: `上游暂时出错，正在重试（第 ${data.attempt} 次）` } })
      const part = errorPart(data.error)
      if (!part) return { updates: [] }
      // 错误进转录，所以同一条不必再走会话元信息上的横幅
      return { updates: [errorUpdate(part)], lastError: part.reason, lastErrorInTranscript: true }
    }
    case 'user_message':
    case 'model_start':
    case 'turn_done':
    case 'report_findings':
      return { updates: [] }
    default:
      return { updates: [], unhandled: ev.type }
  }
}
