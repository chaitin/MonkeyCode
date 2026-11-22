/**
 * [INPUT]: 依赖注入的 AcpClient 与 src/lib/id 的 uuid。
 * [OUTPUT]: 提供发送、带附件入队、新建、取消、审批应答，以及归档与批量删除。
 * [POS]: 会话写操作的唯一出口；store 只调这里，不直接拼协议参数。
 * [PROTOCOL]: 远程写操作必须带 _meta.operationId（幂等键），见调研文档 §8.10。
 */

import { uuidV4 } from '../lib/id';
import type { AcpClient } from '../services';
import type { PermissionRequest, QuestionRequest } from '../types';
import type { SessionTask } from '@monkeyai/protocol';
import { normalizeSessionTasks } from './normalize';
import { t } from '../i18n';

/**
 * 默认的交互应答方法。
 *
 * 实测服务端走这个方法提交答案；新版本会在 _meta.answerMethod 里给出新名字，
 * 那时按它走（见 request.answerMethod），这里只是兜底。
 */
const DEFAULT_ANSWER_METHOD = '_monkeyai/session/interaction/answer';

/** 一次发送的结果。服务端在整轮结束后才返回。 */
export interface PromptResult {
  stopReason: string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
  };
}

/** 新建会话的结果。 */
export interface NewSessionResult {
  sessionId: string;
  cwd: string;
  title?: string;
  /** 执行设备估算的上下文窗口，仅用于展示 */
  contextWindow?: number;
}

export interface SessionWriterOptions {
  client: AcpClient;
}

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/**
 * 会话写操作。
 *
 * 每个方法都生成新的 operationId：同一个逻辑操作重试必须复用同一个 id，
 * 所以重试由调用方（store）负责复用，这里每次调用都是新操作。
 */
export class SessionWriter {
  private readonly client: AcpClient;

  constructor(options: SessionWriterOptions) {
    this.client = options.client;
  }

  /** Only the named background process is affected; the parent turn keeps running. */
  async cancelTask(
    sessionId: string,
    taskId: string,
  ): Promise<SessionTask | null> {
    const result = record(
      await this.client.request('_monkeyai/session/task', {
        sessionId,
        taskId,
        action: 'cancel',
        _meta: { operationId: uuidV4() },
      }),
    );
    return normalizeSessionTasks([result?.task])[0] ?? null;
  }

  /** 与桌面端相同：空标题恢复自动命名；其余标题去除首尾空白。 */
  async rename(
    sessionId: string,
    value: string,
  ): Promise<{ title: string; titleSource?: string }> {
    const title = value.trim();
    if (title.length > 120) throw new Error(t('vx.titleTooLong'));
    const body = record(
      await this.client.request('_monkeyai/session/rename', {
        sessionId,
        title,
        _meta: { operationId: uuidV4() },
      }),
    );
    if (typeof body?.title !== 'string')
      throw new Error(t('vx.noUpdatedTitle'));
    return {
      title: body.title,
      ...(typeof body.titleSource === 'string'
        ? { titleSource: body.titleSource }
        : {}),
    };
  }

