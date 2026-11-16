/**
 * [INPUT]: 依赖 `_monkeyai/session/queue` 的原始响应（get / session/state 通知里的快照）。
 * [OUTPUT]: 归一成界面直接可用的 QueueSnapshotView；结构不成立时返回 null，让调用方保持现状。
 * [POS]: 队列数据的唯一归一入口；store/chat 只认这里的形状，不直接读协议字段。
 * [PROTOCOL]: 队列由执行设备持有并落盘、按序调度，客户端只是镜像；
 *             协商 queueHTTP 的远程连接通知里只有 queueChanged，正文必须再 get 一次。
 */

import { t } from '../i18n';

/** 队列里一条待发消息。正文之外只保留展示需要的字段。 */
export interface QueuedMessageView {
  id: string;
  text: string;
  /** 附件名；服务端已把文件复制进工作区，手机端只用来提示「带了什么」 */
  attachments: string[];
  /**
   * 原生 steer 的提交状态。
   *
   * `pending`：已经插进本轮、等引擎回显；`unconfirmed`：提交了但结果未知。
   * 这两种条目服务端仍留在队列里，但正文已经由对话列表承载，不该再出现在排队条。
   */
  steer?: 'pending' | 'unconfirmed';
}

export interface QueueSnapshotView {
  /**
   * 服务端修订号。
   *
   * get 是异步的，两次请求的回包顺序不保证；比已应用的修订旧的回包必须丢弃，
   * 否则队列会来回跳。拿不到时为 null：旧 runtime 不带这个字段，此时不做去重。
   */
  eventSeq: number | null;
  paused: boolean;
  messages: QueuedMessageView[];
  /** 正在提交的那条；界面用它区分「排队中」与「正在发」 */
  submittingId: string | null;
  /**
   * 正在准备提交的那条独立标识。
   *
   * 停止按钮的兜底：还没拿到 executionId 时，服务端接受用 preparationId
   * 取消这一次准备（见 `session/cancel` 的 _meta）。
   */
  preparationId: string | null;
  /** 正在编辑的条目 id；编辑中的那条约会被服务端留在队首等人保存 */
  editingIds: string[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function attachmentsOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const names: string[] = [];
  for (const entry of value) {
    const row = asRecord(entry);
    if (!row) continue;
    // 名字缺失时也给一个占位，至少让用户知道这条带了附件
    names.push(textOf(row.name) || t('c7.attachmentLabel'));
  }
  return names;
}

/**
 * 把 `{ sessionId, queue, eventSeq }` 归一成快照。
 *
 * 缺 `queue.messages` 一律返回 null 而不是空队列：空数组是「服务端确认队列空了」，
 * 与「这条响应没看懂」必须分开——后者要是当成空队列，本地刚排的消息会被抹掉。
 */
export function normalizeQueueSnapshot(raw: unknown): QueueSnapshotView | null {
  const envelope = asRecord(raw);
  const queue = asRecord(envelope?.queue);
  if (!queue || !Array.isArray(queue.messages)) return null;

  const messages: QueuedMessageView[] = [];
  for (const entry of queue.messages) {
    const row = asRecord(entry);
    if (!row) continue;
    const id = textOf(row.id);
    if (!id) continue;
    const steer = asRecord(row.steer);
    const state = textOf(steer?.state);
    messages.push({
      id,
      text: textOf(row.text),
      attachments: attachmentsOf(row.attachments),
      ...(state === 'pending' || state === 'unconfirmed'
        ? { steer: state }
        : {}),
    });
  }

  const seq = envelope?.eventSeq;
  const eventSeq =
    typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 0
      ? seq
      : null;
  const submittingId = textOf(queue.submittingId);
  const preparationId = textOf(queue.preparationId);
  const editingIds = Array.isArray(queue.editingIds)
    ? queue.editingIds.filter((item): item is string => typeof item === 'string')
    : [];

  return {
    eventSeq,
    paused: queue.paused === true,
    messages,
    submittingId: submittingId || null,
    preparationId: preparationId || null,
    editingIds,
  };
}
