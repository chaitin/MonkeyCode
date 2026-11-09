/**
 * [INPUT]: 依赖注入的 AcpClient 与 src/session/writer。
 * [OUTPUT]: 把服务端的交互请求归一成界面可用的对象并应答。
 * [POS]: 审批与提问的桥；断线或超时时用 cancelled 兜底，避免整轮挂死。
 * [PROTOCOL]: 服务端发起的是 JSON-RPC 请求（带 id），必须应答，见调研文档 §8.7。
 *             两种下发方式：标准方法自带正文；`_monkeyai/session/interaction/request`
 *             只带引用，正文要按引用再读一次（loadBody）。
 */

import { createLogger, describeError } from '../lib/log';
import type { AcpClient } from '../services';
import type {
  PermissionOption,
  PermissionRequest,
  QuestionItem,
  QuestionRequest,
} from '../types';

const log = createLogger('interaction');

/** 服务端请求的方法名。实测这两个都会出现。 */
const METHOD_PERMISSION = 'session/request_permission';
const METHOD_QUESTION = '_monkeyai/session/question';
const METHOD_INTERACTION = '_monkeyai/session/interaction/request';

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

const PERMISSION_KINDS: PermissionOption['kind'][] = [
  'allow_once',
  'allow_always',
  'reject_once',
  'reject_always',
];

/** 归一审批请求；字段缺失就返回 null，让调用方走兜底应答。 */
export function normalizePermission(
  params: unknown,
  rpcId: number | string,
): PermissionRequest | null {
  const body = record(params);
  if (!body) return null;
  const sessionId = str(body.sessionId);
  const meta = record(body._meta);
  const requestId = str(meta?.requestId) ?? str(body.requestId);
  const interactionVersion = str(meta?.interactionVersion);
  const answerMethod = str(meta?.answerMethod) ?? str(body.answerMethod);
  const toolCall = record(body.toolCall);
  if (!sessionId || !requestId || !toolCall) return null;
  // request_permission 是标准方法，服务端可能不带 _meta，此时用 rpcId 当版本。
  // 实测带 _meta.interactionVersion 的情况居多，但缺了不能直接拒绝：
  // 拒绝会导致没有应答，整轮挂死。
  const version = interactionVersion ?? String(rpcId);

  const rawOptions = Array.isArray(body.options) ? body.options : [];
  const options: PermissionOption[] = [];
  for (const item of rawOptions) {
    const option = record(item);
    const optionId = str(option?.optionId);
    const kind = option?.kind;
    if (!optionId) continue;
    if (!PERMISSION_KINDS.includes(kind as PermissionOption['kind'])) continue;
    options.push({
      optionId,
      name: str(option?.name) ?? optionId,
      kind: kind as PermissionOption['kind'],
    });
  }
  if (options.length === 0) return null;

  return {
    rpcId,
    sessionId,
    requestId,
    interactionVersion: version,
    answerMethod,
    toolCall: {
      toolCallId: str(toolCall.toolCallId) ?? '',
      title: str(toolCall.title),
    },
    options,
  };
}

/** 归一提问请求；结构与 permission 不同，选项是 label，不是 optionId。 */
export function normalizeQuestion(
  params: unknown,
  rpcId: number | string,
): QuestionRequest | null {
  const body = record(params);
  if (!body) return null;
  const sessionId = str(body.sessionId);
  const meta = record(body._meta);
  const requestId = str(meta?.requestId) ?? str(body.requestId);
  const interactionVersion = str(meta?.interactionVersion);
  const answerMethod = str(meta?.answerMethod) ?? str(body.answerMethod);
  if (!sessionId || !requestId) return null;

  const rawQuestions = Array.isArray(body.questions) ? body.questions : [];
  const questions: QuestionItem[] = [];
  for (const item of rawQuestions) {
    const question = record(item);
    const text = str(question?.question);
    if (!text) continue;
    const rawOptions = Array.isArray(question?.options) ? question.options : [];
    const options: { label: string; description?: string }[] = [];
    for (const option of rawOptions) {
      const opt = record(option);
      const label = str(opt?.label);
      if (!label) continue;
      const description = str(opt?.description);
      options.push(description ? { label, description } : { label });
    }
    questions.push({
      question: text,
      header: str(question?.header) ?? '',
      options,
      multiSelect: question?.multiSelect === true,
    });
  }
  if (questions.length === 0) return null;

  return {
    rpcId,
    sessionId,
    requestId,
    interactionVersion: interactionVersion ?? String(rpcId),
    answerMethod,
    questions,
  };
}

/**
 * `_monkeyai/session/interaction/request` 的请求体只有引用。
 *
 * 判定条件：带 requestId 与 kind，但**没有** questions / toolCall。
 * 后者说明正文已随请求下发（标准 permission 方法、老版 question 方法），
 * 不需要再读一次。
 */
export interface InteractionRef {
  sessionId: string;
  requestId: string;
  interactionVersion: string;
  deliveryId: string;
  kind: 'permission' | 'question';
  answerMethod?: string;
  rpcId: number | string;
}

export function parseInteractionRef(
  params: unknown,
  rpcId: number | string,
): InteractionRef | null {
  const body = record(params);
  if (!body) return null;
  const sessionId = str(body.sessionId);
  const meta = record(body._meta);
  const requestId = str(body.requestId) ?? str(meta?.requestId);
  const kind = body.kind;
  if (!sessionId || !requestId) return null;
  if (kind !== 'permission' && kind !== 'question') return null;
  // 正文已经在请求里了，不用再读
  if (body.questions !== undefined || body.toolCall !== undefined) return null;
  const deliveryId = str(body.deliveryId) ?? requestId;
  const interactionVersion =
    str(body.interactionVersion) ??
    str(meta?.interactionVersion) ??
    String(rpcId);
  return {
    sessionId,
    requestId,
    interactionVersion,
    deliveryId,
    kind,
    answerMethod: str(meta?.answerMethod) ?? str(body.answerMethod),
    rpcId,
  };
}

