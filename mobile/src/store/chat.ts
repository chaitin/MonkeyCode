/**
 * [INPUT]: 依赖 store/sessions 的设备运行时、session/update 等 ACP 通知、src/types 的消息契约。
 * [OUTPUT]: 提供单会话 hook useChat：载入历史、累积流式片段、整条替换、翻页、通知驱动的刷新，
 *           以及上传附件与带附件发送（走 _monkeyai/session/queue）；只读恢复与实时同步清单、上下文、后台任务及工作位置。
 *           队列以执行设备为权威：`queueChanged` 与进会话/回前台/重连时主动 get 对齐本地镜像。
 *           轮次结束的 `messageTimings` 按 id 补到已有助手消息，供操作行显示回复用时。
 * [POS]: 聊天页状态的唯一来源；通知的增量规则集中在本文件，界面只读快照。
 * [PROTOCOL]: 通知语义见 IMPLEMENTATION-NOTES 4.5/4.7；historyHTTP 下历史必须走 HTTP；
 *             queueHTTP 下队列正文只能走数据通道的 get。
 *            进会话的顺序是「先铺缓存 → 再拉增量」：缓存只用于立刻出内容，
 *            网络结果一律以服务端为准合并进来（见 openSession / loadHistory）。
 */

import { codeOf, createLogger, describeError } from '../lib/log';
import { logEvent } from '../log';
import { uuidV4 } from '../lib/id';
import { createFramePublisher } from '../lib/frame-publisher';
import type { FileTarget } from '../api/file-target';
import { InteractionBridge } from '../session/interaction';
import type { ModelOption } from '../session/models';
import { useCallback, useEffect, useRef, useState } from 'react';

import { ApiError } from '../api/http';
import { listProjects } from '../api/projects';
import type { PickedFile } from '../native/file-transfer';
import {
  normalizeMessage,
  normalizeDeliveries,
  normalizeMessageTimings,
  normalizeToolCall,
  normalizePlan,
  normalizeUsage,
  normalizeSessionDetails,
  type SessionDetails,
} from '../session/normalize';
import type { SessionTask } from '@monkeyai/protocol';
import type { SessionDelivery } from '@monkeyai/protocol';
import { mergeDeliveries } from '../lib/deliveries';
import { normalizeQueueSnapshot, type QueueSnapshotView } from '../session/queue';
import {
  uploadAttachment as uploadOne,
  type UploadedAttachment,
} from '../upload/attachments';
import type {
  ChatMessage,
  CompactionInfo,
  DeviceFileRef,
  ConnectionPhase,
  MessagePart,
  PlanEntry,
  PendingInteraction,
  SessionModes,
  SessionStatus,
  ToolCallDetail,
  TurnUsage,
} from '../types';
import {
  loadChat as loadArchivedChat,
  saveChat as saveArchivedChat,
} from './archive';
import type { ChatArchiveView } from './archive';
import { archiveScopeFor } from './devices';
import { AppState } from 'react-native';

import { patchSessionSummary } from './sessions';
import { setBridgeFactory } from './bridge-registry';
import { setTaskAttention, resetTaskAttention } from './attention';
import type { SessionRuntime } from './sessions';
import { acquireRuntime, ensureConnected, releaseRuntime } from './sessions';
import { t } from '../i18n';

/** 历史首页条数；与 plan 的 30 对齐。 */
const log = createLogger('chat');

export const CHAT_HISTORY_LIMIT = 30;

/**
 * 进会话时内存里最多铺多少条历史。
 *
 * 缓存可能保留了用户手动上翻过的全部页；一次性全塞进 state 会让
 * chatTranscript / processGroups / 每条消息的 memo 比较都按历史总量线性增长。
 * 更早的消息留在 archivedOlder 里，loadOlder 先从这里补，不重新读盘。
 */
export const CHAT_MEMORY_WINDOW = 200;

/**
 * 缓存超过这个时间就不做增量，直接整页重拉。
 *
 * 增量按「游标之后」逐页追，中间隔得越久要翻的页越多；
 * 十分钟内通常是切出去再回来，一页就追平。再久就干脆重拉，省得拼出断档。
 */
export const INCREMENTAL_MAX_AGE_MS = 10 * 60 * 1000;

/** 增量最多翻几页；超过这个页数说明断档太大，整页更快。 */
export const CATCHUP_MAX_PAGES = 3;

/**
 * 运行中会话的状态回查间隔。
 *
 * 为什么轮询：任务可能在电脑端被发起或继续，这条连接收不到那个方向的
 * `_monkeyai/session/state`；不主动查，标题栏会一直停在「运行中」。
 * 只在 status === 'running' 时才拉，且只在页面可见时——
 * 空闲会话没有会变的状态，没必要打扰设备。
 */
export const CHAT_STATUS_POLL_MS = 15_000;

export interface ChatError {
  code: string;
  message: string;
}

export interface ChatSnapshot {
  /** ACP 连接阶段；界面据此显示「正在重连」而不是把断线当成空会话 */
  phase: ConnectionPhase;
  /**
   * 连接失败的原因码（`connect_timeout` / `socket_closed_1006` 等）。
   *
   * 界面用它与 error.code 一起判断「连不上服务器」还是「设备不在线」，
   * 两类故障要让用户做的事完全不同。
   */
  linkReason: string | undefined;
  /** 正在等整轮结束 */
  sending: boolean;
  /**
   * 排队等待发出的消息（T23）。
   *
   * 队列由执行设备持有并按顺序在轮次结束后发出，本地只是镜像：
   * 除了本机刚排进去的，还包括电脑端排的、上次没发完的。
   * 内容靠 `queueChanged` 与进会话/回前台/重连时的主动 get 对齐。
   */
  queued: QueuedMessage[];
  /** 服务端把队列停住了（占位存不上、等待确认）；界面据此解释为什么不动 */
  queuePaused: boolean;
  /** 有待回答的审批或提问 */
  pendingInteraction: PendingInteraction | null;
  /** 任务清单；长任务的进度靠它展示 */
  plan: PlanEntry[];
  tasks: SessionTask[];
  cwd: string | null;
  branch: string | null;
  git: boolean | null;
  projectId: string | null;
  projectName: string | null;
  isDefaultWorkspace: boolean;
  /** Returning from the background: cached execution state is not authoritative yet. */
  syncing: boolean;
  /** 最近一轮的 token 用量 */
  usage: TurnUsage | null;
  /** 最近一次压缩记录；界面据此解释「历史为什么变短」 */
  compaction: CompactionInfo | null;
  /**
   * 最近一轮结束的时刻（毫秒）；没有完成过为 null。
   *
   * 标题栏「已完成于 X 分钟前」用它。它只在本轮真的结束时写一次，
   * 所以重进页面、切后台回来都不会变——这正是 T5 里「时间漂移」的反面。
   */
  completedAt: number | null;
  /**
   * 会话最后活动时刻（毫秒，来自 session/list 的 updatedAt）。
   *
   * 标题栏「已完成于 X」的最后兜底：旧记录既没有 endedAt 也没有 completedAt 时用它。
   */
  updatedAt: number | null;
  /** 当前会话的模型 id */
  modelId: string | null;
  /**
   * 会话配置的版本号。
   *
   * 远程改配置（换模型、思考强度、资源选择、set_mode）必须带它，
   * 服务端用它拒绝并发覆盖。`null` 表示还没从状态通知里拿到。
   */
  configurationRevision: number | null;
  messages: ChatMessage[];
  toolCalls: Record<string, ToolCallDetail>;
  /** 本会话收到的交付事实；渲染时按轮次归属到该轮最后一条助手消息。 */
  deliveries: SessionDelivery[];
  modes: SessionModes | null;
  title: string | null;
  status: SessionStatus;
  loading: boolean;
  loadingOlder: boolean;
  /**
   * 正文来自本机缓存（设备离线）。
   *
   * 界面据此把顶部提示从「正在重连」换成「正在显示本机缓存」：
   * 重连可能在很久之后才成功，而用户手上的内容是真实的、只是不新鲜。
   */
  fromCache: boolean;
  hasOlder: boolean;
  error: ChatError | null;
}

/* ---------------- 纯函数：通知归约 ---------------- */

