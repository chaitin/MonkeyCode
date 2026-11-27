/**
 * [INPUT]: 依赖 src/types 的 ChatMessage / MessagePart / ToolCallDetail / SessionSummary 契约与 messageTime。
 * [OUTPUT]: 把 read/session 与 session/list 的原始响应归一成界面直接可用的领域对象；轮次结束后补发的消息用时按 id 合并。
 * [POS]: 协议形状到领域模型的唯一转换点；界面与 store 不直接读原始字段。
 * [PROTOCOL]: 时间字段是毫秒数字；未知 part 类型丢弃；见 IMPLEMENTATION-NOTES 4.4 / 4.5。
 */

import { messageTime } from '../lib/contract';
import type { SessionTask } from '@monkeyai/protocol';
import type { SessionDeliverable, SessionDelivery } from '@monkeyai/protocol';
import { t } from '../i18n';
import type {
  ChatMessage,
  DeviceFileRef,
  MessagePart,
  MessageRole,
  SessionMode,
  SessionModes,
  SessionStatus,
  SessionSummary,
  ToolCallDetail,
  TurnUsage,
  PlanEntry,
} from '../types';

/** 归一后的历史页。olderCursor 为 null 表示已到最早，newerCursor 为 null 表示已到最新。 */
export interface HistoryPage {
  messages: ChatMessage[];
  toolCalls: Record<string, ToolCallDetail>;
  deliveries?: SessionDelivery[];
  olderCursor: string | null;
  newerCursor: string | null;
  eventSeq: number;
  details?: SessionDetails;
}

/** Optional fields preserve incremental-notification semantics: absent never means empty. */
export interface SessionDetails {
  usage?: TurnUsage;
  plan?: PlanEntry[];
  tasks?: SessionTask[];
  executionId?: string | null;
  projectId?: string | null;
  projectName?: string | null;
  isDefaultWorkspace?: boolean;
}

function nonNegativeNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

/** ACP usage uses used/size; older clients and engine snapshots use named context fields. */
export function normalizeUsage(raw: unknown): TurnUsage {
  const row = asRecord(raw) ?? {};
  const context = asRecord(row.context);
  const usage: TurnUsage = {};
  for (const key of ['inputTokens', 'outputTokens', 'totalTokens'] as const) {
    const value = nonNegativeNumber(row[key]);
    if (value !== undefined) usage[key] = value;
  }
  const used = nonNegativeNumber(
    context?.used ?? row.contextUsed ?? row.context_used ?? row.used,
  );
  const window = nonNegativeNumber(
    context?.window ?? row.contextWindow ?? row.context_window ?? row.size,
  );
  if (used !== undefined) usage.contextUsed = used;
  if (window !== undefined && window > 0) usage.contextWindow = window;
  return usage;
}

export function normalizePlan(raw: unknown): PlanEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap(item => {
    const row = asRecord(item);
    if (typeof row?.content !== 'string' || !row.content.trim()) return [];
    return [
      {
        content: row.content,
        status: typeof row.status === 'string' ? row.status : 'pending',
        ...(typeof row.priority === 'string' ? { priority: row.priority } : {}),
      },
    ];
  });
}

export function normalizeSessionTasks(raw: unknown): SessionTask[] {
  if (!Array.isArray(raw)) return [];
  const result: SessionTask[] = [];
  for (const value of raw) {
    const row = asRecord(value);
    if (
      !row ||
      typeof row.id !== 'string' ||
      !row.id ||
      (row.type !== 'agent' && row.type !== 'process') ||
      (row.status !== 'running' &&
        row.status !== 'completed' &&
        row.status !== 'error' &&
        row.status !== 'stopped') ||
      typeof row.subject !== 'string' ||
      typeof row.background !== 'boolean' ||
      typeof row.toolCallId !== 'string' ||
      nonNegativeNumber(row.startedAt) === undefined
    )
      continue;
    const task: SessionTask = {
      id: row.id,
      type: row.type,
      status: row.status,
      subject: row.subject,
      background: row.background,
      toolCallId: row.toolCallId,
      startedAt: nonNegativeNumber(row.startedAt) ?? 0,
    };
    for (const key of [
      'command',
      'agentId',
      'agentType',
      'sessionId',
    ] as const) {
      if (typeof row[key] === 'string') task[key] = row[key];
    }
    const finishedAt = nonNegativeNumber(row.finishedAt);
    if (finishedAt !== undefined) task.finishedAt = finishedAt;
    if (typeof row.ready === 'boolean') task.ready = row.ready;
    if (typeof row.exitCode === 'number' && Number.isInteger(row.exitCode))
      task.exitCode = row.exitCode;
    result.push(task);
  }
  return result;
}

