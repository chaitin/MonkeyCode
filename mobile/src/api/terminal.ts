/**
 * [INPUT]: 依赖 ACP 客户端的 `request`（连接由 store/sessions 提供）与 src/api/http 的错误类型。
 * [OUTPUT]: 封装 `_monkeyai/terminal/{list,get,open,close}` 四个方法、终端能力与状态校验、
 *           协议常量与错误码中文映射。
 * [POS]: 终端唯一的 ACP 协议出口；页面不自己拼方法名、不做字段兜底。
 * [PROTOCOL]: 字段与校验以 ../monkeyai-desktop/packages/protocol/src/terminal.ts 为准：
 *             身份是三段 UUID（sessionId + runtimeInstanceId + terminalId），
 *             get 不创建进程，open 必须带明确意图与槽位版本。
 */

import type { AcpClient } from '../services';
import { ApiError, ClientError } from './http';
import { t } from '../i18n';

/* ---------------- 协议常量 ---------------- */

export const TERMINAL_VERSION = 1;
export const TERMINAL_PROFILE = 'xterm6-unicode15-v2';
/** 客户端保留的回滚行数；服务端只保证这么多，界面不要无限增长。 */
export const TERMINAL_SCROLLBACK = 2000;
/** 单帧上限；输入与输出都按字节算，不能按字符长度。 */
export const TERMINAL_FRAME_BYTES = 32 * 1024;
export const TERMINAL_INPUT_BYTES = 16 * 1024;
export const TERMINAL_MAX_COLS = 500;
export const TERMINAL_MAX_ROWS = 300;
export const TERMINAL_DEFAULT_COLS = 80;
export const TERMINAL_DEFAULT_ROWS = 24;

/* ---------------- 类型 ---------------- */

export type TerminalPhase =
  | 'empty'
  | 'starting'
  | 'running'
  | 'closing'
  | 'exited'
  | 'closed'
  | 'failed';

export interface TerminalSize {
  cols: number;
  rows: number;
}

export interface TerminalController {
  attachmentId: string;
  name: string;
}

/**
 * 一个终端槽位的完整状态。
 *
 * `empty` 是「会话还没有终端」的唯一表示：此时没有 terminalId，也没有有效尺寸。
 */
export interface TerminalState extends TerminalSize {
  sessionId: string;
  runtimeInstanceId: string;
  slotRevision: number;
  state: TerminalPhase;
  deleting: boolean;
  terminalId?: string;
  title?: string;
  cwd?: string;
  shell?: string;
  initialSize: TerminalSize;
  createdAt?: string;
  exitCode?: number;
  firstSeq: number;
  lastSeq: number;
  lastError?: string;
  controlGeneration: number;
  controller?: TerminalController | null;
  controlPending?: boolean;
  outputTruncated?: boolean;
}

export interface TerminalList {
  runtimeInstanceId: string;
  activeCount: number;
  maxTerminals: number;
  items: TerminalState[];
}

export interface TerminalCapabilities {
  version: 1;
  profile: string;
  runtimeInstanceId: string;
  maxTerminals: number;
  maxAttachmentsPerTerminal: number;
  maxInputBytes: number;
}

export interface TerminalIdentity {
  sessionId: string;
  runtimeInstanceId: string;
  terminalId: string;
}

export interface TerminalOpen extends TerminalIdentity, TerminalSize {
  /** 打开前的槽位版本；并发打开靠它挡住 */
  expectedRevision: number;
}

/** 只需要 `request` 一个能力；页面不拿终端模块去连设备。 */
export type TerminalClient = Pick<AcpClient, 'request'>;

/* ---------------- 校验工具 ---------------- */

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SESSION_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;

const PHASES = new Set<TerminalPhase>([
  'empty',
  'starting',
  'running',
  'closing',
  'exited',
  'closed',
  'failed',
]);

function invalid(detail: string): ApiError {
  return new ApiError(ClientError.invalidResponse, 0, t('c7.terminalBadResponse', { detail }));
}