  /**
   * 发一条纯文本消息。
   *
   * 长请求：整轮结束才返回（模型思考 + 工具调用可能几分钟），
   * 所以 ACP 层把 session/prompt 放在 LONG_METHODS 里用 5 分钟超时。
   * 期间靠 session/update 通知渲染流式输出。
   */
  async prompt(sessionId: string, text: string): Promise<PromptResult> {
    const result = await this.client.request<unknown>('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text }],
      _meta: { operationId: uuidV4() },
    });
    const body = record(result);
    const usage = record(body?.usage);
    return {
      stopReason:
        typeof body?.stopReason === 'string' ? body.stopReason : 'unknown',
      usage: usage
        ? {
            inputTokens:
              typeof usage.inputTokens === 'number'
                ? usage.inputTokens
                : undefined,
            outputTokens:
              typeof usage.outputTokens === 'number'
                ? usage.outputTokens
                : undefined,
            totalTokens:
              typeof usage.totalTokens === 'number'
                ? usage.totalTokens
                : undefined,
          }
        : undefined,
    };
  }

  /**
   * 带附件发一条消息。
   *
   * 附件只能走队列：`session/prompt` 在远程会拒绝 `file:` 链接，
   * 必须先上传成槽位，再用 uploadId 引用。`sendIfIdle` 让空闲会话
   * 立即开始这一轮，行为与 prompt 一致；设备忙时则排进队列。
   *
   * 没有附件时也走这里——这就是「运行中继续输入并排队」的实现（T23）：
   * 队列由服务端持有，本轮结束后按顺序自动发出。
   *
   * @param id 队列项 id；调用方给一个就能在界面上跟踪与撤销这一项
   */
  async queueAdd(
    sessionId: string,
    text: string,
    attachments: { uploadId: string; name: string }[] = [],
    id: string = uuidV4(),
  ): Promise<{ id: string }> {
    await this.client.request('_monkeyai/session/queue', {
      sessionId,
      action: 'add',
      id,
      text,
      ...(attachments.length
        ? {
            attachments: attachments.map(item => ({
              uploadId: item.uploadId,
              name: item.name,
            })),
          }
        : {}),
      sendIfIdle: true,
      _meta: { operationId: uuidV4() },
    });
    return { id };
  }

  /**
   * 从队列里撤掉一条还没发出的消息。
   *
   * 只能撤自己刚排进去的：已经开跑的那条服务端会回 invalid_queue_item，
   * 界面上应当把它当成「已经发出去了」处理。
   *
   * **不带 `_meta.operationId`**：运行时只对 add / sendNow 记录持久操作，
   * 其余动作带了 operationId 会直接回 unsupported_operation——撤销表面成功、
   * 队列其实没动，下次读快照那条又回来了。
   */
  async queueRemove(sessionId: string, id: string): Promise<void> {
    await this.client.request('_monkeyai/session/queue', {
      sessionId,
      action: 'remove',
      id,
    });
  }

  /**
   * 调整排队顺序：把 id 挪到 beforeId 前面，null 表示挪到队尾。
   *
   * 同 queueRemove，不能带 operationId。
   */
  async queueMove(
    sessionId: string,
    id: string,
    beforeId: string | null,
  ): Promise<void> {
    await this.client.request('_monkeyai/session/queue', {
      sessionId,
      action: 'move',
      id,
      beforeId,
    });
  }

  /**
   * 立即发送某一条，不等排在前面的。
   *
   * 本轮还在跑时服务端把它插进这一轮（steer），空闲时直接开新一轮。
   * 这是手机上唯一「插队」的入口。
   */
  async queueSendNow(sessionId: string, id: string): Promise<void> {
    await this.client.request('_monkeyai/session/queue', {
      sessionId,
      action: 'sendNow',
      id,
    });
  }

  /**
   * 新建会话。
   *
   * `cwd: ''` 表示让执行设备自己建默认工作区；
   * `_meta.operationId` 是幂等键，重试必须复用（否则会建出重复会话）。
   */
  async create(
    options: {
      cwd?: string;
      model?: string;
      mode?: string;
      /** 所属项目；不传则服务端不归入任何项目 */
      projectId?: string;
      operationId?: string;
    } = {},
  ): Promise<NewSessionResult> {
    const result = await this.client.request<unknown>('session/new', {
      cwd: options.cwd ?? '',
      _meta: {
        operationId: options.operationId ?? uuidV4(),
        ...(options.model ? { model: options.model } : {}),
        ...(options.mode ? { mode: options.mode } : {}),
        /*
          只有带了 projectId，服务端才会把会话写进项目视图；
          它还会校验 project.cwd === cwd，多目录项目要传该任务的起始目录。
        */
        ...(options.projectId ? { projectId: options.projectId } : {}),
      },
    });
    const body = record(result);
    const meta = record(body?._meta);
    const sessionId = body?.sessionId;
    if (typeof sessionId !== 'string' || !sessionId) {
      throw new Error(t('vx.noSessionId'));
    }
    return {
      sessionId,
      cwd: typeof meta?.cwd === 'string' ? meta.cwd : '',
      contextWindow:
        typeof meta?.contextWindow === 'number'
          ? meta.contextWindow
          : undefined,
    };
  }

  /**
   * 取消当前这一轮。
   *
   * 新引擎带 executionId（或 preparationId）做条件取消，避免误停下一轮；
   * 但执行标识只能从状态通知里拿到，通知晚到或对端是旧引擎时它就是空的。
   * 那种情况下仍然发一次不带标识的取消——旧引擎只认这一种，
   * 新引擎也会按「当前这一轮」处理，比什么都不发好。
   */
  async cancel(sessionId: string, executionId?: string | null): Promise<void> {
    await this.client.request('session/cancel', {
      sessionId,
      _meta: {
        operationId: uuidV4(),
        ...(executionId ? { executionId } : {}),
      },
    });
  }

  /**
   * 取消一次还没开始的准备（`preparationId`）。
   *
   * 与 cancel 同一条 `session/cancel`，只是 _meta 里换成 preparationId：
   * 服务端要求两者二选一，同时给会回 invalid_cancel_target。
   */
  async cancelPreparation(
    sessionId: string,
    preparationId: string,
  ): Promise<void> {
    await this.client.request('session/cancel', {
      sessionId,
      _meta: { operationId: uuidV4(), preparationId },
    });
  }

  /**
   * 回答审批请求。
   *
   * answerId 与 _meta.operationId 相同：服务端按它去重，
   * 重复提交同一答案返回 already_resolved 而不是报错。
   */
  async answerPermission(
    request: PermissionRequest,
    optionId: string,
  ): Promise<void> {
    const answerId = uuidV4();
    await this.client.request(request.answerMethod ?? DEFAULT_ANSWER_METHOD, {
      sessionId: request.sessionId,
      requestId: request.requestId,
      interactionVersion: request.interactionVersion,
      answerId,
      response: { outcome: 'selected', optionId },
      _meta: { operationId: answerId },
    });
  }

  /** 回答提问；answers 是每题的选中项。 */
  async answerQuestion(
    request: QuestionRequest,
    answers: { header: string; question: string; selected: string[] }[],
  ): Promise<void> {
    const answerId = uuidV4();
    await this.client.request(request.answerMethod ?? DEFAULT_ANSWER_METHOD, {
      sessionId: request.sessionId,
      requestId: request.requestId,
      interactionVersion: request.interactionVersion,
      answerId,
      response: { answers },
      _meta: { operationId: answerId },
    });
  }

  /**
   * 归档或取消归档一个会话。
   *
   * 归档是「收起来」而不是删除：任务还在，展开归档区还能找回来，
   * 所以多选批量归档不需要二次确认。服务端在归档时同时取消置顶。
   */
  async archive(sessionId: string, archived = true): Promise<void> {
    await this.client.request('_monkeyai/session/flags', {
      sessionId,
      archived,
      _meta: { operationId: uuidV4() },
    });
  }

  /**
   * 置顶或取消置顶一个会话。
   *
   * 只发改置顶这一个键：归档请求会顺带清掉置顶，反过来置顶不能碰归档状态。
   * 置顶只影响列表排序，不打断正在跑的任务。
   */
  async setPinned(sessionId: string, pinned = true): Promise<void> {
    await this.client.request('_monkeyai/session/flags', {
      sessionId,
      pinned,
      _meta: { operationId: uuidV4() },
    });
  }

  /**
   * 告诉 runtime「这个任务最新一轮我已经看过了」。
   *
   * 已读是跨端共享的事实：写进去之后，别的端（桌面、平板）就不再把它标成未读。
   * 时刻由服务端盖章，这里只表达「看过」这件事，不带时间戳，避免多设备时钟打架。
   * 失败静默——已读只是提示，不能因为一次写失败就挡住读消息。
   */
  async markRead(sessionId: string): Promise<void> {
    await this.client.request('_monkeyai/session/flags', {
      sessionId,
      read: true,
      _meta: { operationId: uuidV4() },
    });
  }

  /**
   * 批量删除会话。
   *
   * 一次请求删多个：逐个发 `session/delete` 在中途失败时会留下一半删掉、
   * 一半没删的状态，用户看不出到底成了几条。服务端返回成功与失败清单，
   * 界面按清单汇报，不自己猜。
   */
  async deleteMany(
    sessionIds: string[],
    options: { deleteWorkspace?: boolean } = {},
  ): Promise<DeleteManyResult> {
    const result = await this.client.request<unknown>(
      '_monkeyai/sessions/delete',
      {
        sessionIds,
        ...(options.deleteWorkspace ? { deleteWorkspace: true } : {}),
        _meta: { operationId: uuidV4() },
      },
    );
    const body = record(result);
    const deleted = Array.isArray(body?.deleted)
      ? body!.deleted.filter((id): id is string => typeof id === 'string')
      : [];
    const failed: DeleteFailure[] = Array.isArray(body?.failed)
      ? body!.failed.flatMap(entry => {
          const item = record(entry);
          const sessionId = item?.sessionId;
          if (typeof sessionId !== 'string') return [];
          return [
            {
              sessionId,
              reason:
                typeof item?.reason === 'string' && item.reason
                  ? item.reason
                  : t('c7.deleteFailed'),
            },
          ];
        })
      : [];
    return { deleted, failed };
  }
}

/** 批量删除里一条失败的原因。 */
export interface DeleteFailure {
  sessionId: string;
  reason: string;
}

/** 批量删除的结果：服务端可能只删掉一部分。 */
export interface DeleteManyResult {
  deleted: string[];
  failed: DeleteFailure[];
}