export function normalizeSessionDetails(raw: unknown): SessionDetails {
  const envelope = asRecord(raw) ?? {};
  const row =
    asRecord(envelope.state) ?? asRecord(envelope.session) ?? envelope;
  const details: SessionDetails = {};
  if (typeof row.projectId === 'string' || row.projectId === null)
    details.projectId = row.projectId || null;
  if (typeof row.projectName === 'string' || row.projectName === null)
    details.projectName = row.projectName || null;
  if (typeof row.isDefaultWorkspace === 'boolean')
    details.isDefaultWorkspace = row.isDefaultWorkspace;
  const usage = normalizeUsage(row);
  if (Object.keys(usage).length) details.usage = usage;
  if (Array.isArray(row.plan)) details.plan = normalizePlan(row.plan);
  if (Array.isArray(row.tasks))
    details.tasks = normalizeSessionTasks(row.tasks);
  if (row.executionId === null || typeof row.executionId === 'string')
    details.executionId = row.executionId;
  return details;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** 可选毫秒时间：拿不到就不设字段，避免出现 0 这种假时间。 */
function optionalTime(value: unknown): number | undefined {
  const parsed = messageTime(value);
  return parsed > 0 ? parsed : undefined;
}

/* ---------------- 角色与状态 ---------------- */

function normalizeRole(value: unknown): MessageRole {
  // 服务端只下发 user / assistant；其余归到 assistant，宁可显示也不丢整条
  return value === 'user' ? 'user' : 'assistant';
}

const SESSION_STATUSES: readonly SessionStatus[] = [
  'created',
  'running',
  'idle',
  'interrupted',
  'error',
];

/**
 * 会话状态归一。
 *
 * 未知值回落 `created` 而不是 `idle`：`idle` 在界面上的文案是「已完成」，
 * 把「服务端给了个不认识的状态」说成「已完成」是在撒谎——用户会以为任务结束
 * 了，其实可能还在跑。`created` 的文案是「空闲」，至少不下结论。
 */
function normalizeStatus(value: unknown): SessionStatus {
  return SESSION_STATUSES.includes(value as SessionStatus)
    ? (value as SessionStatus)
    : 'created';
}

const TOOL_STATUSES: readonly ToolCallDetail['status'][] = [
  'pending',
  'in_progress',
  'completed',
  'failed',
];

/**
 * 工具状态归一。
 * 服务端除了四种标准状态外还会出现 cancelled / error，统一并到 failed，
 * 避免界面出现未知状态导致样式缺失。
 */
function normalizeToolStatus(value: unknown): ToolCallDetail['status'] {
  if (TOOL_STATUSES.includes(value as ToolCallDetail['status'])) {
    return value as ToolCallDetail['status'];
  }
  if (value === 'cancelled' || value === 'canceled' || value === 'error') {
    return 'failed';
  }
  return 'completed';
}

/* ---------------- parts ---------------- */

/** 把 content 块里的文字拼起来；兼容 string 与 { type:'text', text } 两种。 */
function contentText(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (const item of value) {
      const text = contentText(item);
      if (text) parts.push(text);
    }
    return parts.length > 0 ? parts.join('\n') : undefined;
  }
  const record = asRecord(value);
  if (record) {
    return asString(record.text) ?? asString(record.content);
  }
  return undefined;
}

/**
 * 单个 part 归一。
 * 未知 type 返回 null（丢弃），包括 canvas_node —— types.ts 的联合类型里没有它，
 * 本阶段按文件占位降级，不新增类型。
 */
