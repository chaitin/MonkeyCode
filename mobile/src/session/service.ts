/**
 * [INPUT]: 依赖注入的 AcpClient、取票函数与 src/api/session-reads、src/session/normalize。
 * [OUTPUT]: 实现 SessionService：会话列表、session/load 取模式、HTTP 历史与上翻页、队列读取；activity 只读恢复工作位置、Git 与大状态，旧端通过 changes 补 Git 判断。
 * [POS]: 会话数据的唯一编排层；store 只调这四个方法，不感知 ACP 帧与 HTTP 的解包细节。
 * [PROTOCOL]: 历史一律走 POST read/session；session/load 在 historyHTTP 下不回放消息（实测）。
 */

import {
  readInteraction,
  readSessionMessages,
  readSessionQueue,
  readSessionState,
  type InteractionReference,
} from '../api/session-reads';
import type { SessionReadTransport } from '../api/session-reads';
import { fileTarget, type FileTarget } from '../api/file-target';
import type { TicketView } from '../lib/contract';
import { logEvent } from '../log';
import { uuidV4 } from '../lib/id';
import type { AcpClient, SessionService } from '../services';
import type {
  ChatMessage,
  DeviceFileRef,
  SessionModes,
  SessionSummary,
  ToolCallDetail,
} from '../types';
import {
  normalizeHistory,
  normalizeModes,
  normalizeSessionList,
  normalizeSessionDetails,
  type SessionDetails,
} from './normalize';
import { normalizeQueueSnapshot, type QueueSnapshotView } from './queue';
import { t } from '../i18n';

/** 默认一页消息条数。太少看不出上下文，太多一次拉几 MB。 */
export const DEFAULT_HISTORY_LIMIT = 30;

export interface SessionServiceOptions {
  client: AcpClient;
  /** 取该设备的票据；内部串行与续期由 TicketManager 负责 */
  getTicket: () => Promise<TicketView>;
  /** 单页默认条数，测试可覆盖 */
  defaultLimit?: number;
}

export interface OlderPage {
  messages: ChatMessage[];
  toolCalls: Record<string, ToolCallDetail>;
  deliveries?: import('@monkeyai/protocol').SessionDelivery[];
  olderCursor: string | null;
}

/**
 * 会话当前生效的配置。
 *
 * 界面需要「这条会话现在用的是哪个模型」，但 `_monkeyai/session/state` 通知
 * 只在配置变化时才推，冷启动或重新打开老会话往往一条都不来 —— 于是输入框
 * 左边一直写着「选择模型」。
 *
 * 两个字段来自两个只读方法：
 * - `model`：`_monkeyai/session/workspace`（FilesRead）里带会话当前模型；
 * - `configurationRevision`：`_monkeyai/session/resources`（SessionRead）里带版本，
 *   补上它之后第一次切模型就不用先撞一次 configuration_conflict 再重试。
 *
 * 两项都独立容错：读不到就是 null，不影响会话打开（工作区目录被删时
 * workspace 会回 invalid_workspace，那时只能等状态通知）。
 */
export interface SessionActivity {
  modelId: string | null;
  configurationRevision: number | null;
  details?: SessionDetails;
  cwd?: string;
  branch?: string | null;
  git?: boolean;
}