/** 本端参数不合法：请求没有发出去，和「发出去坏了」区分开。 */
function badRequest(detail: string): ApiError {
  return new ApiError('invalid_request', 0, detail);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

function isSessionId(value: unknown): value is string {
  return typeof value === 'string' && SESSION_ID_PATTERN.test(value);
}

/** 非负安全整数；`expectedRevision`、序号与版本号都归它管。 */
function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isSize(value: unknown): value is TerminalSize {
  const record = asRecord(value);
  if (!record) return false;
  const cols = record.cols;
  const rows = record.rows;
  return (
    typeof cols === 'number' &&
    Number.isSafeInteger(cols) &&
    cols >= 2 &&
    cols <= TERMINAL_MAX_COLS &&
    typeof rows === 'number' &&
    Number.isSafeInteger(rows) &&
    rows >= 1 &&
    rows <= TERMINAL_MAX_ROWS
  );
}

/** 导出给 transport 层复用：身份里的三个 id 都要求规范小写 UUID。 */
export function isTerminalUuid(value: unknown): value is string {
  return isUuid(value);
}

export function isTerminalSize(value: unknown): value is TerminalSize {
  return isSize(value);
}

/**
 * 校验能力的 `_meta.terminal` 声明。
 *
 * 字段缺失或版本不认识都返回 null：这代表「这台设备没有开启终端」，
 * 界面应直接给出说明，而不是一直等一个永远不来的连接。
 */
export function parseTerminalCapabilities(
  value: unknown,
): TerminalCapabilities | null {
  const record = asRecord(value);
  if (!record) return null;
  if (record.version !== TERMINAL_VERSION) return null;
  if (record.profile !== TERMINAL_PROFILE) return null;
  if (!isUuid(record.runtimeInstanceId)) return null;

  const maxTerminals = record.maxTerminals;
  const maxAttachments = record.maxAttachmentsPerTerminal;
  const maxInputBytes = record.maxInputBytes;
  if (
    typeof maxTerminals !== 'number' ||
    !Number.isSafeInteger(maxTerminals) ||
    maxTerminals < 1 ||
    maxTerminals > 8
  ) {
    return null;
  }
  if (
    typeof maxAttachments !== 'number' ||
    !Number.isSafeInteger(maxAttachments) ||
    maxAttachments < 1 ||
    maxAttachments > 4
  ) {
    return null;
  }
  if (
    typeof maxInputBytes !== 'number' ||
    !Number.isSafeInteger(maxInputBytes) ||
    maxInputBytes < 1 ||
    maxInputBytes > TERMINAL_INPUT_BYTES
  ) {
    return null;
  }

  return {
    version: TERMINAL_VERSION,
    profile: TERMINAL_PROFILE,
    runtimeInstanceId: record.runtimeInstanceId,
    maxTerminals,
    maxAttachmentsPerTerminal: maxAttachments,
    maxInputBytes,
  };
}

/** 从 initialize 的 `_meta` 里取终端能力；字段不存在即没有终端。 */
export function terminalCapability(
  meta: Record<string, unknown> | null | undefined,
): TerminalCapabilities | null {
  if (!meta || typeof meta !== 'object') return null;
  return parseTerminalCapabilities(meta.terminal);
}

/**
 * 校验单个终端状态。
 *
 * 规则与桌面端 `isTerminalState` 一致：
 * - empty 允许没有 terminalId / 尺寸；
 * - 其他状态必须有 terminalId、合法尺寸与 initialSize；
 * - 序号只允许 firstSeq <= lastSeq + 1。
 */
export function parseTerminalState(value: unknown): TerminalState | null {
  const record = asRecord(value);
  if (!record) return null;
  if (!isUuid(record.runtimeInstanceId)) return null;
  if (!isSessionId(record.sessionId)) return null;
  if (!isCount(record.slotRevision)) return null;
  if (typeof record.deleting !== 'boolean') return null;

  const phase = record.state;
  if (typeof phase !== 'string' || !PHASES.has(phase as TerminalPhase)) {
    return null;
  }

  const terminalId = record.terminalId;
  if (phase !== 'empty' && !isUuid(terminalId)) return null;
  if (phase !== 'empty' && (!isSize(record) || !isSize(record.initialSize))) {
    return null;
  }

  const firstSeq = record.firstSeq;
  const lastSeq = record.lastSeq;
  if (!isCount(firstSeq) || !isCount(lastSeq) || firstSeq > lastSeq + 1) {
    return null;
  }
  if (!isCount(record.controlGeneration)) return null;

  const controller = record.controller;
  let controllerRecord: Record<string, unknown> | null = null;
  if (controller !== undefined && controller !== null) {
    controllerRecord = asRecord(controller);
    if (!controllerRecord) return null;
    if (!isUuid(controllerRecord.attachmentId)) return null;
    if (typeof controllerRecord.name !== 'string') return null;
  }

  const optionalString = (key: string): string | undefined =>
    typeof record[key] === 'string' ? (record[key] as string) : undefined;
  if (record.exitCode !== undefined && !Number.isSafeInteger(record.exitCode)) {
    return null;
  }

  const size: TerminalSize =
    isSize(record) && isSize(record.initialSize)
      ? { cols: record.cols as number, rows: record.rows as number }
      : { cols: TERMINAL_DEFAULT_COLS, rows: TERMINAL_DEFAULT_ROWS };

  const state: TerminalState = {
    sessionId: record.sessionId,
    runtimeInstanceId: record.runtimeInstanceId,
    slotRevision: record.slotRevision,
    state: phase as TerminalPhase,
    deleting: record.deleting,
    cols: size.cols,
    rows: size.rows,
    initialSize: isSize(record.initialSize)
      ? { cols: record.initialSize.cols, rows: record.initialSize.rows }
      : size,
    firstSeq,
    lastSeq,
    controlGeneration: record.controlGeneration as number,
  };

  if (isUuid(terminalId)) state.terminalId = terminalId;
  const title = optionalString('title');
  if (title !== undefined) state.title = title;
  const cwd = optionalString('cwd');
  if (cwd !== undefined) state.cwd = cwd;
  const shell = optionalString('shell');
  if (shell !== undefined) state.shell = shell;
  const createdAt = optionalString('createdAt');
  if (createdAt !== undefined) state.createdAt = createdAt;
  const lastError = optionalString('lastError');
  if (lastError !== undefined) state.lastError = lastError;
  if (typeof record.exitCode === 'number') state.exitCode = record.exitCode;

  if (controllerRecord) {
    state.controller = {
      attachmentId: controllerRecord.attachmentId as string,
      name: controllerRecord.name as string,
    };
  } else if (controller === null) {
    state.controller = null;
  }

  if (typeof record.controlPending === 'boolean') {
    state.controlPending = record.controlPending;
  }
  if (typeof record.outputTruncated === 'boolean') {
    state.outputTruncated = record.outputTruncated;
  }

  return state;
}

/* ---------------- 四个方法 ---------------- */

/** 列执行设备上占用名额的终端；没有会话过滤，界面用于判断是否达上限。 */
export async function listTerminals(
  client: TerminalClient,
): Promise<TerminalList> {
  const result = await client.request<unknown>('_monkeyai/terminal/list', {});
  const record = asRecord(result);
  if (!record) throw invalid(t('api.term.badListResult'));
  if (!isUuid(record.runtimeInstanceId)) throw invalid(t('api.term.badInstanceId'));
  if (!isCount(record.maxTerminals) || record.maxTerminals < 1 || record.maxTerminals > 8) {
    throw invalid(t('api.term.badMax'));
  }
  if (!isCount(record.activeCount)) throw invalid(t('api.term.badActiveCount'));
  if (!Array.isArray(record.items)) throw invalid(t('api.term.badItems'));

  const items: TerminalState[] = [];
  for (const raw of record.items) {
    const item = parseTerminalState(raw);
    // 单个坏条目只丢自己：一个槽位坏了不该让所有终端都看不见
    if (item) items.push(item);
  }

  return {
    runtimeInstanceId: record.runtimeInstanceId,
    activeCount: record.activeCount,
    maxTerminals: record.maxTerminals,
    items,
  };
}

export interface GetTerminalParams {
  sessionId: string;
}

/**
 * 读会话默认终端，不创建进程。
 *
 * 「没有终端」用 state 为 empty 的槽位表示：它不是错误，而且带着 slotRevision，
 * open 必须回传这个版本才能挡住并发创建。服务端返回 null 时同样视为没有终端。
 */
export async function getTerminal(
  client: TerminalClient,
  params: GetTerminalParams,
): Promise<TerminalState | null> {
  if (!isSessionId(params.sessionId)) throw badRequest(t('api.shared.missingSessionId'));

  const result = await client.request<unknown>('_monkeyai/terminal/get', {
    sessionId: params.sessionId,
  });
  if (result === null || result === undefined) return null;

  const state = parseTerminalState(result);
  if (!state) throw invalid(t('api.term.badGetResult'));
  if (state.sessionId !== params.sessionId) throw invalid(t('api.term.sessionMismatch'));
  return state;
}

/** 槽位里是否有一个真实终端；empty 只是「还没打开」。 */
export function hasTerminal(
  state: TerminalState | null,
): state is TerminalState {
  return state !== null && state.state !== 'empty' && state.terminalId !== undefined;
}

export type OpenTerminalParams = TerminalOpen;

/** 按明确意图创建终端；terminalId 由客户端生成，重试时复用同一个。 */
export async function openTerminal(
  client: TerminalClient,
  params: OpenTerminalParams,
): Promise<TerminalState> {
  if (!isSessionId(params.sessionId)) throw badRequest(t('api.shared.missingSessionId'));
  if (!isUuid(params.runtimeInstanceId)) throw badRequest(t('api.term.badInstanceId'));
  if (!isUuid(params.terminalId)) throw badRequest(t('api.term.badTerminalId'));
  if (!isCount(params.expectedRevision)) throw badRequest(t('api.term.badRevision'));
  if (!isSize(params)) throw badRequest(t('api.term.badSize'));

  const request: TerminalOpen = {
    sessionId: params.sessionId,
    runtimeInstanceId: params.runtimeInstanceId,
    terminalId: params.terminalId,
    expectedRevision: params.expectedRevision,
    cols: params.cols,
    rows: params.rows,
  };
  const result = await client.request<unknown>('_monkeyai/terminal/open', request);
  const state = parseTerminalState(result);
  if (!state) throw invalid(t('api.term.badOpenResult'));
  if (state.terminalId !== request.terminalId) throw invalid(t('api.term.openOtherId'));
  return state;
}

/** 只结束指定 runtime 实例里的指定终端；其他会话的同名终端不受影响。 */
export async function closeTerminal(
  client: TerminalClient,
  params: TerminalIdentity,
): Promise<TerminalState> {
  if (!isSessionId(params.sessionId)) throw badRequest(t('api.shared.missingSessionId'));
  if (!isUuid(params.runtimeInstanceId)) throw badRequest(t('api.term.badInstanceId'));
  if (!isUuid(params.terminalId)) throw badRequest(t('api.term.badTerminalId'));

  const result = await client.request<unknown>('_monkeyai/terminal/close', {
    sessionId: params.sessionId,
    runtimeInstanceId: params.runtimeInstanceId,
    terminalId: params.terminalId,
  });
  const state = parseTerminalState(result);
  if (!state) throw invalid(t('api.term.badCloseResult'));
  return state;
}

/* ---------------- 文案 ---------------- */

const ERROR_TEXT: Record<string, () => string> = {
  terminal_unavailable: () => t('api.term.unavailable'),
  terminal_limit_reached: () => t('api.term.limitReached'),
  terminal_not_found: () => t('api.term.notFound'),
  terminal_stale_instance: () => t('api.term.staleInstance'),
  terminal_history_lost: () => t('api.term.historyLost'),
  terminal_starting: () => t('api.term.starting'),
  terminal_conflict: () => t('api.term.conflict'),
  terminal_control_changed: () => t('api.term.controlChanged'),
  terminal_closed: () => t('api.term.closed'),
  terminal_invalid_frame: () => t('api.term.invalidFrame'),
  terminal_invalid_sequence: () => t('api.term.invalidSequence'),
  terminal_invalid_input: () => t('api.term.invalidInput'),
  invalid_response: () => t('api.term.invalid_response'),
  invalid_request: () => t('api.term.invalid_request'),
  network_error: () => t('api.term.network_error'),
  request_timeout: () => t('api.term.request_timeout'),
  acp_not_connected: () => t('api.term.acp_not_connected'),
  acp_connection_closed: () => t('api.term.acp_connection_closed'),
  acp_request_timeout: () => t('api.term.acp_request_timeout'),
  acp_no_ticket: () => t('api.term.acp_no_ticket'),
  device_offline: () => t('api.term.device_offline'),
};

/** 错误 → 能直接显示的中文；未收录的码保留原始 message。 */
export function describeTerminalError(error: unknown): string {
  if (error instanceof ApiError) {
    return ERROR_TEXT[error.code]?.() ?? error.message ?? t('api.term.failed');
  }
  // 服务端把具体原因放在 JSON-RPC error.data.reason 里，code 只是 -32602
  const reason = (error as { data?: { reason?: unknown } } | null)?.data?.reason;
  if (typeof reason === 'string' && ERROR_TEXT[reason]) return ERROR_TEXT[reason]();
  const candidate = (error as { code?: unknown } | null)?.code;
  if (typeof candidate === 'string' && ERROR_TEXT[candidate]) {
    return ERROR_TEXT[candidate]();
  }
  if (error instanceof Error && error.message) return error.message;
  return t('api.term.failed');
}