export function normalizePart(raw: unknown): MessagePart | null {
  const record = asRecord(raw);
  if (!record) return null;
  const type = asString(record.type);

  switch (type) {
    case 'text': {
      const text = asString(record.text) ?? '';
      return text ? { type: 'text', text } : null;
    }
    case 'thought': {
      const text = asString(record.text) ?? '';
      return text ? { type: 'thought', text } : null;
    }
    case 'tool_call': {
      const toolCallId =
        asString(record.toolCallId) ?? asString(record.toolCallID);
      return toolCallId ? { type: 'tool_call', toolCallId } : null;
    }
    case 'file': {
      const uri = asString(record.uri) ?? '';
      const name = asString(record.name) ?? (uri || t('c7.file'));
      /*
        远端消息的附件没有本地 uri，带的是 fileRef（设备上的路径引用）。
        只读 uri 的话这部分会得到空串，界面就「附件发出来了但看不到」——
        T17 的根因。fileRef 要留着，上层拿它去换下载链接。
      */
      const fileRef = normalizeFileRef(record.fileRef);
      return fileRef
        ? { type: 'file', name, uri, fileRef }
        : { type: 'file', name, uri };
    }
    case 'compaction': {
      const kind = asString(record.kind) ?? 'compaction';
      const tokensSaved =
        typeof record.tokensSaved === 'number' &&
        Number.isFinite(record.tokensSaved)
          ? record.tokensSaved
          : undefined;
      return tokensSaved === undefined
        ? { type: 'compaction', kind }
        : { type: 'compaction', kind, tokensSaved };
    }
    case 'error': {
      const reason =
        asString(record.reason) ?? asString(record.message) ?? 'unknown_error';
      // 原文留着：界面在「详情」里给，报障时可以直接复制
      const rawError = asString(record.rawError);
      return rawError
        ? { type: 'error', reason, rawError }
        : { type: 'error', reason };
    }
    case 'canvas_node': {
      // 没有专用类型：降级成一行文件占位，M6 再设计画布卡片
      const name = asString(record.title) ?? t('c7.canvasContent');
      const uri = asString(record.canvasNodeId) ?? '';
      return { type: 'file', name, uri };
    }
    /*
      历史兼容提示由 runtime 生成，桌面端只存档不渲染。移动端同样忽略：
      它不是助手正文，也不需要用户操作；重进会话时本来就应消失。
    */
    case 'history_notice':
      return null;
    default:
      return null;
  }
}

/**
 * 归一一个设备文件引用。
 *
 * 五个字段缺一不可——少任何一个都换不到下载链接，不如当作没有，
 * 让界面退回「文件 · 名字」的占位而不是弹一个必然失败的请求。
 */
export function normalizeFileRef(raw: unknown): DeviceFileRef | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  const serverId = asString(record.serverId);
  const userId = asString(record.userId);
  const machineId = asString(record.machineId);
  const sessionId = asString(record.sessionId);
  const path = asString(record.path);
  if (!serverId || !userId || !machineId || !sessionId || !path)
    return undefined;
  return { serverId, userId, machineId, sessionId, path };
}

function normalizeParts(raw: unknown): MessagePart[] {
  if (!Array.isArray(raw)) return [];
  const parts: MessagePart[] = [];
  for (const item of raw) {
    const part = normalizePart(item);
    if (part) parts.push(part);
  }
  return parts;
}

/* ---------------- 工具调用 ---------------- */

/**
 * 工具详情归一。
 * 服务端字段名有 ACP 原样透传的（rawInput / rawOutput）与精简过的（input / output），
 * 两种都认；title 与 name 缺一个就用另一个补，界面总得显示一个标题。
 */
export function normalizeToolCall(id: string, raw: unknown): ToolCallDetail {
  const record = asRecord(raw) ?? {};
  const kind = asString(record.kind) ?? 'other';
  const name =
    asString(record.name) ??
    asString(record.title) ??
    asString(record.kind) ??
    id;
  const title = asString(record.title) ?? name;
  const output =
    typeof record.output === 'string'
      ? record.output
      : typeof record.rawOutput === 'string'
      ? record.rawOutput
      : contentText(record.content);

  const status = normalizeToolStatus(record.status);
  const detail: ToolCallDetail = {
    ...(record.deferredDetail === true ? { deferredDetail: true } : {}),
    id,
    name,
    title,
    kind,
    status,
  };
  if (record.input !== undefined) detail.input = record.input;
  else if (record.rawInput !== undefined) detail.input = record.rawInput;
  const input = asRecord(detail.input);
  const description =
    asString(record.description) ?? asString(input?.description);
  const summary =
    asString(asRecord(record._meta)?.summary) ?? asString(record.summary);
  if (description?.trim()) detail.description = description.trim();
  if (summary?.trim()) detail.summary = summary.trim();
  const startedAt = optionalTime(record.startedAt);
  const endedAt = optionalTime(record.endedAt);
  if (startedAt !== undefined) detail.startedAt = startedAt;
  if (endedAt !== undefined) detail.endedAt = endedAt;
  // 代码模式的内层调用带父调用 id；没有就不设字段，界面据此判断是否缩进
  const parentToolCallId = asString(record.parentToolCallId);
  if (parentToolCallId) detail.parentToolCallId = parentToolCallId;
  if (output !== undefined) detail.output = output;
  // 失败与取消都标 isError，界面统一按红色状态处理
  if (record.isError === true || status === 'failed') detail.isError = true;
  return detail;
}