/** 一条排队中的消息；id 是队列项 id，撤销时要用它。 */
export interface QueuedMessage {
  id: string;
  text: string;
  /** 排进来的时刻（毫秒）；界面上按插入顺序显示，不再排序 */
  at: number;
  /** 带进队列的附件名；服务端已复制进工作区，这里只用于提示 */
  attachments: string[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function textFromContent(content: unknown): string {
  const record = asRecord(content);
  if (!record) return typeof content === 'string' ? content : '';
  if (typeof record.text === 'string') return record.text;
  // ACP 的 content 可能是 [{ type:'text', text }]
  if (Array.isArray(record.content)) {
    return record.content
      .map(item => textFromContent(item))
      .filter(Boolean)
      .join('');
  }
  return '';
}

/**
 * 在消息末尾追加文本片段。
 *
 * 只续写**最后一个** part 且类型相同时：
 * 思考与正文交替出现时位置必须保持事件顺序，往回找同类型会打乱顺序。
 */
export function appendTextPart(
  message: ChatMessage,
  type: 'text' | 'thought',
  chunk: string,
): ChatMessage {
  if (!chunk) return message;
  const parts = [...message.parts];
  const last = parts[parts.length - 1];
  if (last && last.type === type) {
    parts[parts.length - 1] = { type, text: last.text + chunk } as MessagePart;
    return { ...message, parts };
  }
  parts.push({ type, text: chunk } as MessagePart);
  return { ...message, parts };
}

/**
 * 确保这段回复所属的助手消息存在。
 *
 * 服务端给每条 `session/update` 都带 `_meta.messageId`，指向这条内容所属的消息。
 * 同一轮里插话（steer）会把回复切成两条：`a-turn-N` 之后换 `a-steer-<seq>`。
 * 只按「末尾还在流式」续写，两段回复就会拼进同一个气泡（插队后必现），
 * 所以 id 变了必须开新消息。旧服务端不带 id 时退回末尾流式消息，行为不变。
 */
function ensureAssistant(
  messages: ChatMessage[],
  messageId?: string,
): {
  messages: ChatMessage[];
  index: number;
} {
  /*
    用户回显也借 `_meta.messageId` 带上用户消息的 id；那是用户气泡的身份，
    不能拿来认领助手消息，否则两边的 id 会撞在一起。
  */
  const id =
    messageId &&
    !messages.some(
      message => message.role === 'user' && message.id === messageId,
    )
      ? messageId
      : undefined;
  if (id) {
    const index = messages.findIndex(
      message =>
        message.role === 'assistant' && message.serverMessageId === id,
    );
    if (index !== -1) return { messages, index };
    // 同一段回复的首个片段可能没带 id：带上之后认领它，不开第二条
    const last = messages[messages.length - 1];
    if (
      last &&
      last.role === 'assistant' &&
      last.streaming &&
      !last.serverMessageId
    ) {
      const next = [...messages];
      next[next.length - 1] = { ...last, serverMessageId: id };
      return { messages: next, index: next.length - 1 };
    }
  } else {
    const last = messages[messages.length - 1];
    if (last && last.role === 'assistant' && last.streaming) {
      return { messages, index: messages.length - 1 };
    }
  }
  const message: ChatMessage = {
    id: `local-assistant-${messages.length + 1}`,
    role: 'assistant',
    at: Date.now(),
    parts: [],
    streaming: true,
    ...(id ? { serverMessageId: id } : {}),
  };
  return { messages: [...messages, message], index: messages.length };
}

/** Only enrich existing calls named by runtime; never fabricate transcript rows. */
export function applyToolSummary(
  toolCalls: Record<string, ToolCallDetail>,
  params: Record<string, unknown>,
): Record<string, ToolCallDetail> {
  const summary =
    typeof params.summary === 'string' ? params.summary.trim() : '';
  if (!summary || !Array.isArray(params.toolCallIds)) return toolCalls;
  let next = toolCalls;
  for (const id of params.toolCallIds) {
    if (
      typeof id !== 'string' ||
      !Object.prototype.hasOwnProperty.call(toolCalls, id) ||
      toolCalls[id].summary === summary
    )
      continue;
    if (next === toolCalls) next = { ...toolCalls };
    next[id] = { ...toolCalls[id], summary };
  }
  return next;
}

function hasToolPart(message: ChatMessage, toolCallId: string): boolean {
  return message.parts.some(
    part => part.type === 'tool_call' && part.toolCallId === toolCallId,
  );
}

function withToolPart(message: ChatMessage, toolCallId: string): ChatMessage {
  if (hasToolPart(message, toolCallId)) return message;
  return {
    ...message,
    parts: [...message.parts, { type: 'tool_call', toolCallId }],
  };
}

export interface UpdateResult {
  messages: ChatMessage[];
  toolCalls: Record<string, ToolCallDetail>;
  /** 本轮是否已结束（update 里出现 turn 结束标记时置 true） */
  turnEnded: boolean;
  /** 任务清单；仅 plan 类 update 会给出 */
  plan?: PlanEntry[];
  /** 本轮用量；仅 usage_update 给出 */
  usage?: TurnUsage;
  /** 压缩记录；仅 compaction_update 给出 */
  compaction?: CompactionInfo;
  /** 当前权限模式 id；仅 current_mode_update 给出 */
  currentModeId?: string;
  /** 标题/状态变化；仅 session_info_update 给出 */
  sessionInfo?: { title?: string; status?: SessionStatus };
}

/**
 * 应用一条 `session/update`。
 *
 * 累积规则（与桌面端一致）：
 * - `agent_message_chunk` / `agent_thought_chunk` 续写到 `_meta.messageId` 那条
 *   助手消息的对应 part；没有 id 时退回末尾流式消息（旧服务端）；
 * - `tool_call` 首次出现时插入 tool_call part，并写入工具详情；
 * - `tool_call_update` 只更新详情，不改变 part 位置（part 顺序由首次出现决定）；
 * - `user_message_chunk` 累积到末尾用户消息；
 * - 其余 sessionUpdate（plan/usage 等）本阶段忽略，不影响消息列表。
 *
 * `meta` 是通知外层带的定位信息：`queueMessageId` 用来认领本地占位，
 * `messageId` 是这段内容所属的消息 id：用户回显是用户消息的 id，
 * 正文、思考与工具都属于当时那条助手消息（插话会换新 id，见 ensureAssistant）。
 */
export function applySessionUpdate(
  messages: ChatMessage[],
  toolCalls: Record<string, ToolCallDetail>,
  update: unknown,
  meta: { queueMessageId?: string; messageId?: string } = {},
): UpdateResult {
  const record = asRecord(update);
  if (!record) return { messages, toolCalls, turnEnded: false };
  const kind =
    typeof record.sessionUpdate === 'string' ? record.sessionUpdate : '';

  switch (kind) {
    case 'agent_message_chunk':
    case 'agent_thought_chunk': {
      const chunk = textFromContent(record.content);
      if (!chunk) return { messages, toolCalls, turnEnded: false };
      /*
        错误记录借 `agent_message_chunk` 的壳：正文是 `\n\n⚠️ <reason>`，
        真正的载荷在 `_meta.reason`（见 runtime 的 errorUpdate）。
        不拆的话界面上就是一行「⚠️ engine_cancelled」——用户看不懂，
        也没有原文可查。这里把它换成一个 error part，交给界面翻译。
      */
      const chunkMeta = asRecord(record._meta);
      /*
        历史兼容提示与桌面端一致：只作为系统记录，不进对话正文。
        它由 runtime 在跨模型续接历史时生成，正文借 agent_message_chunk 下发；
        重载时会变成 history_notice 分片并被归一丢弃，实时也不该显示。
      */
      if (chunkMeta?.historyNotice === true) {
        return { messages, toolCalls, turnEnded: false };
      }
      const reason =
        typeof chunkMeta?.reason === 'string' ? chunkMeta.reason.trim() : '';
      if (kind === 'agent_message_chunk' && reason) {
        const assistant = ensureAssistant(messages, meta.messageId);
        const next = [...assistant.messages];
        const current = next[assistant.index];
        /*
          壳里是「正文 + \n\n⚠️ reason」（纯错误时没有前半段）。
          把尾部这段剪掉，正文里既不留 emoji 也不留原始码。
        */
        const body = chunk.replace(/\s*⚠️\s*\S*\s*$/, '').trim();
        const base = body ? appendTextPart(current, 'text', body) : current;
        next[assistant.index] = {
          ...base,
          parts: [
            ...base.parts,
            {
              type: 'error',
              reason,
              ...(typeof chunkMeta?.rawError === 'string' &&
              chunkMeta.rawError.trim()
                ? { rawError: chunkMeta.rawError }
                : {}),
            },
          ],
        };
        return { messages: next, toolCalls, turnEnded: false };
      }
      const assistant = ensureAssistant(messages, meta.messageId);
      const next = [...assistant.messages];
      next[assistant.index] = appendTextPart(
        next[assistant.index],
        kind === 'agent_message_chunk' ? 'text' : 'thought',
        chunk,
      );
      return { messages: next, toolCalls, turnEnded: false };
    }
    case 'user_message_chunk': {
      const chunk = textFromContent(record.content);
      if (!chunk) return { messages, toolCalls, turnEnded: false };
      /*
        本地占位先认领：点「立即发送」时正文已经摆进对话列表了，
        这里不能再补一条一模一样的。命中同一个队列项就续写它、清掉 pending。
      */
      const claimedIndex = messages.findIndex(
        message =>
          message.role === 'user' &&
          message.pending === true &&
          (meta.queueMessageId
            ? message.queueMessageId === meta.queueMessageId
            : message.parts.some(
                part =>
                  part.type === 'text' &&
                  !!part.text &&
                  part.text.trim().startsWith(chunk.trim()),
              )),
      );
      if (claimedIndex !== -1) {
        const next = [...messages];
        const claimed = next[claimedIndex]!;
        next[claimedIndex] = {
          ...appendTextPart(claimed, 'text', chunk),
          id: meta.messageId ?? claimed.id,
          pending: false,
        };
        return { messages: next, toolCalls, turnEnded: false };
      }
      const last = messages[messages.length - 1];
      if (last && last.role === 'user' && last.streaming) {
        const next = [...messages];
        next[next.length - 1] = appendTextPart(last, 'text', chunk);
        return { messages: next, toolCalls, turnEnded: false };
      }
      const message: ChatMessage = {
        id: `local-user-${messages.length + 1}`,
        role: 'user',
        at: Date.now(),
        parts: [{ type: 'text', text: chunk }],
        streaming: true,
        ...(meta.queueMessageId ? { queueMessageId: meta.queueMessageId } : {}),
      };
      return { messages: [...messages, message], toolCalls, turnEnded: false };
    }
    case 'tool_call':
    case 'tool_call_update': {
      const toolCallId =
        typeof record.toolCallId === 'string' ? record.toolCallId : '';
      if (!toolCallId) return { messages, toolCalls, turnEnded: false };

      // 更新已存在的调用时不能新建消息：先在整个列表里找这块 part。
      // 一轮结束后消息已定稿（streaming=false），此时若插到新消息里就会出现重复卡片。
      const owner = messages.findIndex(message =>
        hasToolPart(message, toolCallId),
      );
      let next = messages;
      if (owner === -1) {
        const assistant = ensureAssistant(messages, meta.messageId);
        next = [...assistant.messages];
        next[assistant.index] = withToolPart(next[assistant.index], toolCallId);
      }

      const updateMeta = asRecord(record._meta);
      const detail = normalizeToolCall(toolCallId, {
        ...toolCalls[toolCallId],
        ...record,
        // 内层调用的父 id 在实时通知里挂在 _meta 上，历史里是顶层字段
        parentToolCallId:
          (typeof record.parentToolCallId === 'string'
            ? record.parentToolCallId
            : undefined) ??
          (typeof updateMeta?.parentToolCallId === 'string'
            ? updateMeta.parentToolCallId
            : undefined) ??
          toolCalls[toolCallId]?.parentToolCallId,
        // Legacy live deltas omit the runtime start time; preserve first observed start.
        startedAt:
          record.startedAt ??
          toolCalls[toolCallId]?.startedAt ??
          (record.status === 'in_progress' ? Date.now() : undefined),
        // rawInput 更新必须替换旧的 input；不能被归一化后的旧字段遮住。
        input: record.input ?? record.rawInput ?? toolCalls[toolCallId]?.input,
        description:
          record.description ??
          (record.input !== undefined || record.rawInput !== undefined
            ? undefined
            : toolCalls[toolCallId]?.description),
        // update 里缺 title 时保留旧值，避免闪成 id
        title: record.title ?? toolCalls[toolCallId]?.title,
      });
      return {
        messages: next,
        toolCalls: { ...toolCalls, [toolCallId]: detail },
        turnEnded: false,
      };
    }
    case 'plan': {
      // 任务清单：ACP 的 Plan 是 { entries: [{ content, status, priority }] }。
      // 每次下发都是全量快照，直接替换，不做增量合并。
      const plan = normalizePlan(record.entries);
      return { messages, toolCalls, turnEnded: false, plan };
    }
    case 'usage_update': {
      const usage = normalizeUsage(record);
      return { messages, toolCalls, turnEnded: false, usage };
    }
    case 'compaction_update': {
      const compaction: CompactionInfo = {
        status: record.status === 'in_progress' ? 'in_progress' : 'completed',
        kind: typeof record.kind === 'string' ? record.kind : 'unknown',
      };
      if (typeof record.tokensSaved === 'number')
        compaction.tokensSaved = record.tokensSaved;
      if (typeof record.beforeTokens === 'number')
        compaction.beforeTokens = record.beforeTokens;
      if (typeof record.afterTokens === 'number')
        compaction.afterTokens = record.afterTokens;
      return { messages, toolCalls, turnEnded: false, compaction };
    }
    case 'current_mode_update': {
      const currentModeId =
        typeof record.currentModeId === 'string'
          ? record.currentModeId
          : undefined;
      if (!currentModeId) return { messages, toolCalls, turnEnded: false };
      return { messages, toolCalls, turnEnded: false, currentModeId };
    }
    case 'session_info_update': {
      const sessionInfo: { title?: string; status?: SessionStatus } = {};
      if (typeof record.title === 'string' && record.title)
        sessionInfo.title = record.title;
      if (typeof record.status === 'string') {
        sessionInfo.status = normalizeChatStatus(record.status);
      }
      return { messages, toolCalls, turnEnded: false, sessionInfo };
    }
    case 'turn_end':
    case 'end_turn': {
      // 收到结束标记：把末尾流式消息定稿，后续 chunk 会开新消息
      const last = messages[messages.length - 1];
      if (!last) return { messages, toolCalls, turnEnded: true };
      const next = [...messages];
      next[next.length - 1] = { ...last, streaming: false };
      return { messages: next, toolCalls, turnEnded: true };
    }
    default:
      return { messages, toolCalls, turnEnded: false };
  }
}

/* ---------------- 合并与排序 ---------------- */

/**
 * 本地流式消息的 id 前缀。
 *
 * 推送片段到达时还拿不到服务端的消息 id（`_monkeyai/session/messages` 才有），
 * 所以实时副本用这个前缀自己造一个。它只是临时身份：同一轮一旦从历史里
 * 读到定稿版本，就必须让位，否则一段回复会出现两遍（T25）。
 */
const LOCAL_MESSAGE_PREFIX = 'local-';

export function isLocalMessage(message: ChatMessage): boolean {
  return message.id.startsWith(LOCAL_MESSAGE_PREFIX);
}

/** 只取正文，过程与工具输出不参与「是不是同一条」的判断。 */
function messageText(message: ChatMessage): string {
  return message.parts
    .filter(
      (part): part is { type: 'text'; text: string } => part.type === 'text',
    )
    .map(part => part.text)
    .join('\n')
    .trim();
}

function toolCallIds(message: ChatMessage): string[] {
  return message.parts
    .filter(
      (part): part is { type: 'tool_call'; toolCallId: string } =>
        part.type === 'tool_call',
    )
    .map(part => part.toolCallId);
}

/**
 * 这条定稿消息是不是本地副本的「同一轮」。
 *
 * 判定靠三样东西，只要有一样对得上就够了：
 * 1. 工具调用 id 是本轮唯一的，重叠即同一条；
 * 2. 正文相同，或定稿是流式片段的延长；
 * 3. 时间窗口——见下面的注释，按角色分开。
 */
function supersedes(local: ChatMessage, settled: ChatMessage): boolean {
  if (local.role !== settled.role) return false;
  // 还在流式的不算定稿，不能拿来替换
  if (settled.streaming === true) return false;

  const localTools = toolCallIds(local);
  const settledTools = toolCallIds(settled);
  if (
    localTools.length > 0 &&
    localTools.every(id => settledTools.includes(id))
  ) {
    return true;
  }

  const localText = messageText(local);
  if (!localText) return false;
  const settledText = messageText(settled);
  // 界面上那截省略号是渲染层加的，比对前去掉
  const stripped = localText.replace(/…+$/, '').trim();
  const sameText =
    settledText === localText ||
    settledText.startsWith(localText) ||
    (stripped.length > 0 &&
      (settledText === stripped || settledText.startsWith(stripped)));
  if (!sameText) return false;

  /*
    时间窗口按角色分开：
    - 用户消息在服务端几乎与本地同时落盘，窗口收紧到 1 分钟。放太宽会把
      「连续两次发同一句『继续』」里的第二条当成上一轮的副本删掉。
    - 助手消息的 at 是整轮起点，本地副本却建在第一个正文片段到达时，
      中间隔着思考与工具调用，窗口必须放宽；上界防止拿下一轮的同文回复顶替。
  */
  const back = local.role === 'user' ? 60_000 : 30 * 60_000;
  const ahead = 5 * 60_000;
  return settled.at >= local.at - back && settled.at <= local.at + ahead;
}

/**
 * 按 id 去重合并；同一 id 以后到的为准（更新的快照覆盖旧快照）。
 *
 * 合并后再做一次「本地流式副本让位」：实时拼出来的消息没有服务端 id，
 * 光按 id 去重永远不会把两者认成一条——历史刷新一到，同一轮就渲染两遍。
 * 定稿版本更可信（有 token 数、有时间），所以丢的是本地那份。
 */
export function mergeMessages(
  existing: ChatMessage[],
  incoming: ChatMessage[],
): ChatMessage[] {
  const byId = new Map<string, ChatMessage>();
  for (const message of existing) byId.set(message.id, message);
  for (const message of incoming) byId.set(message.id, message);
  const merged = [...byId.values()];

  const settled = merged.filter(message => !isLocalMessage(message));
  const result =
    settled.length === 0
      ? merged
      : merged.filter(
          message =>
            !isLocalMessage(message) ||
            !settled.some(other => supersedes(message, other)),
        );

  return result.sort((a, b) => {
    if (a.at !== b.at) return a.at - b.at;
    return a.id.localeCompare(b.id);
  });
}

/* ---------------- 会话状态 ---------------- */

interface ChatState {
  deliveries: SessionDelivery[];
  machineId: string | null;
  sessionId: string | null;
  messages: ChatMessage[];
  toolCalls: Record<string, ToolCallDetail>;
  modes: SessionModes | null;
  title: string | null;
  status: SessionStatus;
  loading: boolean;
  loadingOlder: boolean;
  /** 正文来自本机缓存（离线或正在等网络）；成功拉到历史后复位 */
  fromCache: boolean;
  olderCursor: string | null;
  /**
   * 已读到的位置在服务端的游标。
   *
   * 内存里保存的是「知道的新内容到哪为止」，落盘后下次打开可以只拉它之后的，
   * 不必重传整个首页。null 表示还没从这个会话拿到过游标。
   */
  newerCursor: string | null;
  error: ChatError | null;
  /** ACP 连接阶段；断线时界面要提示，不能装成空会话 */
  phase: ConnectionPhase;
  /**
   * 连接失败的原因码（`connect_timeout` / `socket_closed_1006` 等）。
   *
   * 界面用它与 error.code 一起判断「连不上服务器」还是「设备不在线」，
   * 两类故障要让用户做的事完全不同。
   */
  linkReason: string | undefined;
  /** 正在等整轮结束（session/prompt 未返回） */
  sending: boolean;
  /** 本轮的执行 id；取消与条件停止都用它 */
  executionId: string | null;
  /** 待回答的审批或提问；一次只保留最新一条 */
  pendingInteraction: PendingInteraction | null;
  /** 任务清单（plan）；无计划时为空数组 */
  plan: PlanEntry[];
  tasks: SessionTask[];
  cwd: string | null;
  branch: string | null;
  git: boolean | null;
  projectId: string | null;
  projectName: string | null;
  isDefaultWorkspace: boolean;
  syncing: boolean;
  /** 最近一轮的 token 用量 */
  usage: TurnUsage | null;
  /** 最近一次上下文压缩记录 */
  compaction: CompactionInfo | null;
  /** 最近一轮结束的时刻（毫秒）；只有本轮结束时才写 */
  completedAt: number | null;
  /**
   * 会话最后活动时刻（毫秒），来自 session/list 的 ISO 串。
   *
   * 只用于兜底展示，不参与任何状态判定。
   */
  updatedAt: number | null;
  /** 当前会话用的模型 id；来自会话状态 */
  modelId: string | null;
  /** 会话配置版本；远程切换模型必须带 */
  configurationRevision: number;
  /** 资源变更通知带来的配置版本；本阶段只记录，不渲染 */
  resourceRevision?: unknown;
}

const state: ChatState = {
  deliveries: [],
  machineId: null,
  sessionId: null,
  messages: [],
  toolCalls: {},
  modes: null,
  title: null,
  status: 'idle',
  loading: false,
  loadingOlder: false,
  fromCache: false,
  olderCursor: null,
  newerCursor: null,
  error: null,
  phase: 'idle',
  linkReason: undefined,
  sending: false,
  executionId: null,
  pendingInteraction: null,
  plan: [],
  tasks: [],
  cwd: null,
  branch: null,
  git: null,
  projectId: null,
  projectName: null,
  isDefaultWorkspace: false,
  syncing: false,
  usage: null,
  compaction: null,
  completedAt: null,
  updatedAt: null,
  modelId: null,
  configurationRevision: 0,
};

const listeners = new Set<(stream?: boolean) => void>();
/** A read begun before a live update must never overwrite its newer status details. */
let detailsRevision = 0;
let bindingRevision = 0;
let inflight: Promise<void> | null = null;
/** 在途 openSession 对应的会话；换会话时不能复用同一个 Promise */
let inflightKey: string | null = null;
let olderInflight: Promise<void> | null = null;
/**
 * 是否有一次切模型写入正在进行。
 *
 * `refreshSessionActivity` 在切模型的途中可能会读到旧值；
 * 用它挡住这种覆盖（读 RPC 与写 RPC 的返回顺序不保证）。
 */
let modelWriting = false;
/** 聊天页当前使用的运行时；通知订阅只在挂载期间存在 */
let active: SessionRuntime | null = null;
/** 当前页面的会话 id，用于过滤其他会话的通知 */
let activeSessionId: string | null = null;

/**
 * 每个会话各自的在途状态。
 *
 * 不能只用一个全局 sending：用户切到另一个任务时，那个任务不该继承
 * 前一个任务的「正在发送」——否则输入框变成停止按钮，消息根本发不出去。
 * 同理，待回答的审批属于发起它的会话，切走再切回来要还能答。
 *
 * 这里存的是「不随页面切换消失」的那几项；正文、标题、模式等仍只属于
 * 当前绑定的会话，切页时清空重拉。
 */
interface SessionScratch {
  sending: boolean;
  executionId: string | null;
  pendingInteraction: PendingInteraction | null;
  /** 排队等待发出的消息；与 sending 一样属于会话，不随切页消失 */
  queued: QueuedMessage[];
  /**
   * 已经应用过的服务端队列修订号。
   *
   * get 是异步的，同一会话可能同时有两次在飞；回包顺序不保证，
   * 旧修订晚到会把新状态盖回去。null 表示还没读到过任何快照。
   */
  queueSeq: number | null;
  /**
   * 有在途写入（add / remove）的条目 id。
   *
   * 请求还没回来时路上那份快照必然与本地不一致：add 的那条它还没有，
   * remove 的那条它还在。这些 id 一律以本地为准，等响应回来再交给快照。
   */
  queuePending: Set<string>;
  /**
   * 正在准备提交的那条（服务端 `queue.preparationId`）。
   *
   * 停止按钮的兜底：本轮还没拿到 executionId 时，用它可以取消这次准备。
   */
  preparationId: string | null;
  /** 服务端暂停标记；只用于界面解释，不影响本地动作 */
  queuePaused: boolean;
}

const scratch = new Map<string, SessionScratch>();
const interactionMachines = new Map<string, string>();

function scratchOf(sessionId: string): SessionScratch {
  let item = scratch.get(sessionId);
  if (!item) {
    item = {
      sending: false,
      executionId: null,
      pendingInteraction: null,
      queued: [],
      queueSeq: null,
      queuePending: new Set(),
      preparationId: null,
      queuePaused: false,
    };
    scratch.set(sessionId, item);
  }
  return item;
}

/**
 * 把某个会话的在途状态搬到当前视图。
 *
 * state 只镜像「当前绑定会话」的那一份，因为界面只渲染当前会话；
 * 真正的数据在 scratch 里，按 sessionId 各自独立。
 */
function adoptScratch(sessionId: string): void {
  const item = scratchOf(sessionId);
  state.sending = item.sending;
  state.executionId = item.executionId;
  state.pendingInteraction = item.pendingInteraction;
}

function setSending(sessionId: string, value: boolean): void {
  scratchOf(sessionId).sending = value;
  if (state.sessionId === sessionId) state.sending = value;
}

function setExecutionId(sessionId: string, value: string | null): void {
  scratchOf(sessionId).executionId = value;
  if (state.sessionId === sessionId) state.executionId = value;
}

function setScopedPending(
  sessionId: string,
  value: PendingInteraction | null,
): void {
  setTaskAttention(
    interactionMachines.get(sessionId) ?? state.machineId ?? '',
    sessionId,
    value !== null,
  );
  if (!value) interactionMachines.delete(sessionId);
  scratchOf(sessionId).pendingInteraction = value;
  if (state.sessionId === sessionId) state.pendingInteraction = value;
}

/**
 * 排队的某一条开始跑了。
 *
 * 服务端把它的正文以 `user_message_chunk` 推回来，与排队占位是同一句话；
 * 两者同时存在就是「发出去了还写着未发送」。所以第一个能对上的片段一到，
 * 就把占位撤掉——正文由消息流接管。
 */
function consumeQueuedChunk(
  sessionId: string,
  chunk: string,
  queueMessageId?: string,
): boolean {
  const item = scratchOf(sessionId);
  if (item.queued.length === 0) return false;
  // 服务端给了队列项 id 就精确删：两条排队文本互为前缀时不会删错
  if (queueMessageId) {
    const index = item.queued.findIndex(entry => entry.id === queueMessageId);
    if (index === -1) return false;
    item.queued = item.queued.filter((_, position) => position !== index);
    return true;
  }
  const text = chunk.trim();
  if (!text) return false;
  const index = item.queued.findIndex(entry =>
    entry.text.trim().startsWith(text),
  );
  if (index === -1) return false;
  item.queued = item.queued.filter((_, position) => position !== index);
  return true;
}

/** 队列内容指纹：只有真的变了才让界面重渲染（状态通知很频繁）。 */
function queueKey(list: QueuedMessage[]): string {
  return list
    .map(
      entry =>
        `${entry.id}\u0000${entry.text}\u0000${entry.attachments.join(
          '\u0001',
        )}`,
    )
    .join('\u0002');
}

/**
 * 把服务端队列快照并进本地镜像。
 *
 * 两条规则缺一不可：
 * - 修订号不新的快照直接丢：并发 get 的回包顺序不保证，旧回包会把队列盖回去；
 * - 有在途写入的条目以本地为准：add 的请求还没回来时，路上那份快照必然还没有它。
 *
 * 返回是否真的改了，调用方据此决定要不要 emit。
 */
function applyQueueSnapshot(
  sessionId: string,
  incoming: QueueSnapshotView,
): boolean {
  const item = scratchOf(sessionId);
  if (
    incoming.eventSeq !== null &&
    item.queueSeq !== null &&
    incoming.eventSeq <= item.queueSeq
  )
    return false;
  if (incoming.eventSeq !== null) item.queueSeq = incoming.eventSeq;
  // 停止按钮的兜底标识：准备阶段用它可以取消这次提交
  item.preparationId = incoming.preparationId;

  const known = new Map(item.queued.map(entry => [entry.id, entry]));
  const next: QueuedMessage[] = [];
  for (const entry of incoming.messages) {
    // 服务端还没确认本地那次写入：这条以本地为准，别让快照顶掉
    if (item.queuePending.has(entry.id)) continue;
    /*
      已经插进本轮（steer）的那条不再出现在排队条：它的正文已经在对话列表里，
      服务端把它留在队列里只是为了在引擎回显前记住「提交未确认」。
    */
    if (entry.steer) continue;
    next.push({
      id: entry.id,
      text: entry.text,
      // 本地记过入队时刻就沿用，界面上的顺序与用时不会因为一次刷新而跳
      at: known.get(entry.id)?.at ?? Date.now(),
      attachments: entry.attachments,
    });
  }
  // 在途的本地条目在服务端快照里可能还没有，补回队尾
  for (const entry of item.queued) {
    if (item.queuePending.has(entry.id) && !next.some(row => row.id === entry.id))
      next.push(entry);
  }

  const pausedChanged = item.queuePaused !== incoming.paused;
  item.queuePaused = incoming.paused;
  if (queueKey(next) === queueKey(item.queued)) return pausedChanged;
  item.queued = next;
  return true;
}

/**
 * 主动读一次服务端队列。
 *
 * 手机端只是镜像：进会话、回到前台、重连、以及收到 `queueChanged` 时都要
 * 向执行设备取一次。不读的话，电脑端排的、App 重启前排的、轮次结束自动发走的
 * 都不会反映到界面上——队列看着空，其实还在跑。
 */
export async function refreshQueue(
  runtime: SessionRuntime,
  sessionId: string,
  options: { force?: boolean } = {},
): Promise<void> {
  if (!runtime.service.queue) return;
  const incoming = await runtime.service.queue(sessionId).catch(error => {
    log.info('读队列失败', describeError(error));
    logEvent('task.queue.refresh', 'info', {
      scope: 'chat',
      task_id: sessionId,
      error,
    });
    return null;
  });
  if (!incoming) return;
  /*
    动作失败后要按服务端真实结果纠正本地：此时修订号往往没变
    （服务端压根没改成），照常去重会把这次回读丢掉，界面上留着错误的样子。
  */
  if (options.force) scratchOf(sessionId).queueSeq = null;
  if (
    applyQueueSnapshot(sessionId, incoming) &&
    bindingMatches(runtime.machineId, sessionId)
  )
    emit();
}

/**
 * 待回答请求的最长等待时间。
 *
 * 服务端在等这条 JSON-RPC 请求的响应，用户要是一直不回来处理
 * （切走、锁屏、忘了），整轮就永远停在那儿。
 *
 * 原来的两分钟太短：把手机放下、或者根本没打开这个 App 的时候，
 * 到点自动 cancelled 等于替用户拒了这一步，任务白白中断。现在放宽到
 * 30 分钟——足够覆盖"人离开一会儿"，又不至于让一个忘了的任务挂上一整天。
 */
export const INTERACTION_TIMEOUT_MS = 30 * 60_000;

/** 每个待回答请求的兜底定时器，键是「会话#请求」。 */
const interactionTimers = new Map<string, ReturnType<typeof setTimeout>>();

function interactionKey(sessionId: string, requestId: string): string {
  return `${sessionId}#${requestId}`;
}

function clearInteractionTimer(sessionId: string, requestId: string): void {
  const key = interactionKey(sessionId, requestId);
  const timer = interactionTimers.get(key);
  if (timer === undefined) return;
  clearTimeout(timer);
  interactionTimers.delete(key);
}

/**
 * 应答一条服务端请求：先关掉 JSON-RPC，再走 answer 方法落库。
 *
 * 两步都要做，顺序不能反：
 * - 只发 answer 方法：服务端仍在等原请求的响应，那一轮会挂住（实测）。
 * - 只 respond：扩展侧收不到答案，审批记录里不会有这次选择。
 * answer 失败只记日志——原请求已经关掉，不该让用户看到一个假的「回答失败」。
 */
async function settleInteraction(
  runtime: SessionRuntime,
  sessionId: string,
  request: { rpcId: number | string; sessionId: string; requestId: string },
  rpcResult: unknown,
  sendAnswer: () => Promise<void>,
): Promise<void> {
  clearInteractionTimer(sessionId, request.requestId);
  try {
    runtime.client.respond(request.rpcId, rpcResult);
  } catch (error) {
    log.warn('应答原请求失败', describeError(error));
    logEvent('interaction.result', 'warn', {
      scope: 'chat',
      task_id: sessionId,
      stage: 'respond',
      error,
    });
  }
  try {
    await sendAnswer();
  } catch (error) {
    log.warn('提交答案失败（原请求已关闭）', describeError(error));
    logEvent('interaction.result', 'warn', {
      scope: 'chat',
      task_id: sessionId,
      stage: 'answer',
      error,
    });
  }
}

/**
 * 给一条待回答请求挂超时兜底。
 *
 * 只挂一次；同一请求重复到达（重连后服务端重发）会覆盖旧定时器，
 * 不会留下两个回调。
 */
function armInteractionTimeout(
  client: SessionRuntime['client'],
  sessionId: string,
  request: { rpcId: number | string; requestId: string },
): void {
  clearInteractionTimer(sessionId, request.requestId);
  const timer = setTimeout(() => {
    interactionTimers.delete(interactionKey(sessionId, request.requestId));
    const current = scratchOf(sessionId).pendingInteraction;
    /*
      期间已经答过、或这条请求已经被服务端撤回（切到免审批模式、其它端先答了），
      什么都不做——此时再 respond cancel 会打在一个已经关闭的 rpcId 上。

      真正没处理过的那条也不在这里自动应答：runtime 会一直等着，
      用户处理其它任务之后再回来还能看到这张卡。只在控制台留一条线索。
    */
    if (!current || current.request.requestId !== request.requestId) return;
    log.warn('交互长时间未回答，保持等待', {
      sessionId,
      requestId: request.requestId,
    });
  }, INTERACTION_TIMEOUT_MS);
  interactionTimers.set(interactionKey(sessionId, request.requestId), timer);
}

function emit(stream = false): void {
  for (const listener of [...listeners]) listener(stream);
}

function toError(error: unknown): ChatError {
  if (error instanceof ApiError) {
    return { code: error.code, message: error.message };
  }
  const message =
    error instanceof Error && error.message ? error.message : 'unknown_error';
  return { code: 'unknown_error', message };
}

/**
 * 记下本轮结束的时刻。
 *
 * 只在「从运行中转为已结束」时调用。历史消息自带 endedAt 时界面优先用那个；
 * 这条是旧记录（没有 endedAt）与缓存重进时的兜底，保证时间不随渲染漂移。
 */
function markCompleted(at: number = Date.now()): void {
  state.completedAt = at;
  state.compaction = null;
}

function snapshot(): ChatSnapshot {
  return {
    messages: state.messages,
    toolCalls: state.toolCalls,
    deliveries: state.deliveries,
    modes: state.modes,
    title: state.title,
    status: state.status,
    loading: state.loading,
    phase: state.phase,
    linkReason: state.linkReason,
    sending: state.sending,
    queued: state.sessionId ? scratchOf(state.sessionId).queued : [],
    queuePaused: state.sessionId ? scratchOf(state.sessionId).queuePaused : false,
    pendingInteraction: state.pendingInteraction,
    plan: state.plan,
    tasks: state.tasks,
    cwd: state.cwd,
    branch: state.branch,
    git: state.git,
    projectId: state.projectId,
    projectName: state.projectName,
    isDefaultWorkspace: state.isDefaultWorkspace,
    syncing: state.syncing,
    usage: state.usage,
    compaction: state.compaction,
    completedAt: state.completedAt,
    updatedAt: state.updatedAt,
    modelId: state.modelId,
    configurationRevision: state.configurationRevision || null,
    loadingOlder: state.loadingOlder,
    fromCache: state.fromCache,
    hasOlder:
      state.olderCursor !== null ||
      Boolean(archivedOlder && archivedOlder.messages.length > 0),
    error: state.error,
  };
}

/** A new task must never render the previously bound task's messages or controls. */
function emptyChatSnapshot(): ChatSnapshot {
  return {
    phase: 'idle',
    linkReason: undefined,
    sending: false,
    queued: [],
    queuePaused: false,
    pendingInteraction: null,
    plan: [],
    tasks: [],
    cwd: null,
    branch: null,
    git: null,
    projectId: null,
    projectName: null,
    isDefaultWorkspace: false,
    syncing: false,
    usage: null,
    compaction: null,
    completedAt: null,
    updatedAt: null,
    modelId: null,
    configurationRevision: null,
    messages: [],
    toolCalls: {},
    deliveries: [],
    modes: null,
    title: null,
    status: 'idle',
    loading: true,
    loadingOlder: false,
    fromCache: false,
    hasOlder: false,
    error: null,
  };
}

/**
 * 被内存窗口裁掉的更早消息。
 *
 * loadOlder 先从这里补，补完才看网络游标；archiveNow 写盘时仍要带上它们，
 * 否则下次打开会从游标处直接跳过这一段历史。
 */
let archivedOlder: {
  messages: ChatMessage[];
  toolCalls: Record<string, ToolCallDetail>;
} | null = null;

function bindingMatches(machineId: string, sessionId: string): boolean {
  return state.machineId === machineId && state.sessionId === sessionId;
}

/** 把一段历史切成「上翻缓冲 + 当前内存窗口」。 */
export function splitArchivedWindow<T>(
  messages: readonly T[],
  limit: number = CHAT_MEMORY_WINDOW,
): { older: T[]; current: T[] } {
  const split = Math.max(0, messages.length - Math.max(0, limit));
  return {
    older: messages.slice(0, split),
    current: messages.slice(split),
  };
}

/** 只把最近 CHAT_MEMORY_WINDOW 条铺进 state，其余留在 archivedOlder。 */
function applyArchivedWindow(archived: ChatArchiveView): void {
  const { older, current } = splitArchivedWindow(
    archived.messages,
    CHAT_MEMORY_WINDOW,
  );
  archivedOlder =
    older.length > 0
      ? { messages: older, toolCalls: archived.toolCalls }
      : null;
  state.messages = current;
  state.deliveries = mergeDeliveries(state.deliveries, archived.deliveries);
  state.toolCalls = archived.toolCalls;
  state.olderCursor = archived.olderCursor;
  state.newerCursor = archived.newerCursor;
  state.completedAt = archived.completedAt ?? null;
  state.fromCache = true;
}

/**
 * 把当前会话的正文写进本机缓存。
 *
 * 每个会改变消息或工具详情的路径最后都调它一次：
 * 设备一掉线，这份缓存就是离线可读的那一份。
 * 游标一起存：下次打开用这份内容铺屏，再从这里往后拉增量。
 * 不 await：落盘失败不该影响正在进行的这一轮。
 */
function archiveNow(): void {
  const { machineId, sessionId } = state;
  if (!machineId || !sessionId) return;
  if (state.messages.length === 0) return;
  /*
    本地占位不进缓存：它还没被服务端确认（可能提交失败），
    写进去下次进会话会冒出一条根本没发出去的消息。
  */
  const confirmed = state.messages.filter(message => !message.pending);
  if (confirmed.length === 0) return;
  /*
    被内存窗口裁掉的更早消息仍要写回缓存，否则下次打开会从 olderCursor
    直接跳过这一段。mergeMessages 会按 id / 时间恢复顺序并去重。
  */
  const messages =
    archivedOlder && archivedOlder.messages.length > 0
      ? mergeMessages(archivedOlder.messages, confirmed)
      : confirmed;
  const toolCalls = archivedOlder
    ? { ...archivedOlder.toolCalls, ...state.toolCalls }
    : state.toolCalls;
  // scope = 服务器 + 用户 + 设备：只带 machineId 会让换账号后读到别人的任务
  saveArchivedChat(
    archiveScopeFor(machineId),
    sessionId,
    messages,
    toolCalls,
    {
      newerCursor: state.newerCursor,
      olderCursor: state.olderCursor,
      completedAt: state.completedAt ?? undefined,
      deliveries: state.deliveries,
    },
  ).catch(() => undefined);
}

/**
 * 进会话先铺缓存。
 *
 * 与 restoreFromArchive 的分工：这条路径**不假定离线**，只是把上次看到的内容
 * 立刻画出来，网络结果随后合并进去。所以它不动 loading/phase——
 * 「连接失败」的提示仍然由 openSession 的 catch 负责。
 *
 * 返回缓存本身，调用方据此判断能不能做增量（有没有游标、有多旧）。
 */
async function preloadFromArchive(
  machineId: string,
  sessionId: string,
): Promise<ChatArchiveView | null> {
  const archived = await loadArchivedChat(
    archiveScopeFor(machineId),
    sessionId,
  );
  if (!archived || !bindingMatches(machineId, sessionId)) return null;
  if (archived.messages.length === 0) return null;

  // 网络可能已经先回来了：内存里有内容就不要被旧缓存盖掉
  if (state.messages.length === 0) {
    applyArchivedWindow(archived);
    emit();
  }
  return archived;
}

/**
 * 离线进入会话：从本机缓存恢复正文。
 *
 * 只在这条会话还一条内容都没有时调用（预渲染没读到缓存、或第一次进）。
 * 不做任何协议请求，返回是否读到了内容。
 */
export async function restoreFromArchive(
  machineId: string,
  sessionId: string,
): Promise<boolean> {
  const archived = await loadArchivedChat(
    archiveScopeFor(machineId),
    sessionId,
  );
  if (!archived || !bindingMatches(machineId, sessionId)) return false;
  applyArchivedWindow(archived);
  state.phase = 'failed';
  state.error = null;
  state.loading = false;
  state.fromCache = true;
  emit();
  return true;
}

function bind(machineId: string, sessionId: string): void {
  if (bindingMatches(machineId, sessionId)) return;
  bindingRevision += 1;
  detailsRevision += 1;
  archivedOlder = null;
  state.machineId = machineId;
  state.sessionId = sessionId;
  state.messages = [];
  state.deliveries = [];
  state.toolCalls = {};
  state.modes = null;
  state.title = null;
  state.status = 'idle';
  state.loading = false;
  state.loadingOlder = false;
  state.olderCursor = null;
  state.newerCursor = null;
  state.error = null;
  state.fromCache = false;
  state.completedAt = null;
  state.updatedAt = null;
  state.plan = [];
  state.tasks = [];
  state.usage = null;
  state.compaction = null;
  state.cwd = null;
  state.branch = null;
  state.git = null;
  state.projectId = null;
  state.projectName = null;
  state.isDefaultWorkspace = false;
  state.syncing = false;
  /*
    模型与配置版本都必须跟着会话换。

    这两项以前没在这里清：从 A 进 B，B 会先显示 A 的模型名，
    而 `configurationRevision` 拿着 A 的版本去写 B，必然撞
    configuration_conflict（现在有 writeWithRevision 兜底，但仍多一次失败请求）。
    `openSession` 里的补读也只在「还没有值」时才写，不清就永远轮不到它。
  */
  state.modelId = null;
  state.configurationRevision = 0;
  state.resourceRevision = undefined;
  // 这个会话自己的发送/取消/待回答状态：切回来时原地恢复
  adoptScratch(sessionId);
  activeSessionId = sessionId;
  emit();
}

/** 一次历史加载的结果：整页 or 增量，两者的游标处理不同。 */
type HistoryLoad =
  | {
      kind: 'full';
      deliveries?: SessionDelivery[];
      messages: ChatMessage[];
      toolCalls: Record<string, ToolCallDetail>;
      olderCursor: string | null;
      newerCursor: string | null;
      details?: SessionDetails;
    }
  | {
      kind: 'incremental';
      deliveries?: SessionDelivery[];
      messages: ChatMessage[];
      toolCalls: Record<string, ToolCallDetail>;
      newerCursor: string | null;
      details?: SessionDetails;
    };

interface CatchUp {
  deliveries?: SessionDelivery[];
  messages: ChatMessage[];
  toolCalls: Record<string, ToolCallDetail>;
  /** 下次从这里继续；到最新时停在本次请求起点，重读的几条会被 id 去重 */
  newerCursor: string | null;
  /** 是否已经追到最新；false 表示断档太多，调用方应回退整页 */
  complete: boolean;
  details?: SessionDetails;
}

/**
 * 从游标往后追新消息。
 *
 * 一页装不下（缓存太旧、中间隔了几十轮）就继续翻，最多 CATCHUP_MAX_PAGES 页：
 * 再多了说明这段时间会话跑得很凶，整页重拉反而更快，也更不会拼出断档。
 *
 * 关于到最新时的游标：服务端在 `newerCursor === null` 时不告诉客户端末尾偏移，
 * 所以停在本次请求的起点。下次会重读这一页，重复的消息按 id 合并掉——
 * 多传几条，比拼错位置安全。
 */
async function catchUpFrom(
  runtime: SessionRuntime,
  sessionId: string,
  startCursor: string,
): Promise<CatchUp> {
  const messages: ChatMessage[] = [];
  const toolCalls: Record<string, ToolCallDetail> = {};
  let requestCursor = startCursor;
  let deliveries: SessionDelivery[] = [];
  let storedCursor: string | null = startCursor;
  let details: SessionDetails | undefined;

  for (let page = 0; page < CATCHUP_MAX_PAGES; page += 1) {
    const result = await runtime.service.newer(sessionId, requestCursor);
    messages.push(...result.messages);
    deliveries = mergeDeliveries(deliveries, result.deliveries);
    Object.assign(toolCalls, result.toolCalls);
    if (result.details) details = result.details;
    storedCursor = requestCursor;
    if (!result.newerCursor) {
      return {
        messages,
        toolCalls,
        newerCursor: storedCursor,
        complete: true,
        deliveries,
        details,
      };
    }
    requestCursor = result.newerCursor;
    storedCursor = result.newerCursor;
  }
  return { messages, toolCalls, newerCursor: storedCursor, complete: false };
}

/**
 * 取「当前已知位置之后」的内容。
 *
 * 有可用游标就走增量：长会话不必重传整个首页，返回的只有新消息。
 * 三种情况退回整页：
 * - 没有游标（第一次打开，或者缓存是旧格式）
 * - 缓存太旧（超过 INCREMENTAL_MAX_AGE_MS）：中间可能隔了几十轮，增量要翻很多页
 * - 游标被服务端拒了：服务端压缩过 checkpoint，generation 变了
 *
 * 整页永远是对的，只是慢一点；所以这些分支都不算错误。
 */
async function loadHistory(
  runtime: SessionRuntime,
  sessionId: string,
  options: { cached: ChatArchiveView | null; allowStale: boolean },
): Promise<HistoryLoad> {
  const cursor = state.newerCursor;
  const fresh =
    options.allowStale ||
    (options.cached !== null &&
      Date.now() - options.cached.savedAt <= INCREMENTAL_MAX_AGE_MS);

  if (cursor && fresh) {
    try {
      const revision = detailsRevision;
      const result = await catchUpFrom(runtime, sessionId, cursor);
      if (result.complete) {
        log.info('增量加载完成', { count: result.messages.length });
        return {
          kind: 'incremental',
          deliveries: result.deliveries,
          messages: result.messages,
          toolCalls: result.toolCalls,
          newerCursor: result.newerCursor,
          ...(revision === detailsRevision ? { details: result.details } : {}),
        };
      }
      log.info('增量超过页数上限，改为整页重拉');
    } catch (error) {
      // 游标过期（服务端压缩过 checkpoint）走这里；整页是可靠的兜底
      log.info('增量加载失败，改为整页重拉', describeError(error));
    }
  }

  const revision = detailsRevision;
  const page = await runtime.service.history(sessionId, CHAT_HISTORY_LIMIT);
  return {
    kind: 'full',
    deliveries: page.deliveries,
    messages: page.messages,
    toolCalls: page.toolCalls,
    olderCursor: page.olderCursor,
    newerCursor: page.newerCursor,
    ...(revision === detailsRevision ? { details: page.details } : {}),
  };
}

/** 把一次加载结果并进 state；增量不覆盖 olderCursor（它属于更早那一端）。 */
function applyHistory(load: HistoryLoad): void {
  state.deliveries = mergeDeliveries(state.deliveries, load.deliveries);
  if (load.details) applyStatusDetails(load.details);
  // 历史返回前可能已收到推送片段：合并而不是覆盖，避免丢掉刚到的内容
  state.messages =
    state.messages.length === 0
      ? load.messages
      : mergeMessages(state.messages, load.messages);
  // 增量页里的 toolCalls 更新，已有的（含推送来的）优先
  state.toolCalls = { ...load.toolCalls, ...state.toolCalls };
  if (load.kind === 'full') state.olderCursor = load.olderCursor;
  state.newerCursor = load.newerCursor;
  state.fromCache = false;
  archiveNow();
}

/**
 * 进入会话：先铺缓存，再拉增量（或首页）。
 *
 * load 需要 cwd，且 cwd 是执行设备上的路径。优先从会话列表缓存取；
 * 取不到就问一次 session/list，仍取不到就跳过 load 只拉历史。
 */
export async function openSession(
  runtime: SessionRuntime,
  sessionId: string,
  resolveCwd: () => Promise<string | null>,
): Promise<void> {
  if (!bindingMatches(runtime.machineId, sessionId)) return;
  // 同一会话复用同一次载入；换会话则重新发起，旧的那次由 bindingMatches 丢弃结果
  if (inflight && inflightKey === sessionId) return inflight;
  inflightKey = sessionId;

  state.loading = true;
  state.error = null;
  emit();

  inflight = (async () => {
    // 先把上次的内容铺出来：这一步不依赖网络，界面立刻有东西可看
    const cached = await preloadFromArchive(runtime.machineId, sessionId);
    if (!bindingMatches(runtime.machineId, sessionId)) return;

    await ensureConnected(runtime);
    const cwd = await resolveCwd().catch(() => null);
    if (bindingMatches(runtime.machineId, sessionId) && cwd) state.cwd = cwd;

    if (cwd) {
      // load 失败只影响模式展示，历史仍应可见
      try {
        const modes = await runtime.service.load(sessionId, cwd);
        if (bindingMatches(runtime.machineId, sessionId)) state.modes = modes;
      } catch {
        if (bindingMatches(runtime.machineId, sessionId)) state.modes = null;
      }
    }

    const load = await loadHistory(runtime, sessionId, {
      cached,
      allowStale: false,
    });
    if (!bindingMatches(runtime.machineId, sessionId)) return;
    applyHistory(load);
  })()
    .catch(async error => {
      if (!bindingMatches(runtime.machineId, sessionId)) return;
      /*
        打开会话要经过取票、建连、session/load 与历史读取，任何一步失败
        都只会变成界面上一句错误条。日志必须留下是哪条会话、什么码，
        否则「进不去任务」在生产环境无法定位。
      */
      logEvent('task.open.result', 'error', {
        scope: 'chat',
        task_id: sessionId,
        error,
      });
      /*
        网络这条路走不通（设备离线、连不上）时读本机缓存。
        已经有内容就不动它——那可能是断线前刚收到的推送。
      */
      if (state.messages.length === 0) {
        const restored = await restoreFromArchive(
          runtime.machineId,
          sessionId,
        ).catch(() => false);
        if (restored) {
          log.info('会话从本机缓存恢复', { sessionId });
          return;
        }
      }
      // 13.4：出错保留已有内容
      state.error = toError(error);
    })
    .finally(() => {
      state.loading = false;
      if (bindingMatches(runtime.machineId, sessionId)) emit();
    });

  const done = inflight;
  done
    .finally(() => {
      if (inflight === done) {
        inflight = null;
        inflightKey = null;
      }
    })
    .catch(() => undefined);
  return done;
}

/**
 * 补读会话当前生效的模型与配置版本。
 *
 * 为什么需要：`_monkeyai/session/state` 只在配置变化时才推。冷启动、
 * 重新打开老会话、或在电脑端切换过模型后回到手机，都收不到那条通知，
 * 输入框左边就一直写着「选择模型」。
 *
 * 两个用途：
 * - 模型名：进入会话、回到前台时各读一次，把界面填成真实值；
 * - 配置版本：补上之后，第一次切模型不用先撞一次 configuration_conflict。
 *
 * 只读、可失败：任何一项读不到就跳过，绝不影响会话打开。
 */
export async function refreshSessionActivity(
  runtime: SessionRuntime,
  sessionId: string,
): Promise<void> {
  if (!runtime.service.activity) return;
  const revision = detailsRevision;
  const binding = bindingRevision;
  const activity = await runtime.service.activity(sessionId).catch(() => null);
  if (
    !activity ||
    binding !== bindingRevision ||
    !bindingMatches(runtime.machineId, sessionId)
  )
    return;

  let changed = false;
  if (activity.details) {
    applyLocationDetails(activity.details);
    changed = true;
  }
  if (activity.details && revision === detailsRevision) {
    applyStatusDetails(activity.details);
    changed = true;
  }
  if (activity.cwd !== undefined && activity.cwd !== state.cwd) {
    state.cwd = activity.cwd;
    changed = true;
  }
  if (activity.branch !== undefined && activity.branch !== state.branch) {
    state.branch = activity.branch;
    changed = true;
  }
  if (activity.git !== undefined && activity.git !== state.git) {
    state.git = activity.git;
    changed = true;
  }
  /*
    正在切模型时不要覆盖：这次 RPC 可能比我们的读请求先发出、后返回，
    此时读到的还是旧模型，写进去会让用户看到自己刚选的模型又被弹回去。
    见 selectModel 里的 modelWriting 标记。
  */
  if (activity.modelId && activity.modelId !== state.modelId && !modelWriting) {
    state.modelId = activity.modelId;
    changed = true;
  }
  if (
    activity.configurationRevision !== null &&
    activity.configurationRevision !== state.configurationRevision
  ) {
    state.configurationRevision = activity.configurationRevision;
    changed = true;
  }
  if (changed) emit();
}

/**
 * 回查一次本会话在设备上的状态与标题。
 *
 * 直接用 `session/list` 找自己那条：它比 `/read/session` 轻得多
 * （后者会读历史正文），而且返回里就带 status 与 title。
 */
export async function refreshSessionStatus(
  runtime: SessionRuntime,
  sessionId: string,
): Promise<void> {
  try {
    const sessions = await runtime.service.list();
    if (!bindingMatches(runtime.machineId, sessionId)) return;
    const found = sessions.find(item => item.sessionId === sessionId);
    if (!found) return;

    let changed = false;
    const projectId = found.projectId ?? null;
    if (
      projectId !== state.projectId ||
      found.isDefaultWorkspace !== state.isDefaultWorkspace
    ) {
      if (projectId !== state.projectId) state.projectName = null;
      state.projectId = projectId;
      state.isDefaultWorkspace = found.isDefaultWorkspace;
      changed = true;
    }
    const nextUpdatedAt = Date.parse(found.updatedAt);
    if (Number.isFinite(nextUpdatedAt) && nextUpdatedAt !== state.updatedAt) {
      state.updatedAt = nextUpdatedAt;
      changed = true;
    }
    const nextStatus = normalizeChatStatus(found.status);
    if (nextStatus !== state.status) {
      // 从「运行中」落到一个结束态：这就是本轮完成的时刻
      if (state.status === 'running' && nextStatus !== 'running')
        markCompleted();
      state.status = nextStatus;
      if (nextStatus !== 'running') state.compaction = null;
      patchSessionSummary(sessionId, { status: nextStatus });
      changed = true;
    }
    const nextTitle = found.title?.trim();
    if (nextTitle && nextTitle !== state.title) {
      state.title = nextTitle;
      patchSessionSummary(sessionId, { title: nextTitle });
      changed = true;
    }
    if (changed) emit();
    // Older runtimes omit projectName from workspace; explicit projectId still resolves its real name.
    if (projectId && !state.projectName) {
      const projects = await listProjects(runtime.client).catch(() => null);
      if (
        !bindingMatches(runtime.machineId, sessionId) ||
        state.projectId !== projectId
      )
        return;
      const name = projects?.find(project => project.id === projectId)?.name;
      if (name) {
        state.projectName = name;
        emit();
      }
    }
  } catch (error) {
    // 回查失败不该打扰用户：连接本身还有独立的断线提示
    log.info('状态回查失败', describeError(error));
    logEvent('task.state.refresh', 'info', {
      scope: 'chat',
      task_id: sessionId,
      error,
    });
  }
}

/** 上拉加载更早一页；没有游标或正在加载时直接返回。 */
export function loadOlder(): Promise<void> {
  const runtime = active;
  const sessionId = activeSessionId;
  if (!sessionId) return Promise.resolve();
  /*
    先吃被内存窗口裁掉的缓存：不访问网络，也不会跳过这一段历史。
    缓存和网络游标可以同时存在；缓存吃完后再走 cursor。
  */
  if (archivedOlder && archivedOlder.messages.length > 0) {
    const take = Math.min(CHAT_HISTORY_LIMIT, archivedOlder.messages.length);
    const page = archivedOlder.messages.slice(-take);
    archivedOlder.messages = archivedOlder.messages.slice(0, -take);
    state.messages = mergeMessages(page, state.messages);
    state.toolCalls = { ...archivedOlder.toolCalls, ...state.toolCalls };
    if (archivedOlder.messages.length === 0) archivedOlder = null;
    emit();
    return Promise.resolve();
  }
  if (!runtime) return Promise.resolve();
  if (olderInflight) return olderInflight;
  const cursor = state.olderCursor;
  if (!cursor) return Promise.resolve();

  state.loadingOlder = true;
  emit();

  olderInflight = (async () => {
    const page = await runtime.service.older(sessionId, cursor);
    if (!bindingMatches(runtime.machineId, sessionId)) return;
    // A historical page may overlap the loaded edge. Preserve mounted message
    // objects and any live updates that arrived while the older request was pending.
    state.messages = mergeMessages(page.messages, state.messages);
    state.deliveries = mergeDeliveries(state.deliveries, page.deliveries);
    state.toolCalls = { ...page.toolCalls, ...state.toolCalls };
    state.olderCursor = page.olderCursor;
    archiveNow();
  })()
    .catch(error => {
      if (bindingMatches(runtime.machineId, sessionId)) {
        logEvent('task.history.more', 'warn', {
          scope: 'chat',
          task_id: sessionId,
          error,
        });
        state.error = toError(error);
      }
    })
    .finally(() => {
      if (bindingMatches(runtime.machineId, sessionId)) {
        state.loadingOlder = false;
        emit();
      }
    });

  const done = olderInflight;
  done
    .finally(() => {
      if (olderInflight === done) olderInflight = null;
    })
    .catch(() => undefined);
  return done;
}

/**
 * history_changed：把新消息补进来，已加载的内容不丢。
 *
 * 内存里的游标一定是刚拿到的（不像磁盘缓存可能是几天前的），
 * 所以这里直接用增量：桌面端刚写入一轮时通常只回来一两条，
 * 没必要为了它重传 30 条。
 */
async function refreshHistory(
  runtime: SessionRuntime,
  sessionId: string,
): Promise<void> {
  try {
    const load = await loadHistory(runtime, sessionId, {
      cached: null,
      allowStale: true,
    });
    if (!bindingMatches(runtime.machineId, sessionId)) return;
    // 增量：已有内容全部保留；整页：用 merge 保住上翻出来的更早消息
    state.messages = mergeMessages(state.messages, load.messages);
    state.deliveries = mergeDeliveries(state.deliveries, load.deliveries);
    state.toolCalls = { ...state.toolCalls, ...load.toolCalls };
    // 已有更早游标时保留更早的，首页游标只用于首次
    if (load.kind === 'full') {
      if (state.olderCursor === null) state.olderCursor = load.olderCursor;
    }
    state.newerCursor = load.newerCursor;
    archiveNow();
    emit();
  } catch (error) {
    if (bindingMatches(runtime.machineId, sessionId)) {
      // 历史补拉失败只挂错误条，很容易被忽略；留一条带会话的日志
      logEvent('task.history.result', 'warn', {
        scope: 'chat',
        task_id: sessionId,
        mode: 'incremental',
        error,
      });
      state.error = toError(error);
      emit();
    }
  }
}

function sessionIdOf(params: unknown): string | null {
  const record = asRecord(params);
  return typeof record?.sessionId === 'string' ? record.sessionId : null;
}

/** 挂载期间订阅全部会话相关通知；返回退订函数。 */
/**
 * 每条运行时只挂一个交互桥，跟着连接活，不跟着页面活。
 *
 * 以前桥是随 useChat 挂载/卸载的：从对话页退回列表页就把订阅摘了，而连接
 * 还在（列表页持有 runtime）。这期间到达的审批没人接，ACP 层以前会直接回
 * cancelled——等于"切出去一会儿"就替用户拒了一步。
 *
 * 现在桥挂在 runtime 上（WeakMap 以 runtime 为键，连接回收后自然失效），
 * 页面切来切去不影响它。ACP 层也改成先压住、等桥起来再派发。
 */
let bridges = new WeakMap<
  SessionRuntime,
  { bridge: InteractionBridge; stopCancellations: () => void }
>();

function ensureInteractionBridge(runtime: SessionRuntime): void {
  if (bridges.has(runtime)) return;
  const client = runtime.client;
  /*
    审批与提问：服务端发起的是请求，必须应答，否则整轮挂死。

    不按当前会话过滤：用户可能正看在别的任务上，这时把 A 的审批直接
    cancelled 等于替用户拒了。改为按会话记下来，切回 A 时再弹出来问。
  */
  const bridge = new InteractionBridge({
    client,
    accept: () => true,
    /*
      正文按引用再读一次。

      服务端发 `_monkeyai/session/interaction/request` 时只带引用，
      questions / options 在 /read/interaction 里——不读就只剩一个空请求，
      界面上表现为工具调用一直「运行中」（AskUserQuestion 就是这样）。
    */
    loadBody: async ref => {
      if (!runtime.service.interaction) {
        throw new Error(t('vx.interactionBodyUnsupported'));
      }
      return runtime.service.interaction({
        sessionId: ref.sessionId,
        requestId: ref.requestId,
        interactionVersion: ref.interactionVersion,
        deliveryId: ref.deliveryId,
        kind: ref.kind,
      });
    },
    onRequest: event => {
      const owner = event.value.sessionId;
      interactionMachines.set(owner, runtime.machineId);
      log.info('待回答的交互', { kind: event.kind, owner });
      setScopedPending(
        owner,
        event.kind === 'permission'
          ? { kind: 'permission', request: event.value }
          : { kind: 'question', request: event.value },
      );
      armInteractionTimeout(client, owner, event.value);
      emit();
    },
  });
  /*
    请求已在别处结束：另一台设备先答了、切到免审批模式、引擎撤回。

    运行时只把这条通知发给观察者（`notifyRequestClosed` → approvalTargets），
    所以能收到就说明本端确实还挂着这张卡。不处理它，卡片会一直留在界面上——
    用户点下去只会拿到 already_resolved。

    挂在桥这一层而不是页面上：待决状态本来就按会话存在 scratch 里，
    用户切到别的任务时那条也还挂着，按当前会话过滤会漏掉它。

    匹配规则与桌面端一致：给了 interactionVersion 就按版本对，否则按
    requestId；审批还要兼容 toolCallId（标准方法不带 _meta 时只有它）。
  */
  const stopCancellations = client.on(
    '_monkeyai/session/request_cancelled',
    (_method, params) => {
      const raw = asRecord(params);
      const owner = sessionIdOf(params);
      if (!raw || !owner) return;
      const current = scratchOf(owner).pendingInteraction;
      if (!current) return;
      const request = current.request;
      const requestId = raw.requestId;
      const version = raw.interactionVersion;
      const toolCallId = raw.toolCallId;
      const sameVersion =
        typeof version !== 'string' ||
        !version ||
        request.interactionVersion === version;
      if (!sameVersion) return;
      const matchesRequest =
        typeof requestId !== 'string' ||
        !requestId ||
        request.requestId === requestId;
      const matchesToolCall =
        current.kind === 'permission' &&
        typeof toolCallId === 'string' &&
        current.request.toolCall.toolCallId === toolCallId;
      if (!matchesRequest && !matchesToolCall) return;
      log.info('交互已在别处结束', {
        sessionId: owner,
        requestId: request.requestId,
        reason: raw.reason,
      });
      clearInteractionTimer(owner, request.requestId);
      setScopedPending(owner, null);
      emit();
    },
  );
  bridge.start();
  bridges.set(runtime, { bridge, stopCancellations });
}

/*
  登记到 bridge-registry：列表页拿到运行时也会建桥。
  sessions.ts 不能直接 import 本模块（会形成循环），所以走这层注入。
*/
setBridgeFactory(ensureInteractionBridge);

function subscribe(runtime: SessionRuntime, sessionId: string): () => void {
  const client = runtime.client;
  const unsubscribers: (() => void)[] = [];

  // 交互桥是连接级的：同一设备的多个会话共用，只在页面卸载时不摘
  ensureInteractionBridge(runtime);

  /** 只处理当前会话的通知；其他会话（例如列表页同时开着）一律忽略。 */
  const scoped = (
    handler: (params: Record<string, unknown>) => void,
  ): ((_method: string, params: unknown) => void) => {
    return (_method: string, params: unknown) => {
      const raw = asRecord(params);
      if (!raw) return;
      const owner = sessionIdOf(params);
      // 缺 sessionId 的通知无法归属，按当前会话处理；有则必须匹配
      if (owner !== null && owner !== sessionId) return;
      handler(raw);
    };
  };

  unsubscribers.push(
    client.on('_monkeyai/session/delivery', scoped(params => {
      if (params.sessionId !== sessionId || !bindingMatches(runtime.machineId, sessionId)) return;
      const incoming = normalizeDeliveries([params.delivery]);
      if (!incoming.length) return;
      state.deliveries = mergeDeliveries(state.deliveries, incoming);
      archiveNow();
      emit();
    })),
    client.on(
      'session/update',
      scoped(params => {
        // 标准形状是 params.update；也兼容把 update 字段平铺进 params 的写法
        const update = params.update ?? params;
        log.info('通知 session/update', {
          kind: (update as { sessionUpdate?: string })?.sessionUpdate,
        });
        const updateRecord = asRecord(update);
        // 定位信息可能在外层，也可能挂在 update 的 _meta 上
        const updateMeta = asRecord(updateRecord?._meta);
        const queueMessageId =
          typeof params.queueMessageId === 'string'
            ? params.queueMessageId
            : typeof updateMeta?.queueMessageId === 'string'
            ? updateMeta.queueMessageId
            : undefined;
        if (
          (update as { sessionUpdate?: string })?.sessionUpdate ===
          'user_message_chunk'
        ) {
          // 排队的某一条开始跑了：撤掉输入框上方的占位
          const chunk = textFromContent(
            (update as { content?: unknown }).content,
          );
          if (consumeQueuedChunk(sessionId, chunk, queueMessageId)) emit();
        }
        const messageId =
          typeof params.messageId === 'string'
            ? params.messageId
            : typeof updateMeta?.messageId === 'string'
            ? updateMeta.messageId
            : undefined;
        const result = applySessionUpdate(
          state.messages,
          state.toolCalls,
          update,
          { queueMessageId, messageId },
        );
        state.messages = result.messages;
        state.toolCalls = result.toolCalls;
        const updateKind = asRecord(update)?.sessionUpdate;
        if (
          result.turnEnded ||
          updateKind === 'agent_message_chunk' ||
          updateKind === 'tool_call'
        )
          state.compaction = null;
        if (result.plan) {
          detailsRevision += 1;
          log.info('任务清单已更新', { count: result.plan.length });
          state.plan = result.plan;
        }
        if (result.usage) {
          detailsRevision += 1;
          state.usage = { ...state.usage, ...result.usage };
        }
        if (result.compaction) {
          log.info('上下文精简状态已更新', result.compaction);
          state.compaction =
            result.compaction.status === 'in_progress'
              ? result.compaction
              : null;
        }
        if (result.currentModeId && state.modes) {
          state.modes = { ...state.modes, currentModeId: result.currentModeId };
        }
        if (result.sessionInfo) {
          if (result.sessionInfo.title) state.title = result.sessionInfo.title;
          if (result.sessionInfo.status)
            state.status = result.sessionInfo.status;
        }
        emit(
          !result.turnEnded &&
            (updateKind === 'agent_message_chunk' ||
              updateKind === 'agent_thought_chunk' ||
              updateKind === 'tool_call_update'),
        );
      }),
    ),
  );

  unsubscribers.push(
    client.on(
      '_monkeyai/session/tool_summary',
      scoped(params => {
        // Unlike legacy ACP deltas this notification always supplies its owner.
        if (
          params.sessionId !== sessionId ||
          !bindingMatches(runtime.machineId, sessionId)
        )
          return;
        const next = applyToolSummary(state.toolCalls, params);
        if (next !== state.toolCalls) {
          state.toolCalls = next;
          emit();
        }
      }),
    ),
  );

  // 整条消息快照：以服务端为准替换，合并时同 id 后到覆盖
  unsubscribers.push(
    client.on(
      '_monkeyai/session/message',
      scoped(params => {
        log.info('通知 session/message');
        // 标准形状是 params.message；兼容整条消息平铺在 params 里的写法
        const incoming = normalizeMessage(
          params.message ?? (params.role ? params : undefined),
          'snapshot',
        );
        if (!incoming) return;
        /*
          快照路径（协商 messageSnapshots）会整条给消息：命中本地占位就替换它，
          否则同一条用户消息会以两个 id 各出现一次。
        */
        const claimIndex = incoming.queueMessageId
          ? state.messages.findIndex(
              message =>
                message.role === 'user' &&
                message.pending === true &&
                message.queueMessageId === incoming.queueMessageId,
            )
          : -1;
        if (claimIndex !== -1) {
          const next = [...state.messages];
          next[claimIndex] = { ...incoming, pending: false };
          state.messages = next;
        } else {
          state.messages = mergeMessages(state.messages, [incoming]);
        }
        emit();
      }),
    ),
  );

  // 会话状态：标题、运行状态；文档说通知只带增量字段
  unsubscribers.push(
    client.on(
      '_monkeyai/session/state',
      scoped(params => {
        log.info('通知 session/state');
        // 通知只带增量字段，且可能把状态塞在 session / state 子对象里，两处都认
        const nested = asRecord(params.session) ?? asRecord(params.state) ?? {};
        const details = normalizeSessionDetails({
          ...nested,
          ...params,
          state: undefined,
          session: undefined,
        });
        if (Object.keys(details).length) {
          detailsRevision += 1;
          applyStatusDetails(details);
        }
        /*
          队列：本机连接直接收到完整快照；协商 queueHTTP 的远程连接只收到
          `queueChanged: true`，正文得自己再 get 一次。
          不做这一步，电脑端排的消息、轮次结束自动发走的条目都不会反映到界面。
        */
        const queueEnvelope =
          params.queue !== undefined || nested.queue !== undefined
            ? {
                queue: params.queue ?? nested.queue,
                eventSeq: params.eventSeq ?? nested.eventSeq,
              }
            : null;
        const queueSnapshot = queueEnvelope
          ? normalizeQueueSnapshot(queueEnvelope)
          : null;
        if (queueSnapshot) {
          applyQueueSnapshot(sessionId, queueSnapshot);
        } else if (
          params.queueChanged === true ||
          nested.queueChanged === true
        ) {
          refreshQueue(runtime, sessionId).catch(() => undefined);
        }
        if (
          Array.isArray(params.stateDeferred) &&
          params.stateDeferred.some(
            field => field === 'tasks' || field === 'plan',
          )
        ) {
          refreshSessionActivity(runtime, sessionId).catch(() => undefined);
        }
        /*
          待决交互由 runtime 折成摘要里的一个字段。它覆盖了"这一端还没订阅、
          但别处确实在等"的情况：客户端自己的 pendingInteraction 只在收到
          请求后才有，冷启动时是空的。
        */
        // 显式 null 表示「不再等」，不能用 ?? 回退——否则清除永远落空
        const pending = Object.hasOwn(params, 'pendingInteraction')
          ? params.pendingInteraction
          : nested.pendingInteraction;
        if (pending === 'permission' || pending === 'question') {
          patchSessionSummary(sessionId, { pendingInteraction: pending });
        } else if (pending === null) {
          patchSessionSummary(sessionId, { pendingInteraction: undefined });
        }
        /*
          executionId 在 `state.executionId` 里（runtime 侧 writeState 把增量放进
          state 子对象）。只读顶层 `params.executionId` 会永远是 undefined，
          于是取消时带不出标识——远程访问要求「operationId + executionId」，
          服务端直接回 Invalid params（missing_execution_id），
          用户看到的就是「点停止没反应」。

          但通知只带**变化的字段**：标题、用量、队列这些通知里没有 executionId。
          无条件写 null 会把刚拿到的标识抹掉，点停止立刻又回到「拿不到执行标识」。
          所以只在通知真的提到它时才更新；显式 null 才算「这一轮结束了」。
        */
        if (
          Object.hasOwn(params, 'executionId') ||
          Object.hasOwn(nested, 'executionId')
        ) {
          const execId = params.executionId ?? nested.executionId;
          setExecutionId(
            sessionId,
            typeof execId === 'string' && execId ? execId : null,
          );
        }
        const status = params.status ?? nested.status;
        if (typeof status === 'string') {
          const next = normalizeChatStatus(status);
          // 通知里的「运行中 → 结束」是最权威的完成时刻，优先于轮询推断
          if (state.status === 'running' && next !== 'running') markCompleted();
          state.status = next;
          if (next !== 'running') state.compaction = null;
          patchSessionSummary(sessionId, { status: next });
        }
        const title = params.title ?? nested.title;
        if (typeof title === 'string') {
          state.title = title;
          const source = params.titleSource ?? nested.titleSource;
          patchSessionSummary(sessionId, {
            title,
            ...(typeof source === 'string' ? { titleSource: source } : {}),
          });
        }
        // 模型可能在切换后通过状态通知回来；rev 用于下一次条件写入
        const model = params.model ?? nested.model;
        if (typeof model === 'string' && model) state.modelId = model;
        const revision =
          params.configurationRevision ?? nested.configurationRevision;
        if (
          typeof revision === 'number' &&
          Number.isSafeInteger(revision) &&
          revision >= 0
        ) {
          state.configurationRevision = revision;
        }
        /*
          轮次结束时 runtime 补发每条助手消息的起止时间：没有正文，
          只按 id 合并到已有消息上。旧服务端不发时保持原样，不伪造用时。
        */
        const timings = normalizeMessageTimings(
          params.messageTimings ?? nested.messageTimings,
        );
        if (timings.length) {
          let next = state.messages;
          for (const timing of timings) {
            const index = next.findIndex(message => message.id === timing.id);
            if (index < 0) continue;
            const current = next[index]!;
            if (
              current.startedAt === timing.startedAt &&
              current.endedAt === timing.endedAt
            ) {
              continue;
            }
            if (next === state.messages) next = [...next];
            next[index] = {
              ...current,
              startedAt: timing.startedAt,
              endedAt: timing.endedAt,
            };
          }
          state.messages = next;
        }
        emit();
      }),
    ),
  );

  // 历史变更：桌面端可能刚写入一轮，重新拉首页
  unsubscribers.push(
    client.on(
      '_monkeyai/session/history_changed',
      scoped(() => {
        refreshHistory(runtime, sessionId).catch(() => undefined);
      }),
    ),
  );

  // 资源变更：本阶段只记录日志，不渲染（M6 再设计资源面板）
  unsubscribers.push(
    client.on(
      '_monkeyai/session/resources/changed',
      scoped(params => {
        state.resourceRevision = params.configurationRevision;
        const revision = params.configurationRevision;
        if (
          typeof revision === 'number' &&
          Number.isSafeInteger(revision) &&
          revision >= 0
        ) {
          state.configurationRevision = revision;
        }
      }),
    ),
  );

  return () => {
    for (const off of unsubscribers) off();
  };
}

/** 通知里的状态字符串可能是 ACP 的其他取值，未知值按 idle 处理。 */
/**
 * 一轮结束时 `stopReason` 对应的会话状态。
 *
 * 此前 prompt 结束后从不清 status，标题栏会一直停在「运行中」，
 * 直到服务端再推一条 `_monkeyai/session/state`——而那条通知在一轮
 * 正常结束时并不会来。用户看到的就是「早就说完了还显示运行中」。
 */
export function statusAfterPrompt(stopReason: string): SessionStatus {
  switch (stopReason) {
    case 'cancelled':
    case 'canceled':
      return 'interrupted';
    case 'error':
    case 'refusal':
      return 'error';
    default:
      // end_turn / max_tokens 等：这一轮结束了，会话回到可继续的状态
      return 'idle';
  }
}

/**
 * 对话页的会话状态归一。
 *
 * 与 src/session/normalize.ts 同一条规则：未知状态回落 `created`，
 * 不冒充 `idle`（界面把 idle 说成「已完成」）。
 */
function normalizeChatStatus(value: string): SessionStatus {
  switch (value) {
    case 'created':
    case 'running':
    case 'idle':
    case 'interrupted':
    case 'error':
      return value;
    default:
      return 'created';
  }
}

/**
 * 单会话钩子。
 *
 * @param machineId 设备
 * @param sessionId 会话
 * @param cwd 会话工作目录（会话列表里拿到的，执行设备路径）；不传则运行时问列表
 */
export function useChat(
  machineId: string,
  sessionId: string,
  cwd?: string,
): ChatSnapshot & {
  retry: () => Promise<void>;
  loadOlder: () => Promise<void>;
  send: (
    text: string,
    attachments?: { uploadId: string; name: string }[],
  ) => Promise<void>;
  /** 把一个本机文件上传成会话附件；对话页选择后立即调用 */
  uploadAttachment: (
    file: PickedFile,
    onProgress?: (progress: number) => void,
  ) => Promise<UploadedAttachment>;
  /** 撤销一条还没发出的排队消息（T23） */
  removeQueued: (id: string) => Promise<void>;
  /** 把一条排队消息上移 / 下移一位 */
  moveQueued: (id: string, direction: 'up' | 'down') => Promise<void>;
  /** 立即发送某一条，不等前面的（插队） */
  sendQueuedNow: (id: string) => Promise<void>;
  /**
   * 把远端附件换成一个可渲染的地址；拿不到时返回 null。
   *
   * 远端 file part 只有 fileRef（设备上的路径），手机上不存在那个文件。
   */
  resolveFileLink: (ref: DeviceFileRef) => Promise<FileTarget | null>;
  cancel: () => Promise<void>;
  answerPermission: (optionId: string) => Promise<void>;
  answerQuestion: (
    answers: { header: string; question: string; selected: string[] }[],
  ) => Promise<void>;
  /** 放弃待回答的审批/提问（按返回键或点遮罩） */
  dismissInteraction: () => Promise<void>;
  /** 可选模型列表；未拉取时为空 */
  models: ModelOption[];
  /** 正在拉模型目录 */
  loadingModels: boolean;
  /** 拉一次模型目录（下拉框打开时调用） */
  /** 拉设备侧模型目录；返回是否成功（失败时调用方可以重试） */
  loadModels: () => Promise<boolean>;
  /** 切换当前会话的模型 */
  selectModel: (modelId: string) => Promise<void>;
  /** 切换当前会话的权限模式 */
  selectMode: (modeId: string) => Promise<void>;
  /** 直接切会话的思考强度；写回与换模型同一条路径 */
  selectThinking: (
    thinking: { enabled: boolean; effort?: string } | null,
  ) => Promise<void>;
} {
  const [observed, setObserved] = useState(() => ({
    machineId,
    sessionId,
    value: bindingMatches(machineId, sessionId)
      ? snapshot()
      : emptyChatSnapshot(),
  }));
  const current =
    observed.machineId === machineId && observed.sessionId === sessionId
      ? observed.value
      : emptyChatSnapshot();
  const cwdRef = useRef<string | undefined>(cwd);
  cwdRef.current = cwd;

  useEffect(() => {
    bind(machineId, sessionId);
    const runtime = acquireRuntime(machineId);
    active = runtime;
    const unsubscribe = subscribe(runtime, sessionId);

    // Protocol state is updated synchronously. Only visual stream snapshots are
    // coalesced; completion, errors, permissions and navigation publish immediately.
    let lastSnapshot: ChatSnapshot | undefined;
    const publisher = createFramePublisher<ChatSnapshot>(value => {
      if (bindingMatches(machineId, sessionId))
        setObserved({ machineId, sessionId, value });
    });
    const listener = (stream = false) => {
      if (!bindingMatches(machineId, sessionId)) return;
      const value = snapshot();
      const keys = Object.keys(value) as (keyof ChatSnapshot)[];
      if (lastSnapshot && keys.every(key => value[key] === lastSnapshot?.[key]))
        return;
      lastSnapshot = value;
      publisher.publish(value, !stream);
    };
    listeners.add(listener);
    listener();

    const resolveCwd = async (): Promise<string | null> => {
      if (cwdRef.current) return cwdRef.current;
      const sessions = await runtime.service.list();
      const found = sessions.find(item => item.sessionId === sessionId);
      return found?.cwd ?? null;
    };

    /*
      载入历史之后回查一次真实状态。

      bind() 会把状态重置成 idle，而列表页带过来的状态可能是几分钟前的；
      不回查，一个正在电脑上跑的任务进页面就会被读成「已完成」，
      标题栏的「已完成于 X 分钟前」也就跟着说了假话。
      只查一次：之后的轮询仍按原策略，只在 running 时才问。
    */
    openSession(runtime, sessionId, resolveCwd)
      .then(() =>
        // 队列是服务端的：进会话先读一次，才不会漏掉电脑端排的、上次没发完的
        Promise.allSettled([
          refreshSessionStatus(runtime, sessionId),
          refreshQueue(runtime, sessionId),
        ]),
      )
      .catch(() => undefined);

    /*
      模型名与配置版本独立补一次（不受 openSession 的去重影响）。

      状态通知只在配置变化时推，冷启动重开老会话拿不到；
      在这里读一次，输入框左边就不会一直写着「选择模型」。
    */
    refreshSessionActivity(runtime, sessionId).catch(() => undefined);

    // 连接阶段不产生事件，必须轮询才能让界面及时显示「正在重连」。
    // 1 秒一次，只读一个内存字段，开销可忽略。
    const syncPhase = () => {
      const phase = runtime.client.phase();
      // 原因码要跟着阶段一起取：只在失败时才有值，连上后由 client 清空
      const reason =
        phase === 'failed' || phase === 'reconnecting'
          ? runtime.client.reason()
          : undefined;
      if (state.phase === phase && state.linkReason === reason) return;
      log.info('连接阶段变化', { from: state.phase, to: phase, reason });
      // 连接阶段不产生事件，这是唯一能记录迁移的地方；already 判重在上面
      logEvent('link.phase.change', 'info', {
        scope: 'chat',
        task_id: sessionId,
        from: state.phase,
        to: phase,
        reason,
      });
      state.phase = phase;
      state.linkReason = reason;
      emit();
      // 从断线恢复时补一次历史，断线期间的消息不会推过来
      if (phase === 'ready') {
        openSession(
          runtime,
          sessionId,
          async () => cwdRef.current ?? null,
        ).catch(() => undefined);
        refreshSessionActivity(runtime, sessionId).catch(() => undefined);
        // 断线期间的队列变化没有通知，重连后补一次
        refreshQueue(runtime, sessionId).catch(() => undefined);
      }
    };
    syncPhase();
    const phaseTimer = setInterval(syncPhase, 1_000);

    /*
      回到前台补一次。

      后台期间连接可能断过、会话也可能在电脑那头跑完了，
      但 `_meta` 通知在后台收不到（系统会挂起 JS）。
      回来时重拉一次历史与状态，标题栏才不会停在「运行中」。
    */
    const statusTimer = setInterval(() => {
      // 只有「运行中」才有会变的状态；空闲/已完成不必打扰设备
      if (
        state.status !== 'running' &&
        !state.tasks.some(task => task.status === 'running')
      )
        return;
      refreshSessionStatus(runtime, sessionId).catch(() => undefined);
      refreshSessionActivity(runtime, sessionId).catch(() => undefined);
      // 队列通知可能丢：运行中本来就每 15 秒问一次状态，顺带把队列也对齐
      refreshQueue(runtime, sessionId).catch(() => undefined);
    }, CHAT_STATUS_POLL_MS);

    const appState = AppState.addEventListener('change', next => {
      if (!bindingMatches(machineId, sessionId)) return;
      if (next !== 'active') {
        state.syncing = true;
        emit();
        return;
      }
      const binding = bindingRevision;
      state.syncing = true;
      emit();
      // 后台或系统选择器返回：跳过重连退避，立即恢复连接；上传也会等它就绪。
      ensureConnected(runtime, { force: true }).catch(() => undefined);
      Promise.allSettled([
        openSession(
          runtime,
          sessionId,
          async () => cwdRef.current ?? null,
        ).then(() => refreshSessionStatus(runtime, sessionId)),
        refreshSessionActivity(runtime, sessionId),
        // 后台期间排进队列的消息在这条连接上没有通知，回来补一次
        refreshQueue(runtime, sessionId),
      ]).finally(() => {
        if (
          binding !== bindingRevision ||
          !bindingMatches(machineId, sessionId)
        )
          return;
        state.syncing = false;
        emit();
      });
    });

    return () => {
      appState.remove();
      clearInterval(statusTimer);
      clearInterval(phaseTimer);
      unsubscribe();
      listeners.delete(listener);
      publisher.cancel();
      if (listeners.size === 0) active = null;
      releaseRuntime(machineId);
    };
  }, [machineId, sessionId]);

  const retry = useCallback(async () => {
    const runtime = active;
    if (!runtime) return;
    await openSession(runtime, sessionId, async () => cwdRef.current ?? null);
    await refreshQueue(runtime, sessionId).catch(() => undefined);
  }, [sessionId]);

  /**
   * 发一条消息。
   *
   * 长请求：等整轮结束才 resolve。期间 session/update 持续推流式内容，
   * 界面靠通知渲染，不依赖这个 Promise 的进度。
   *
   * 带附件时改走队列：远程 `session/prompt` 不接受 file: 链接，
   * 附件必须先上传成槽位再用 uploadId 引用。队列受理即返回，
   * 本轮状态由通知与轮询推进，不等整轮结束。
   */
  const send = useCallback(
    async (
      text: string,
      attachments?: { uploadId: string; name: string }[],
    ): Promise<void> => {
      const runtime = active;
      const body = text.trim();
      if (!runtime || !body) return;

      /*
        本轮还在跑：不打断它，排进队列（T23）。

        队列由服务端持有，本轮结束后按顺序自动发出，所以这里不需要自己记住
        「下一轮发什么」；本地只留一条占位，用于显示与撤销。
        附件同样走这条路径：prompt 不接受 file: 链接。
      */
      const scratchItem = scratchOf(sessionId);
      const running = scratchItem.sending || state.status === 'running';
      if (running) {
        const id = uuidV4();
        scratchItem.queued = [
          ...scratchItem.queued,
          {
            id,
            text: body,
            at: Date.now(),
            attachments: (attachments ?? []).map(item => item.name),
          },
        ];
        // 请求在途期间别让路上的快照把这条顶掉
        scratchItem.queuePending.add(id);
        state.error = null;
        emit();
        const queuedAt = Date.now();
        try {
          await runtime.writer.queueAdd(sessionId, body, attachments ?? [], id);
          log.info('消息已排队', { queued: scratchItem.queued.length });
          logEvent('queue.op.result', 'info', {
            scope: 'chat',
            task_id: sessionId,
            action: 'add',
            queued_count: scratchItem.queued.length,
            ms: Date.now() - queuedAt,
          });
        } catch (error) {
          log.error('排队失败', describeError(error));
          logEvent('queue.op.result', 'warn', {
            scope: 'chat',
            task_id: sessionId,
            action: 'add',
            ms: Date.now() - queuedAt,
            error,
          });
          // 没排进去就不能在界面上装着排了
          scratchItem.queued = scratchItem.queued.filter(
            item => item.id !== id,
          );
          if (bindingMatches(runtime.machineId, sessionId)) {
            state.error = toError(error);
          }
          emit();
          throw error;
        } finally {
          scratchItem.queuePending.delete(id);
        }
        return;
      }

      // 只看这个会话自己有没有在发：另一个任务在跑不影响这里
      setSending(sessionId, true);
      state.error = null;
      emit();
      const turnId = uuidV4();
      const turnStartedAt = Date.now();
      logEvent('turn.start', 'info', {
        scope: 'chat',
        task_id: sessionId,
        turn_id: turnId,
        has_attachments: Boolean(attachments?.length),
        status_before: state.status,
      });
      try {
        if (attachments && attachments.length > 0) {
          await runtime.writer.queueAdd(sessionId, body, attachments);
          log.info('已提交带附件的消息', { count: attachments.length });
          logEvent('queue.op.result', 'info', {
            scope: 'chat',
            task_id: sessionId,
            action: 'add',
            ms: Date.now() - turnStartedAt,
          });
          if (bindingMatches(runtime.machineId, sessionId)) {
            state.status = 'running';
            patchSessionSummary(sessionId, { status: 'running' });
          }
        } else {
          const result = await runtime.writer.prompt(sessionId, body);
          log.info('本轮结束', { stopReason: result.stopReason });
          logEvent('turn.end', 'info', {
            scope: 'chat',
            task_id: sessionId,
            turn_id: turnId,
            stop_reason: result.stopReason,
            ms: Date.now() - turnStartedAt,
            input_tokens: result.usage?.inputTokens,
            output_tokens: result.usage?.outputTokens,
            total_tokens: result.usage?.totalTokens,
          });
          // 标题栏与任务列表都读这份状态，结束时立刻回写，不等通知
          const next = statusAfterPrompt(result.stopReason);
          if (bindingMatches(runtime.machineId, sessionId)) {
            // 这一轮刚刚结束：完成时刻就是现在，标题栏据此显示「已完成于 …」
            if (next !== 'running') markCompleted();
            state.status = next;
            patchSessionSummary(sessionId, { status: next });
          }
        }
      } catch (error) {
        log.error('发送失败', describeError(error));
        logEvent('turn.fail', 'error', {
          scope: 'chat',
          task_id: sessionId,
          turn_id: turnId,
          stage: 'prompt',
          ms: Date.now() - turnStartedAt,
          error,
        });
        if (bindingMatches(runtime.machineId, sessionId)) {
          state.error = toError(error);
          state.status = 'error';
          markCompleted();
          patchSessionSummary(sessionId, { status: 'error' });
        }
      } finally {
        setSending(sessionId, false);
        emit();
      }
    },
    [sessionId],
  );

  /**
   * 撤销一条还没发出的排队消息。
   *
   * 服务端可能已经把它发出去了（回 invalid_queue_item），这时不能装成撤销成功：
   * 本地照样移除占位——它已经在正文里出现了——但错误要挂出来。
   * 失败后立刻回读一次队列：用户看到的列表必须与服务端一致，
   * 不能停在「表面删掉了、其实还在」的状态。
   */
  const removeQueued = useCallback(
    async (id: string): Promise<void> => {
      const runtime = active;
      const item = scratchOf(sessionId);
      const target = item.queued.find(entry => entry.id === id);
      if (!runtime || !target) return;
      item.queued = item.queued.filter(entry => entry.id !== id);
      // 撤销请求在途时，路上的快照里还有这条：别让它被加回来
      item.queuePending.add(id);
      emit();
      try {
        await runtime.writer.queueRemove(sessionId, id);
        logEvent('queue.op.result', 'info', {
          scope: 'chat',
          task_id: sessionId,
          action: 'remove',
        });
      } catch (error) {
        log.warn('撤销排队消息失败', describeError(error));
        // invalid_queue_item 是预期：那条已经被服务端发出去了，降为 info
        const alreadySent = codeOf(error) === 'invalid_queue_item';
        logEvent('queue.op.result', alreadySent ? 'info' : 'warn', {
          scope: 'chat',
          task_id: sessionId,
          action: 'remove',
          error,
        });
        if (bindingMatches(runtime.machineId, sessionId)) {
          state.error = toError(error);
          emit();
        }
      } finally {
        item.queuePending.delete(id);
      }
      await refreshQueue(runtime, sessionId, { force: true }).catch(
        () => undefined,
      );
    },
    [sessionId],
  );

  /**
   * 把一条排队消息上移 / 下移一位。
   *
   * 协议是「挪到 beforeId 前面」，null 表示队尾：
   * 上移就是挪到前一条之前，下移是挪到后一条之后（没有后一条就队尾）。
   */
  const moveQueued = useCallback(
    async (id: string, direction: 'up' | 'down'): Promise<void> => {
      const runtime = active;
      const item = scratchOf(sessionId);
      const index = item.queued.findIndex(entry => entry.id === id);
      if (!runtime || index === -1) return;

      let beforeId: string | null;
      if (direction === 'up') {
        if (index === 0) return;
        beforeId = item.queued[index - 1]!.id;
      } else {
        const after = item.queued[index + 2];
        beforeId = index + 1 >= item.queued.length ? null : after?.id ?? null;
      }

      // 先按新顺序排好本地，请求失败再回读服务端纠正
      const next = [...item.queued];
      const [moving] = next.splice(index, 1);
      const insertAt =
        beforeId === null
          ? next.length
          : Math.max(
              0,
              next.findIndex(entry => entry.id === beforeId),
            );
      next.splice(insertAt, 0, moving!);
      item.queued = next;
      item.queuePending.add(id);
      emit();
      try {
        await runtime.writer.queueMove(sessionId, id, beforeId);
      } catch (error) {
        log.warn('调整排队顺序失败', describeError(error));
        logEvent('queue.op.result', 'warn', {
          scope: 'chat',
          task_id: sessionId,
          action: 'move',
          error,
        });
        if (bindingMatches(runtime.machineId, sessionId)) {
          state.error = toError(error);
          emit();
        }
      } finally {
        item.queuePending.delete(id);
      }
      await refreshQueue(runtime, sessionId, { force: true }).catch(
        () => undefined,
      );
    },
    [sessionId],
  );

  /**
   * 立即发送某一条（插队）。
   *
   * 交互与桌面端一致：正文**立刻**进入对话列表，同时从排队条移除，
   * 不等服务端确认。这样点完之后用户看到的就是「我说了这句话」，
   * 而不是「那条从列表里消失了、什么都没发生」。
   *
   * 真实回显到达时由 `queueMessageId` 认领这条占位（见 applySessionUpdate）；
   * 提交失败就把占位撤掉、把队列项放回原位，并把错误挂出来。
   *
   * 本轮还在跑时服务端把它插进这一轮，空闲时直接开新一轮。
   */
  const sendQueuedNow = useCallback(
    async (id: string): Promise<void> => {
      const runtime = active;
      const item = scratchOf(sessionId);
      const index = item.queued.findIndex(entry => entry.id === id);
      if (!runtime || index === -1) return;
      const target = item.queued[index]!;

      // 先把它摆进对话列表，再从排队条拿走
      item.queued = item.queued.filter(entry => entry.id !== id);
      item.queuePending.add(id);
      const localId = `local-queued-${id}`;
      const placeholder: ChatMessage = {
        id: localId,
        role: 'user',
        at: Date.now(),
        parts: [
          ...(target.text ? [{ type: 'text' as const, text: target.text }] : []),
          // 附件在手机上没有实体，只留一个名字供回显，真实文件由服务端管
          ...target.attachments.map(name => ({
            type: 'file' as const,
            name,
            uri: '',
          })),
        ],
        pending: true,
        queueMessageId: id,
      };
      state.messages = [...state.messages, placeholder];
      state.error = null;
      emit();

      try {
        await runtime.writer.queueSendNow(sessionId, id);
      } catch (error) {
        log.warn('立即发送排队消息失败', describeError(error));
        logEvent('queue.op.result', 'warn', {
          scope: 'chat',
          task_id: sessionId,
          action: 'send_now',
          error,
        });
        // 没发出去：占位撤掉，那条放回队列原来的位置
        state.messages = state.messages.filter(
          message => message.id !== localId,
        );
        const restored = [...item.queued];
        restored.splice(Math.min(index, restored.length), 0, target);
        item.queued = restored;
        if (bindingMatches(runtime.machineId, sessionId)) {
          state.error = toError(error);
        }
        emit();
      } finally {
        item.queuePending.delete(id);
      }
      // 顺带对齐其余条目；这一条在途时已由 queuePending 挡住
      await refreshQueue(runtime, sessionId, { force: true }).catch(
        () => undefined,
      );
    },
    [sessionId],
  );

  /** 上传一个本机文件；进度交给调用方画在附件条上。 */
  const uploadAttachment = useCallback(
    async (
      file: PickedFile,
      onProgress?: (progress: number) => void,
    ): Promise<UploadedAttachment> => {
      const runtime = active;
      if (!runtime) {
        throw new ApiError('acp_not_connected', 0, t('c7.sessionNotConnected'));
      }
      /*
        从图库/文件选择器回来时，Activity 刚恢复、socket 可能还在重连；
        上传直接发请求就会拿到 acp_not_connected。先等连接就绪，失败再补一次重连。
      */
      await ensureConnected(runtime, { force: true });
      if (runtime.client.phase() !== 'ready') {
        await ensureConnected(runtime);
      }
      return uploadOne(
        runtime.machineId,
        runtime.client,
        sessionId,
        file,
        onProgress,
      );
    },
    [sessionId],
  );

  /**
   * 取消本轮。
   *
   * 远程访问下服务端要求「operationId + executionId（或 preparationId）」，
   * 缺标识直接回 Invalid params。所以没有标识时**不发**这一枪：
   * 发了也只会把一条 JSON-RPC 错误糊到界面上。
   * 但也不能静默——给一条明确提示，说明是标识还没到、可以稍后重试。
   */
  const cancel = useCallback(async (): Promise<void> => {
    const runtime = active;
    if (!runtime) return;
    const item = scratchOf(sessionId);
    const executionId = item.executionId;
    if (!executionId) {
      /*
        还没拿到 executionId 时先补一次队列：准备阶段的 preparationId
        也能取消（服务端接受 executionId 或 preparationId 之一）。
        状态通知可能只是还没到，问一次比直接报错好。
      */
      await refreshQueue(runtime, sessionId).catch(() => undefined);
      const preparationId = item.preparationId;
      if (preparationId) {
        try {
          await runtime.writer.cancelPreparation(sessionId, preparationId);
          log.info('已请求取消准备', { preparationId });
          logEvent('cancel.result', 'info', {
            scope: 'chat',
            task_id: sessionId,
            has_preparation_id: true,
          });
          if (bindingMatches(runtime.machineId, sessionId)) {
            markCompleted();
            state.status = 'interrupted';
            patchSessionSummary(sessionId, { status: 'interrupted' });
            emit();
          }
        } catch (error) {
          log.error('取消准备失败', describeError(error));
          logEvent('cancel.result', 'warn', {
            scope: 'chat',
            task_id: sessionId,
            has_preparation_id: true,
            error,
          });
          if (bindingMatches(runtime.machineId, sessionId)) {
            state.error = toError(error);
            emit();
          }
        }
        return;
      }
      // 状态通知还没到（刚发出第一轮时最常见），本轮标识就还没确定
      if (bindingMatches(runtime.machineId, sessionId)) {
        state.error = toError(new Error(t('chatErr.turnIdUnavailable')));
        emit();
      }
      return;
    }
    try {
      await runtime.writer.cancel(sessionId, executionId);
      log.info('已请求取消', { executionId: executionId ?? 'unscoped' });
      // 取消成功后立即把状态改成「已中断」：服务端的最终状态可能晚到，
      // 标题栏不该在用户已经点了停止之后还写着「运行中」
      if (bindingMatches(runtime.machineId, sessionId)) {
        // The prompt RPC may settle later; the confirmed cancellation already ends this turn.
        markCompleted();
        state.status = 'interrupted';
        patchSessionSummary(sessionId, { status: 'interrupted' });
        emit();
      }
    } catch (error) {
      log.error('取消失败', describeError(error));
      logEvent('cancel.result', 'warn', {
        scope: 'chat',
        task_id: sessionId,
        has_execution_id: Boolean(executionId),
        error,
      });
      if (bindingMatches(runtime.machineId, sessionId)) {
        // 让用户看到为什么没停下来，而不是以为按钮坏了
        state.error = toError(error);
        emit();
      }
    }
  }, [sessionId]);

  /**
   * 回答审批。
   *
   * 关掉待回答态要立刻做（界面马上收起弹层），应答在后台完成；
   * 两步都走 settleInteraction，见那里对顺序的说明。
   */
  const answerPermission = useCallback(
    async (optionId: string): Promise<void> => {
      const runtime = active;
      const pending = scratchOf(sessionId).pendingInteraction;
      if (!runtime || pending?.kind !== 'permission') return;
      setScopedPending(sessionId, null);
      emit();
      await settleInteraction(
        runtime,
        sessionId,
        pending.request,
        { outcome: { outcome: 'selected', optionId } },
        () => runtime.writer.answerPermission(pending.request, optionId),
      );
    },
    [sessionId],
  );

  /** 回答提问。答题结果同时回给原请求与 answer 方法。 */
  const answerQuestion = useCallback(
    async (
      answers: { header: string; question: string; selected: string[] }[],
    ): Promise<void> => {
      const runtime = active;
      const pending = scratchOf(sessionId).pendingInteraction;
      if (!runtime || pending?.kind !== 'question') return;
      setScopedPending(sessionId, null);
      emit();
      await settleInteraction(
        runtime,
        sessionId,
        pending.request,
        { outcome: { outcome: 'selected' }, answers },
        () => runtime.writer.answerQuestion(pending.request, answers),
      );
    },
    [sessionId],
  );

  /**
   * 放弃当前会话的待回答请求。
   *
   * 用户按返回键 / 点遮罩时调用：不发答案也要把服务端那条请求关掉，
   * 否则任务会一直卡在「等待确认」，看起来像应用没反应。
   */
  const dismissInteraction = useCallback(async (): Promise<void> => {
    const runtime = active;
    const pending = scratchOf(sessionId).pendingInteraction;
    if (!runtime || !pending) return;
    setScopedPending(sessionId, null);
    emit();
    await settleInteraction(
      runtime,
      sessionId,
      pending.request,
      { outcome: { outcome: 'cancelled' } },
      async () => undefined,
    );
  }, [sessionId]);

  const [models, setModels] = useState<ModelOption[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);

  /**
   * 拉模型目录。
   *
   * 目录挂在 runtime 上缓存：config/get 返回整份设置页视图，
   * 每次开下拉都拉一遍代价太大。
   */
  /**
   * 拉设备侧的模型目录。
   *
   * 返回是否成功：调用方据此决定要不要再试一次。失败也**不清空**已有列表——
   * 「没有可选模型」比「还是上一次那份」更让人以为功能坏了。
   *
   * 注意这条依赖 `resources:manage`：账号授权没批这个 scope 时
   * `_monkeyai/config/get` 会 permission_denied，界面必须能靠服务端目录兜底
   * （见 ChatScreen 的 models 合并）。
   */
  const loadModels = useCallback(async (): Promise<boolean> => {
    const runtime = active;
    if (!runtime || loadingModels) return false;
    setLoadingModels(true);
    try {
      await ensureConnected(runtime);
      /*
        先让设备刷新目录再读。

        这一步失败不能吞：`config/sync` 归 resources:manage 管，
        账号没这个权限时它会回 permission_denied，设备目录就永远是空的
        （表现为「设备上没有模型目录，无法切换模型」）。
        记一笔 warn，排查时能直接看出是这个原因而不是「设备没模型」。
      */
      await runtime.models.sync().catch(cause => {
        log.warn('设备同步模型目录失败', describeError(cause));
      });
      const directory = await runtime.models.directory(true);
      log.info('模型目录已加载', { count: directory.models.length });
      setModels(directory.models);
      return true;
    } catch (error) {
      log.warn('加载模型目录失败', describeError(error));
      return false;
    } finally {
      setLoadingModels(false);
    }
  }, [loadingModels]);

  /**
   * 切换模型。
   *
   * 远程必须带 expectedRevision：服务端用配置版本拒绝并发覆盖。
   * 版本冲突（configuration_conflict）时不自动重试 —— 界面应刷新状态后再操作。
   */
  /**
   * 带版本自愈的一次会话配置写入。
   *
   * 远程写 `session/model/set`、`session/thinking/set` 都必须带
   * `_meta.expectedRevision`，服务端用它拒绝并发覆盖。但 App 这边只有
   * `_monkeyai/session/state` 通知里才拿得到版本——历史会话重新打开时，
   * 那条通知往往不会重发，`configurationRevision` 就一直停在初始值 0。
   *
   * 真机症状：切换模型永远失败，报 "Invalid params"，真正原因藏在
   * `error.data` 里：`{ reason: 'configuration_conflict', configurationRevision: 6 }`。
   *
   * 服务端把当前版本放在错误数据里，等于告诉了我们正确答案，所以冲突时
   * 把它记下来再试一次。只重试一次：再失败说明有别的并发写入，
   * 交给用户手动重试比无限循环好。
   */
  async function writeWithRevision(
    run: (revision: number) => Promise<void>,
  ): Promise<void> {
    try {
      await run(state.configurationRevision);
    } catch (error) {
      const data = (error as { data?: unknown })?.data as
        | { reason?: unknown; configurationRevision?: unknown }
        | undefined;
      const revision = data?.configurationRevision;
      if (
        data?.reason === 'configuration_conflict' &&
        typeof revision === 'number' &&
        Number.isSafeInteger(revision) &&
        revision >= 0
      ) {
        log.info('配置版本冲突，按服务端返回的版本重试', {
          from: state.configurationRevision,
          to: revision,
        });
        state.configurationRevision = revision;
        await run(revision);
        return;
      }
      throw error;
    }
  }

  const selectModel = useCallback(
    async (modelId: string): Promise<void> => {
      const runtime = active;
      if (!runtime || modelId === state.modelId) return;
      modelWriting = true;
      try {
        await writeWithRevision(revision =>
          runtime.models.setModel({
            sessionId,
            modelId,
            expectedRevision: revision,
          }),
        );
        state.modelId = modelId;
        emit();
        log.info('模型已切换', { modelId });
      } catch (error) {
        const code = (error as { data?: { reason?: unknown } })?.data?.reason;
        log.error('切换模型失败', { code, ...describeError(error) });
        state.error = toError(error);
        emit();
      } finally {
        modelWriting = false;
      }
    },
    [sessionId],
  );

  /**
   * 切思考强度。
   *
   * `model/set` 的 thinking 参数就是它的入口：模型保持不变，只换思考深度。
   * 远程要求 `_meta.expectedRevision`；版本由 writeWithRevision 兜底
   * （冲突时按服务端返回的版本重试一次）。
   */
  const selectThinking = useCallback(
    async (
      thinking: { enabled: boolean; effort?: string } | null,
    ): Promise<void> => {
      const runtime = active;
      const modelId = state.modelId;
      if (!runtime || !modelId) return;
      /*
        版本未知时照样发：writeWithRevision 会用服务端返回的
        configurationRevision 自愈。以前这里直接拦下，
        等于「没收到过状态通知的会话永远改不了思考强度」。
      */
      try {
        await writeWithRevision(expected =>
          runtime.models.setModel({
            sessionId,
            modelId,
            expectedRevision: expected,
            thinking,
          }),
        );
        log.info('思考强度已切换', { effort: thinking?.effort ?? null });
      } catch (error) {
        const code = (error as { data?: { reason?: unknown } })?.data?.reason;
        log.error('切换思考强度失败', { code, ...describeError(error) });
        state.error = toError(error);
        emit();
      }
    },
    [sessionId],
  );

  /**
   * 切换权限模式。
   *
   * 模式决定「这条命令要不要问一句」，用户必须能一眼看到当前值，
   * 所以切换成功后立刻写入快照；服务端返回的模式可能与请求不同（例如被降级）。
   */
  const selectMode = useCallback(
    async (modeId: string): Promise<void> => {
      const runtime = active;
      if (!runtime || !state.modes || modeId === state.modes.currentModeId)
        return;
      const previous = state.modes.currentModeId;
      // 先乐观更新：模式是高频操作，等一个来回会显得卡
      state.modes = { ...state.modes, currentModeId: modeId };
      emit();
      try {
        const confirmed = await runtime.service.setMode(
          sessionId,
          modeId,
          state.configurationRevision,
        );
        if (confirmed && state.modes) {
          state.modes = { ...state.modes, currentModeId: confirmed };
          emit();
        }
        log.info('模式已切换', { modeId: confirmed ?? modeId });
      } catch (error) {
        // 回滚到切换前的值，避免界面显示「已免审批」而实际仍要审批
        if (state.modes)
          state.modes = { ...state.modes, currentModeId: previous };
        state.error = toError(error);
        emit();
        log.error('切换模式失败', describeError(error));
      }
    },
    [sessionId],
  );

  /**
   * 把远端附件换成一个可渲染的地址。
   *
   * 远端 file part 只有 fileRef（设备上的路径），手机上不存在那个文件，
   * 直接 <Image source={{ uri }}> 会是一片空白——T17/T26 就是这样。
   * 这里拿 fileRef 去让设备签一个有时效的链接，界面拿到后再渲染。
   *
   * 不缓存：链接 5 分钟过期，缓存下来反而会在几分钟后变成死链。
   */
  const resolveFileLink = useCallback(
    async (ref: DeviceFileRef): Promise<FileTarget | null> => {
      const runtime = active;
      if (!runtime?.service.fileLink) {
        log.warn('当前设备不支持文件链接，附件无法显示');
        return null;
      }
      try {
        return await runtime.service.fileLink(ref);
      } catch (error) {
        /*
          把校验器给出的具体原因一起写进日志：附件显示「无法加载」时，
          只看 describeError 通常是一句泛泛的「文件链接无效」，
          分不清是设备没返回、还是 claims 与本次请求对不上。
        */
        const reason = (error as { reason?: string }).reason;
        log.warn('换取文件链接失败', {
          error: describeError(error),
          reason,
          machineId: active?.machineId,
        });
        return null;
      }
    },
    [],
  );

  return {
    ...current,
    retry,
    loadOlder,
    send,
    removeQueued,
    moveQueued,
    sendQueuedNow,
    resolveFileLink,
    uploadAttachment,
    cancel,
    answerPermission,
    answerQuestion,
    dismissInteraction,
    models,
    loadingModels,
    loadModels,
    selectModel,
    selectMode,
    selectThinking,
  };
}

/** Rename the captured task; a late response must never rename the next task. */
export async function renameSessionTitle(
  machineId: string,
  sessionId: string,
  title: string,
): Promise<void> {
  const runtime = acquireRuntime(machineId);
  try {
    await ensureConnected(runtime);
    const result = await runtime.writer.rename(sessionId, title);
    patchSessionSummary(
      sessionId,
      { ...result, titleSource: result.titleSource ?? null },
      machineId,
    );
    if (bindingMatches(machineId, sessionId)) {
      state.title = result.title;
      emit();
    }
  } finally {
    releaseRuntime(machineId);
  }
}

/** 测试与调试用：清空状态与订阅登记。 */
export function resetChatForTests(): void {
  listeners.clear();
  bridges = new WeakMap();
  for (const timer of interactionTimers.values()) clearTimeout(timer);
  interactionTimers.clear();
  scratch.clear();
  interactionMachines.clear();
  resetTaskAttention();
  inflight = null;
  inflightKey = null;
  olderInflight = null;
  archivedOlder = null;
  active = null;
  activeSessionId = null;
  state.machineId = null;
  state.sessionId = null;
  state.messages = [];
  state.deliveries = [];
  state.toolCalls = {};
  state.modes = null;
  state.title = null;
  state.status = 'idle';
  state.loading = false;
  state.loadingOlder = false;
  state.olderCursor = null;
  state.error = null;
  state.resourceRevision = undefined;
  state.tasks = [];
  state.plan = [];
  state.usage = null;
  state.cwd = null;
  state.branch = null;
  state.git = null;
  state.projectId = null;
  state.projectName = null;
  state.isDefaultWorkspace = false;
  state.syncing = false;
  detailsRevision += 1;
  bindingRevision += 1;
}

function applyStatusDetails(details: SessionDetails): void {
  applyLocationDetails(details);
  if (details.executionId !== undefined && state.sessionId)
    setExecutionId(state.sessionId, details.executionId);
  if (details.plan !== undefined) state.plan = details.plan;
  if (details.tasks !== undefined) state.tasks = details.tasks;
  if (details.usage) state.usage = { ...state.usage, ...details.usage };
}

function applyLocationDetails(details: SessionDetails): void {
  if (details.projectId !== undefined) {
    if (details.projectId !== state.projectId) state.projectName = null;
    state.projectId = details.projectId;
  }
  if (details.projectName !== undefined)
    state.projectName = details.projectName;
  if (details.isDefaultWorkspace !== undefined)
    state.isDefaultWorkspace = details.isDefaultWorkspace;
}

export type ChatStatusSnapshot = Pick<
  ChatSnapshot,
  | 'plan'
  | 'tasks'
  | 'usage'
  | 'cwd'
  | 'branch'
  | 'syncing'
  | 'phase'
  | 'status'
  | 'pendingInteraction'
  | 'projectId'
  | 'projectName'
  | 'isDefaultWorkspace'
  | 'git'
>;

export async function stopBackgroundTask(
  machineId: string,
  sessionId: string,
  task: SessionTask,
): Promise<void> {
  const runtime = acquireRuntime(machineId);
  try {
    await ensureConnected(runtime);
    if (task.type === 'agent') {
      if (!task.sessionId) throw new Error(t('chatErr.subtaskNotReady'));
      const child = await runtime.service.history(task.sessionId, 1);
      await runtime.writer.cancel(task.sessionId, child.details?.executionId);
    } else {
      const latest = await runtime.writer.cancelTask(sessionId, task.id);
      if (latest && bindingMatches(machineId, sessionId)) {
        state.tasks = state.tasks.map(current =>
          current.id === latest.id && current.startedAt === latest.startedAt
            ? latest
            : current,
        );
        detailsRevision += 1;
        emit();
      }
    }
    await refreshSessionActivity(runtime, sessionId);
  } finally {
    releaseRuntime(machineId);
  }
}

/** Sheets observe their source task without loading/rebinding it or consuming another task's data. */
export function useChatStatus(
  machineId: string,
  sessionId: string,
): ChatStatusSnapshot {
  const read = (): ChatStatusSnapshot => {
    const value = bindingMatches(machineId, sessionId)
      ? snapshot()
      : emptyChatSnapshot();
    return {
      plan: value.plan,
      tasks: value.tasks,
      usage: value.usage,
      cwd: value.cwd,
      branch: value.branch,
      git: value.git,
      projectId: value.projectId,
      projectName: value.projectName,
      isDefaultWorkspace: value.isDefaultWorkspace,
      syncing: value.syncing,
      phase: value.phase,
      status: value.status,
      pendingInteraction: value.pendingInteraction,
    };
  };
  const key = JSON.stringify([machineId, sessionId]);
  const [observed, setObserved] = useState(() => ({ key, value: read() }));
  useEffect(() => {
    const listener = () => {
      const next = read();
      setObserved(previous =>
        previous.key === key &&
        (Object.keys(next) as (keyof ChatStatusSnapshot)[]).every(
          field => previous.value[field] === next[field],
        )
          ? previous
          : { key, value: next },
      );
    };
    listeners.add(listener);
    listener();
    return () => {
      listeners.delete(listener);
    };
    // The selected task owns this subscription; read() intentionally captures its identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [machineId, sessionId, key]);
  return observed.key === key ? observed.value : read();
}