function textOf(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

function revisionOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

/**
 * SessionService 的默认实现。
 *
 * 两层传输分工：
 * - `session/list` / `session/load` 走 ACP（需要 ACP 能力协商后的会话上下文）；
 * - 消息历史走 HTTP，因为协商 historyHTTP 后 ACP 不再回放历史。
 */
export class AcpSessionService implements SessionService {
  private readonly client: AcpClient;
  private readonly getTicket: () => Promise<TicketView>;
  private readonly defaultLimit: number;

  constructor(options: SessionServiceOptions) {
    this.client = options.client;
    this.getTicket = options.getTicket;
    this.defaultLimit = options.defaultLimit ?? DEFAULT_HISTORY_LIMIT;
  }

  /** 会话列表。实测顶层是 `{ sessions: [...] }`，状态与标题来源都在 `_meta`。 */
  async list(): Promise<SessionSummary[]> {
    const result = await this.client.request<unknown>('session/list', {});
    return normalizeSessionList(result);
  }

  /**
   * 载入会话，拿权限模式。
   * `mcpServers` 必须显式传空数组，服务端按这个字段重建 MCP 连接。
   */
  async load(sessionId: string, cwd: string): Promise<SessionModes> {
    const result = await this.client.request<unknown>('session/load', {
      sessionId,
      cwd,
      mcpServers: [],
    });
    return normalizeModes(result);
  }

  /**
   * 切换权限模式（auto / default / plan / bypassPermissions）。
   * 返回服务端确认后的当前模式；服务端可能拒绝升级（例如缺少审批能力），以返回值为准。
   *
   * 远程必须带 `_meta.expectedRevision`：缺了会被拒为 `configuration_version_required`，
   * 与切换模型是同一条版本链，见 configuration_revision.go。
   */
  async setMode(
    sessionId: string,
    modeId: string,
    expectedRevision?: number,
  ): Promise<string | null> {
    const result = await this.client.request<unknown>('session/set_mode', {
      sessionId,
      modeId,
      ...(expectedRevision === undefined
        ? {}
        : { _meta: { expectedRevision } }),
    });
    const record = result as {
      currentModeId?: unknown;
      modeId?: unknown;
    } | null;
    const current = record?.currentModeId ?? record?.modeId;
    return typeof current === 'string' && current ? current : null;
  }

  /**
   * 读会话当前生效的模型与配置版本。
   *
   * 只读、可失败：任一子请求失败就当那一项未知，绝不让会话打不开。
   * 见 `SessionActivity` 的注释。
   */
  async activity(sessionId: string): Promise<SessionActivity> {
    /** 只读探测：失败不影响会话打开，但要在日志里留下是哪一项缺失。 */
    const optional = <T,>(field: string, run: Promise<T | null>): Promise<T | null> =>
      run.catch(error => {
        logEvent('task.activity.read', 'info', {
          scope: 'service',
          task_id: sessionId,
          field,
          error,
        });
        return null;
      });
    const [workspace, resources, details] = await Promise.all([
      optional(
        'workspace',
        this.client.request<unknown>('_monkeyai/session/workspace', { sessionId }),
      ),
      optional(
        'resources',
        this.client.request<unknown>('_monkeyai/session/resources', { sessionId }),
      ),
      optional(
        'state',
        this.transport().then(transport => readSessionState(transport, sessionId)),
      ),
    ]);
    const workspaceRow =
      workspace && typeof workspace === 'object' && !Array.isArray(workspace)
        ? (workspace as Record<string, unknown>)
        : null;
    const resourcesRow = resources as {
      configurationRevision?: unknown;
    } | null;
    // Older runtimes expose Git presence through changes, but no branch name yet.
    let git =
      typeof workspaceRow?.git === 'boolean' ? workspaceRow.git : undefined;
    if (workspaceRow && git === undefined) {
      const changes = await this.client
        .request<unknown>('_monkeyai/workspace/changes', { sessionId })
        .catch(() => null);
      if (
        changes &&
        typeof changes === 'object' &&
        'git' in changes &&
        typeof changes.git === 'boolean'
      )
        git = changes.git;
    }
    const statusDetails = {
      ...normalizeSessionDetails(workspaceRow),
      ...normalizeSessionDetails(details),
    };
    return {
      modelId: textOf(workspaceRow?.model),
      configurationRevision: revisionOf(resourcesRow?.configurationRevision),
      ...(Object.keys(statusDetails).length ? { details: statusDetails } : {}),
      ...(typeof workspaceRow?.cwd === 'string'
        ? { cwd: workspaceRow.cwd }
        : {}),
      ...(workspaceRow?.branch === null ||
      typeof workspaceRow?.branch === 'string'
        ? { branch: workspaceRow.branch }
        : {}),
      ...(git === undefined ? {} : { git }),
    };
  }

  /**
   * 读一次待发送队列。
   *
   * 先走数据通道（协商 queueHTTP 后这是唯一能拿到正文的地方）；
   * 本机连接没有 HTTP 通道时退回 ACP 的 `get`，两者返回同一个投影。
   * 两次都拿不到才抛错，调用方按「这次没刷新」处理。
   */
  async queue(sessionId: string): Promise<QueueSnapshotView> {
    const viaHTTP = await this.transport()
      .then(transport => readSessionQueue(transport, sessionId))
      .catch(() => null);
    const snapshot = viaHTTP ? normalizeQueueSnapshot(viaHTTP) : null;
    if (snapshot) return snapshot;

    const viaACP = await this.client.request<unknown>(
      '_monkeyai/session/queue',
      { sessionId, action: 'get' },
    );
    const fallback = normalizeQueueSnapshot(viaACP);
    if (!fallback) throw new Error(t('vx.noQueueMessages'));
    return fallback;
  }

  /** 最新一页历史；limit 缺省用 defaultLimit。 */
  private async readingPage(params: Parameters<typeof readSessionMessages>[1]) {
    const transport = await this.transport();
    const raw = await readSessionMessages(transport, params);
    if (params.reading === 'open') {
      const rows = Array.isArray(raw.readingPreview)
        ? raw.readingPreview.filter(v => v && typeof v.id === 'string' && typeof v.text === 'string').map(v => ({ ...v, parts: [{ type: 'text', text: v.text }] }))
        : raw.messages;
      const page = normalizeHistory({ messages: rows, deliveries: raw.deliveries });
      page.messages = page.messages.map(m => ({ ...m, parts: m.parts.filter(p => p.type === 'text') })).filter(m => m.parts.length);
      return page;
    }
    const page = normalizeHistory(raw);
    // page/tail 会折叠已完成回复的中间步骤。只补这些消息，steps 不包含非内联工具详情。
    for (const m of Array.isArray(raw.messages) ? raw.messages : []) {
      if (!m || !(m.deferredSteps > 0) || typeof m.id !== 'string') continue;
      const step = normalizeHistory(await readSessionMessages(transport, { sessionId: params.sessionId, limit: 2, messageId: m.id, reading: 'steps' }));
      const restored = step.messages.find(row => row.id === m.id);
      if (restored) page.messages = page.messages.map(row => row.id === m.id ? restored : row);
      Object.assign(page.toolCalls, step.toolCalls);
    }
    // 旧服务端或内联工具可能仍带正文；历史状态只持有步骤摘要。
    for (const call of Object.values(page.toolCalls)) {
      if (call.input !== undefined || call.output !== undefined) {
        delete call.input;
        delete call.output;
        call.deferredDetail = true;
      }
    }
    return page;
  }

  async history(
    sessionId: string,
    limit?: number,
    level: 'body' | 'steps' = 'steps',
  ): Promise<{
    messages: ChatMessage[];
    toolCalls: Record<string, ToolCallDetail>;
    deliveries?: import('@monkeyai/protocol').SessionDelivery[];
    olderCursor: string | null;
    newerCursor: string | null;
    eventSeq: number;
    details?: SessionDetails;
  }> {
    const page = await this.readingPage({
        reading: level === 'body' ? 'open' : 'tail',
        sessionId,
        limit: Math.max(1, Math.floor(limit ?? this.defaultLimit)),
      });
    return {
      messages: page.messages,
      toolCalls: page.toolCalls,
      ...(page.deliveries ? { deliveries: page.deliveries } : {}),
      olderCursor: page.olderCursor,
      newerCursor: page.newerCursor,
      eventSeq: page.eventSeq,
      ...(page.details ? { details: page.details } : {}),
    };
  }

  /**
   * 增量：游标之后的消息。
   *
   * 服务端游标里带 replay 的 generation，服务端压缩过 checkpoint 后旧游标会被拒
   * （`Invalid or expired history cursor`），调用方要能退回整页。
   */
  async newer(
    sessionId: string,
    cursor: string,
  ): Promise<{
    messages: ChatMessage[];
    toolCalls: Record<string, ToolCallDetail>;
    deliveries?: import('@monkeyai/protocol').SessionDelivery[];
    newerCursor: string | null;
    details?: SessionDetails;
  }> {
    const page = await this.readingPage({
        reading: 'page',
        sessionId,
        limit: this.defaultLimit,
        cursor,
        direction: 'newer',
      });
    return {
      messages: page.messages,
      toolCalls: page.toolCalls,
      ...(page.deliveries ? { deliveries: page.deliveries } : {}),
      newerCursor: page.newerCursor,
      ...(page.details ? { details: page.details } : {}),
    };
  }

  /** 上拉加载更早：cursor 来自上一页的 olderCursor。 */
  async older(sessionId: string, cursor: string): Promise<OlderPage> {
    const page = await this.readingPage({
        reading: 'page',
        sessionId,
        limit: this.defaultLimit,
        cursor,
      });
    return {
      messages: page.messages,
      toolCalls: page.toolCalls,
      ...(page.deliveries ? { deliveries: page.deliveries } : {}),
      olderCursor: page.olderCursor,
    };
  }

  /**
   * 读一条交互请求的正文。
   *
   * 服务端的 `_monkeyai/session/interaction/request` 只带引用，
   * 问题与选项在这里取。审批的标准方法自带正文，不需要走这里。
   */
  async interaction(
    reference: InteractionReference,
  ): Promise<Record<string, unknown>> {
    return readInteraction(await this.transport(), reference);
  }

  /**
   * 把设备上的文件引用换成有时效的下载目标。
   *
   * 远端消息的附件在手机上没有实体，只能拿 fileRef 去让设备签发一个 URL
   * （`_monkeyai/files/link`，需 `files:read`）。链接默认 5 分钟过期，
   * 所以**不要缓存链接本身**：每次要展示都重新签一次。
   *
   * 返回的不是签发地址本身：`fileTarget` 会把 grant 校验一遍并归一到本设备的
   * 代理前缀（`{httpBase}files/...`），同时给出该请求要带的票据。这样手机端与
   * 桌面端走同一条路径、同样带 Authorization，不再依赖文件域名的对外策略，
   * 也不会跟着网关的 302 把登录页当文件存下来。
   */
  async fileLink(ref: DeviceFileRef): Promise<FileTarget> {
    const result = await this.client.request<unknown>('_monkeyai/files/link', {
      fileRef: ref,
      // 投递方式：附件是给人看的，走 download 而不是内部 resource
      purpose: 'download',
      _meta: { operationId: uuidV4() },
    });
    const ticket = await this.getTicket();
    const target = fileTarget(result, {
      httpBase: ticket.httpBase,
      ticket: ticket.ticket,
      purpose: 'download',
      expected: ref,
    });
    if (target.size !== undefined && target.mtimeMs !== undefined) return target;
    /*
      老版本执行端签发链接时不带大小与修改时间（那是后加的字段）。没有它们就
      算不出缓存键，同一张图每次都要重下。

      这里补一次 `_monkeyai/workspace/stat`：这条 RPC 早就在所有版本里，拿
      sessionId + path 就能问出大小与修改时间。多一次往返远比重下一张图便宜。
      stat 失败不抛错 —— 退回「不缓存」，行为与改动前一致。
    */
    const stat = await this.readStat(ref.sessionId, ref.path);
    if (!stat) return target;
    return {
      ...target,
      size: target.size ?? stat.size,
      mtimeMs: target.mtimeMs ?? stat.mtimeMs,
    };
  }

  /** 只读地量一下文件；失败返回 null（缓存退化成每次都下载）。 */
  private async readStat(
    sessionId: string,
    path: string,
  ): Promise<{ size: number; mtimeMs: number } | null> {
    try {
      const result = await this.client.request<unknown>('_monkeyai/workspace/stat', {
        sessionId,
        path,
      });
      const record =
        result && typeof result === 'object' && !Array.isArray(result)
          ? (result as Record<string, unknown>)
          : null;
      if (!record || record.exists !== true) return null;
      const size = record.size;
      const mtimeMs = record.mtimeMs;
      if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) return null;
      if (typeof mtimeMs !== 'number' || !Number.isFinite(mtimeMs)) return null;
      return { size, mtimeMs };
    } catch {
      return null;
    }
  }

  /**
   * 工作区里的文件 → 可下载目标（`_monkeyai/workspace/link`）。
   *
   * 与 fileLink 的区别只在协议方法：远程模式返回的同样是 filegrant，本地模式
   * 返回带签名的 /files/ 地址。两者都由 fileTarget 归一。
   */
  async downloadTarget(
    sessionId: string,
    path: string,
    purpose: 'download' | 'resource' = 'download',
  ): Promise<FileTarget> {
    const result = await this.client.request<unknown>('_monkeyai/workspace/link', {
      sessionId,
      path,
      purpose,
    });
    const ticket = await this.getTicket();
    return fileTarget(result, {
      httpBase: ticket.httpBase,
      ticket: ticket.ticket,
      purpose,
    });
  }

  /** 每次读取都重新取票：票据 15 分钟一换，缓存会在长会话里过期。 */
  private async transport(): Promise<SessionReadTransport> {
    const ticket = await this.getTicket();
    return { httpBase: ticket.httpBase, ticket: ticket.ticket };
  }
}

/** 工厂：store 里直接 new 也可，这里给个语义明确的入口。 */
export function createSessionService(
  options: SessionServiceOptions,
): SessionService {
  return new AcpSessionService(options);
}