/** toolCalls 实测是对象；兼容数组形态（元素自带 id）。 */
export function normalizeToolCalls(
  raw: unknown,
): Record<string, ToolCallDetail> {
  const result: Record<string, ToolCallDetail> = {};
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const record = asRecord(item);
      if (!record) continue;
      const id = asString(record.id) ?? asString(record.toolCallId);
      if (id) result[id] = normalizeToolCall(id, record);
    }
    return result;
  }
  const record = asRecord(raw);
  if (!record) return result;
  for (const [id, item] of Object.entries(record)) {
    result[id] = normalizeToolCall(id, item);
  }
  return result;
}

/* ---------------- 消息 ---------------- */

/**
 * 内容指纹：给没有 id 的消息造一个稳定标识。
 *
 * 为什么不能用序号或页码：历史是分页拉的，同一页可能被重读（增量到最新时
 * 会重读起点的几条），上翻时也与首页重叠。序号一错位，同一条消息就拿到两个
 * id，合并后两行都留着——这就是「消息重复显示」。
 *
 * 指纹只取「身份」字段：角色 + 时间 + 各段文字与工具 id。
 * 流式追加中的同一段文字会变，但那种消息本来就带 id（服务端生成的），
 * 走不到这里。
 */
function contentFingerprint(
  role: string,
  at: number,
  parts: MessagePart[],
  toolCalls?: unknown,
): string {
  const body = parts
    .map(part => {
      switch (part.type) {
        case 'text':
          return `t:${part.text}`;
        case 'thought':
          return `h:${part.text}`;
        case 'tool_call':
          return `c:${part.toolCallId}`;
        case 'file':
          return `f:${part.name}:${part.uri}`;
        case 'compaction':
          return `p:${part.kind}:${part.tokensSaved ?? ''}`;
        case 'error':
          return `e:${part.reason}`;
        default:
          return '';
      }
    })
    .join('\u0001');
  const raw = `${role}\u0000${at}\u0000${body}\u0000${toolCalls ? 'x' : ''}`;
  /*
    djb2 的乘法版本。
    不用位移是为了过 eslint 的 no-bitwise；Math.imul 保持 32 位溢出语义，
    结果与经典写法一致。碰撞概率对「同一条消息被判成同一条」这个用途足够。
  */
  let hash = 5381;
  for (let index = 0; index < raw.length; index += 1) {
    hash = Math.imul(hash, 33) + raw.charCodeAt(index);
  }
  return (hash % 0x100000000).toString(36);
}

/**
 * 单条消息归一。
 *
 * `id` 缺失时按内容指纹造 id（见 contentFingerprint）：同一页被重读、
 * 相邻两页重叠、缓存与网络结果合并，同一条消息都会得到同一个 id，
 * 于是 mergeMessages 能把它去重成一条。
 */
export function normalizeMessage(
  raw: unknown,
  fallbackKey = 'message',
): ChatMessage | null {
  const record = asRecord(raw);
  if (!record) return null;

  const role = normalizeRole(record.role);
  const at = messageTime(record.at) || messageTime(record.startedAt);
  const parts = normalizeParts(record.parts);
  const id =
    asString(record.id) ??
    `${fallbackKey}:${contentFingerprint(role, at, parts)}`;
  const message: ChatMessage = {
    id,
    role,
    at,
    parts,
  };
  const startedAt = optionalTime(record.startedAt);
  const endedAt = optionalTime(record.endedAt);
  if (startedAt !== undefined) message.startedAt = startedAt;
  if (endedAt !== undefined) message.endedAt = endedAt;
  if (record.streaming === true) message.streaming = true;
  const turnId = asString(record.turnId);
  if (turnId) message.turnId = turnId;
  // 队列项 id：本地占位靠它被服务端回显认领，避免同一条消息出现两遍
  const queueMessageId = asString(record.queueMessageId);
  if (queueMessageId) message.queueMessageId = queueMessageId;
  return message;
}