/**
 * 把读回来的正文补上引用字段后归一。
 *
 * 正文里的 params 通常不带 sessionId / requestId（它们只在引用里），
 * 所以这里把引用合进去再交给 normalize*，否则两个归一函数都会判定缺字段。
 */
export function normalizeFromBody(
  ref: InteractionRef,
  body: Record<string, unknown>,
): { kind: 'permission'; value: PermissionRequest } | { kind: 'question'; value: QuestionRequest } | null {
  const merged = {
    ...body,
    sessionId: ref.sessionId,
    requestId: ref.requestId,
    interactionVersion: ref.interactionVersion,
    _meta: {
      ...(record(body._meta) ?? {}),
      requestId: ref.requestId,
      interactionVersion: ref.interactionVersion,
      ...(ref.answerMethod ? { answerMethod: ref.answerMethod } : {}),
    },
  };
  if (ref.kind === 'question') {
    const value = normalizeQuestion(merged, ref.rpcId);
    return value ? { kind: 'question', value } : null;
  }
  const value = normalizePermission(merged, ref.rpcId);
  return value ? { kind: 'permission', value } : null;
}

export type InteractionSink = (
  request: { kind: 'permission'; value: PermissionRequest } | { kind: 'question'; value: QuestionRequest },
) => void;

export interface InteractionBridgeOptions {
  client: AcpClient;
  /** 只处理当前会话的请求；返回 false 的请求直接兜底应答 */
  accept: (sessionId: string) => boolean;
  onRequest: InteractionSink;
  /**
   * 按引用读正文。
   *
   * 缺席时对「只带引用」的请求只能兜底取消——这正是 AskUserQuestion
   * 一直显示「运行中」的原因（以前没实现这一步）。
   */
  loadBody?: (ref: InteractionRef) => Promise<Record<string, unknown>>;
}

/**
 * 订阅服务端请求并交给界面。
 *
 * 两条兜底：
 * 1. 不属于当前会话 / 结构不认识 → 立刻 cancelled，不能让服务端等。
 * 2. 界面长时间不回答 → 由 store 的超时兜底（这里只管转发）。
 */
export class InteractionBridge {
  private readonly client: AcpClient;
  private readonly accept: (sessionId: string) => boolean;
  private readonly onRequest: InteractionSink;
  private readonly loadBody?: (ref: InteractionRef) => Promise<Record<string, unknown>>;
  private unsubscribe: (() => void) | null = null;

  constructor(options: InteractionBridgeOptions) {
    this.client = options.client;
    this.accept = options.accept;
    this.onRequest = options.onRequest;
    this.loadBody = options.loadBody;
  }

  start(): void {
    if (this.unsubscribe) return;
    this.unsubscribe = this.client.onServerRequest((method, params, rpcId) => {
      log.info('服务端请求', { method });
      try {
        this.dispatch(method, params, rpcId);
      } catch (error) {
        log.error('处理服务端请求失败，兜底取消', describeError(error));
        this.client.cancelServerRequest(rpcId);
      }
    });
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  private dispatch(method: string, params: unknown, rpcId: number | string): void {
    if (method === METHOD_PERMISSION) {
      const value = normalizePermission(params, rpcId);
      if (value) {
        if (!this.accept(value.sessionId)) return this.cancel(rpcId, method);
        this.onRequest({ kind: 'permission', value });
        return;
      }
      // 标准方法也可能只给引用（服务端版本不同），继续按引用读
    }
    if (
      method === METHOD_QUESTION ||
      method === METHOD_INTERACTION ||
      method === METHOD_PERMISSION
    ) {
      const value = normalizeQuestion(params, rpcId);
      if (value) {
        if (!this.accept(value.sessionId)) return this.cancel(rpcId, method);
        this.onRequest({ kind: 'question', value });
        return;
      }
      const ref = parseInteractionRef(params, rpcId);
      if (ref) return this.resolveByRef(ref, method);
    }
    // 其他服务端请求一律兜底，避免整轮挂死
    this.cancel(rpcId, method);
  }

  /**
   * 只有引用时：先读正文，再交给界面。
   *
   * 读取失败必须兜底取消，不能让服务端一直等——
   * 那一轮会停在「运行中」，用户看到的是一个永远不动的工具调用。
   */
  private resolveByRef(ref: InteractionRef, method: string): void {
    if (!this.accept(ref.sessionId)) return this.cancel(ref.rpcId, method);
    if (!this.loadBody) {
      log.warn('交互请求只有引用，但没有读取正文的通道', { kind: ref.kind });
      return this.cancel(ref.rpcId, method);
    }
    this.loadBody(ref)
      .then(body => {
        const result = normalizeFromBody(ref, body);
        if (!result) {
          log.warn('交互正文结构不认识', { kind: ref.kind });
          return this.cancel(ref.rpcId, method);
        }
        this.onRequest(result);
      })
      .catch(error => {
        log.warn('读取交互正文失败，兜底取消', describeError(error));
        this.cancel(ref.rpcId, method);
      });
  }

  private cancel(rpcId: number | string, method: string): void {
    log.warn('兜底应答 cancelled', { method });
    this.client.cancelServerRequest(rpcId);
  }
}