/** 交付记录：只保留界面用得到的字段，坏条目整条丢弃。 */
export function normalizeDeliveries(raw: unknown): SessionDelivery[] {
  if (!Array.isArray(raw)) return [];
  const out: SessionDelivery[] = [];
  for (const value of raw) {
    const row = asRecord(value);
    if (!row) continue;
    const id = asString(row.id);
    const turnId = asString(row.turnId);
    const toolCallId = asString(row.toolCallId);
    if (!id || !turnId || !toolCallId) continue;
    const rawItems = Array.isArray(row.items) ? row.items : [];
    const items: SessionDeliverable[] = [];
    for (const entry of rawItems) {
      const item = asRecord(entry);
      if (!item) continue;
      const target = asString(item.target);
      const title = asString(item.title) ?? target;
      const kind = item.kind === 'url' ? 'url' : 'file';
      if (!target) continue;
      const deliverable: SessionDeliverable = {
        id: asString(item.id) ?? `${id}:${items.length}`,
        target,
        title: title || target,
        kind,
        index: typeof item.index === 'number' ? item.index : items.length,
        verifiedAt: typeof item.verifiedAt === 'number' ? item.verifiedAt : 0,
      };
      const preview = asString(item.preview);
      if (
        preview === 'html' ||
        preview === 'web' ||
        preview === 'ppt' ||
        preview === 'pdf' ||
        preview === 'word' ||
        preview === 'excel'
      )
        deliverable.preview = preview;
      if (item.loopback === true) deliverable.loopback = true;
      const fileRef = normalizeFileRef(item.fileRef);
      if (fileRef) deliverable.fileRef = fileRef;
      items.push(deliverable);
    }
    if (!items.length) continue;
    const presentation = asRecord(row.presentation);
    out.push({
      id,
      turnId,
      messageId: asString(row.messageId) ?? '',
      toolCallId,
      at: typeof row.at === 'number' ? row.at : 0,
      items,
      failed: Array.isArray(row.failed) ? (row.failed as SessionDelivery['failed']) : [],
      first: row.first === true,
      presentation: {
        status:
          presentation?.status === 'pending' ||
          presentation?.status === 'dispatched' ||
          presentation?.status === 'failed' ||
          presentation?.status === 'skipped'
            ? presentation.status
            : 'not_requested',
        ...(typeof presentation?.reason === 'string'
          ? { reason: presentation.reason }
          : {}),
      },
      revision: typeof row.revision === 'number' ? row.revision : 0,
      ...(asString(row.inputId) ? { inputId: asString(row.inputId) } : {}),
      ...(asString(row.explanation)
        ? { explanation: asString(row.explanation) }
        : {}),
    });
  }
  return out;
}

/**
 * 一页消息。
 *
 * fallbackKey 固定为 `msg`（不掺下标）：缺 id 的消息靠内容指纹区分，
 * 同一条消息在不同页里必须得到同一个 id，否则合并后会重复。
 */
export function normalizeMessages(raw: unknown): ChatMessage[] {
  if (!Array.isArray(raw)) return [];
  const messages: ChatMessage[] = [];
  for (const item of raw) {
    const message = normalizeMessage(item, 'msg');
    if (message) messages.push(message);
  }
  return messages;
}

/** 轮次结束时 runtime 补发的一条助手消息起止时间（毫秒）。 */
export interface MessageTiming {
  id: string;
  startedAt: number;
  endedAt: number;
}

/**
 * 轮次结束通知里的 messageTimings。
 *
 * 它不是正文，只是已有消息的元信息：缺 id、非数字或负数都丢弃，
 * 避免旧服务端或半截数据把界面上的用时算成负数。
 */
export function normalizeMessageTimings(raw: unknown): MessageTiming[] {
  if (!Array.isArray(raw)) return [];
  const timings: MessageTiming[] = [];
  for (const item of raw) {
    const record = asRecord(item);
    if (!record) continue;
    const id = asString(record.id);
    const startedAt = nonNegativeNumber(record.startedAt);
    const endedAt = nonNegativeNumber(record.endedAt);
    if (!id || startedAt === undefined || endedAt === undefined) continue;
    timings.push({ id, startedAt, endedAt: Math.max(startedAt, endedAt) });
  }
  return timings;
}

/** read/session 的 `_monkeyai/session/messages` 结果。 */
export function normalizeHistory(raw: unknown): HistoryPage {
  const record = asRecord(raw) ?? {};
  const details = normalizeSessionDetails(record.session);
  const rawMessages = record.messages;
  // toolCalls 先归一，确保消息里的 tool_call 一定能查到详情
  const toolCalls = normalizeToolCalls(record.toolCalls);
  return {
    ...(Object.keys(details).length ? { details } : {}),
    messages: normalizeMessages(rawMessages),
    toolCalls,
    ...(Array.isArray(record.deliveries) && record.deliveries.length
      ? { deliveries: normalizeDeliveries(record.deliveries) }
      : {}),
    olderCursor: asString(record.olderCursor) || null,
    // 到最新时服务端不给这个字段：null 就是「没有更新的了」
    newerCursor: asString(record.newerCursor) || null,
    eventSeq:
      typeof record.eventSeq === 'number' && Number.isFinite(record.eventSeq)
        ? record.eventSeq
        : 0,
  };
}

/* ---------------- 会话摘要 ---------------- */

/** session/list 的一条：顶层是 sessionId/cwd/title/updatedAt，状态在 _meta 里。 */
export function normalizeSessionSummary(raw: unknown): SessionSummary | null {
  const record = asRecord(raw);
  if (!record) return null;
  const sessionId = asString(record.sessionId) ?? asString(record.id);
  // 没有 sessionId 的条目无法打开，直接丢弃而不是渲染一行点不动的空壳
  if (!sessionId) return null;

  const meta = asRecord(record._meta) ?? {};
  const summary: SessionSummary = {
    sessionId,
    title: asString(record.title) ?? null,
    cwd: asString(record.cwd) ?? '',
    updatedAt: asString(record.updatedAt) ?? asString(meta.updatedAt) ?? '',
    status: normalizeStatus(meta.status ?? record.status),
    isDefaultWorkspace: meta.isDefaultWorkspace === true,
  };
  const titleSource = asString(meta.titleSource);
  if (titleSource) summary.titleSource = titleSource;
  // 项目归属：服务端只在 session/new 的 _meta.projectId 里写入，老会话没有
  const projectId = asString(meta.projectId);
  if (projectId) summary.projectId = projectId;
  if (meta.pinned === true) summary.pinned = true;
  const archivedAt = asString(meta.archivedAt);
  if (archivedAt) summary.archivedAt = archivedAt;
  // 其他端的已读时刻；旧运行时不给，缺失时按「没人读过」处理
  const readAt = asString(meta.readAt);
  if (readAt) summary.readAt = readAt;
  /*
    等你确认：runtime 把待决交互折成 'permission' / 'question' 放进摘要。

    旧运行时不给这个字段，缺失时按「没有待确认」处理——不要把缺失当成
    "可能有"，否则老服务端上每条任务都会挂一颗假问号。
  */
  const pending = asString(meta.pendingInteraction);
  if (pending === 'permission' || pending === 'question') {
    summary.pendingInteraction = pending;
  }
  if (meta.agentsRunning === true) summary.agentsRunning = true;
  /*
    子会话标记：由哪个父会话的哪次 Agent 调用发起。

    列表页要靠它把子代理会话排掉；老运行时没有这个字段，缺失就当独立任务。
    形状不对（缺 sessionId）时也当独立任务，不要造一个半截 parent——
    否则会误把一条正常任务藏起来。
  */
  const parent = asRecord(meta.parent);
  const parentSessionId = asString(parent?.sessionId);
  if (parentSessionId) {
    summary.parent = {
      sessionId: parentSessionId,
      toolCallId: asString(parent?.toolCallId) ?? '',
    };
  }
  return summary;
}

/**
 * `_monkeyai/session/state` 通知里属于列表摘要的那部分。
 *
 * runtime 只在轮次结束、状态/任务/专家/目标变化时广播摘要，流式 delta 不触发，
 * 所以列表的状态与顺序不会被输出过程带着抖。
 *
 * 按「字段出现才更新」归一化：没出现的键不设，调用方合并时保留原值。
 * 显式 null／false 是有效信息（取消归档、清掉待确认、不再置顶），不能当成缺失。
 * 返回 null 表示这条通知没有列表用得上的内容，调用方据此跳过重渲染。
 */
export function normalizeSessionSummaryPatch(
  raw: unknown,
): Partial<SessionSummary> | null {
  const envelope = asRecord(raw) ?? {};
  const row = asRecord(envelope.state) ?? asRecord(envelope.session) ?? envelope;
  const patch: Partial<SessionSummary> = {};
  const has = (key: string) => Object.hasOwn(row, key);

  if (has('title') && (row.title === null || typeof row.title === 'string')) {
    patch.title = typeof row.title === 'string' ? row.title : null;
  }
  if (has('cwd') && typeof row.cwd === 'string') patch.cwd = row.cwd;
  if (has('status')) patch.status = normalizeStatus(row.status);
  if (has('updatedAt') && typeof row.updatedAt === 'string') {
    patch.updatedAt = row.updatedAt;
  }
  if (has('titleSource') && typeof row.titleSource === 'string') {
    patch.titleSource = row.titleSource;
  }
  if (has('isDefaultWorkspace') && typeof row.isDefaultWorkspace === 'boolean') {
    patch.isDefaultWorkspace = row.isDefaultWorkspace;
  }
  if (
    has('projectId') &&
    (row.projectId === null || typeof row.projectId === 'string')
  ) {
    patch.projectId = row.projectId || undefined;
  }
  // 已读时刻：显式 null 表示还没人读过，退回本地游标口径
  if (has('readAt') && (row.readAt === null || typeof row.readAt === 'string')) {
    patch.readAt = row.readAt || undefined;
  }
  if (has('pendingInteraction')) {
    patch.pendingInteraction =
      row.pendingInteraction === 'permission' ||
      row.pendingInteraction === 'question'
        ? row.pendingInteraction
        : undefined;
  }
  if (
    has('archivedAt') &&
    (row.archivedAt === null || typeof row.archivedAt === 'string')
  ) {
    patch.archivedAt = row.archivedAt || undefined;
  }
  if (has('pinned') && typeof row.pinned === 'boolean') {
    patch.pinned = row.pinned;
  }
  const parent = asRecord(row.parent);
  const parentSessionId = asString(parent?.sessionId);
  if (parentSessionId) {
    patch.parent = {
      sessionId: parentSessionId,
      toolCallId: asString(parent?.toolCallId) ?? '',
    };
  }
  // agentsRunning 不在 state 里，runtime 把它放在 taskSummary 里
  const taskSummary = asRecord(envelope.taskSummary);
  if (typeof taskSummary?.agentsRunning === 'boolean') {
    patch.agentsRunning = taskSummary.agentsRunning;
  }
  return Object.keys(patch).length > 0 ? patch : null;
}

/** session/list 的顶层 `{ sessions: [...] }`；实测没有分页字段。 */
export function normalizeSessionList(raw: unknown): SessionSummary[] {
  const record = asRecord(raw) ?? {};
  const sessions = Array.isArray(record.sessions) ? record.sessions : [];
  const result: SessionSummary[] = [];
  for (const item of sessions) {
    const summary = normalizeSessionSummary(item);
    if (summary) result.push(summary);
  }
  return result;
}

/* ---------------- 权限模式 ---------------- */

function normalizeMode(raw: unknown): SessionMode | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asString(record.id);
  if (!id) return null;
  const mode: SessionMode = {
    id,
    name: asString(record.name) ?? id,
  };
  const description = asString(record.description);
  if (description) mode.description = description;
  return mode;
}

/** session/load 返回的 modes；缺失时给一个空模式集，界面不崩。 */
export function normalizeModes(raw: unknown): SessionModes {
  const record = asRecord(raw) ?? {};
  const modes = asRecord(record.modes) ?? record;
  const availableRaw = Array.isArray(modes.availableModes)
    ? modes.availableModes
    : [];
  const availableModes: SessionMode[] = [];
  for (const item of availableRaw) {
    const mode = normalizeMode(item);
    if (mode) availableModes.push(mode);
  }
  const currentModeId =
    asString(modes.currentModeId) ?? availableModes[0]?.id ?? '';
  return { currentModeId, availableModes };
}
