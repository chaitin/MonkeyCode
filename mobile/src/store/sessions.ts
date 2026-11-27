/**
 * [INPUT]: 依赖 src/store/devices 的票据入口、src/acp/client 的 WebSocket 客户端与 src/session/service。
 * [OUTPUT]: 提供按设备共享的 ACP 运行时、useSessions 钩子：列表以 runtime 的摘要广播被动更新为主，慢速兜底轮询补归档／置顶与断线缺口，收到删除广播即时移出。
 * [POS]: 会话列表状态的唯一来源，同时是会话 ACP 连接的登记处（聊天页复用同一条连接）。
 * [PROTOCOL]: 连接阶段与 stale 阈值见 docs/IMPLEMENTATION-PLAN.md 13.4；列表形状见 IMPLEMENTATION-NOTES 4.4。
 */

import { codeOf, createLogger, describeError } from '../lib/log';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { WebSocketAcpClient, type AcpFault } from '../acp/client';
import { ApiError } from '../api/http';
import { logEvent } from '../log';
import type { AcpClient, SessionService } from '../services';
import { AcpSessionService } from '../session/service';
import { normalizeSessionSummaryPatch } from '../session/normalize';
import { ModelService } from '../session/models';
import { SessionWriter } from '../session/writer';
import type { ConnectionPhase, SessionStatus, SessionSummary } from '../types';
import { showToast } from '../ui/toast';
import {
  loadSessions as loadArchivedSessions,
  saveSessions as saveArchivedSessions,
} from './archive';
import { ensureRuntimeBridge } from './bridge-registry';
import { t } from '../i18n';
import {
  archiveScopeFor,
  deviceOnlineState,
  deviceRemoteDisabled,
  deviceService,
} from './devices';

/** 连接阶段轮询间隔：AcpClient 不提供阶段事件，只能定时取快照。 */
const log = createLogger('sessions');

export const SESSION_PHASE_POLL_MS = 2_000;

/**
 * 列表的兜底全量刷新间隔。
 *
 * 列表主要靠 `_monkeyai/session/state` 被动更新：runtime 只在轮次结束或
 * 状态／任务／专家／目标变化时广播摘要，流式 delta 不触发，所以任务顺序
 * 不会随多个任务并行输出而抖动。
 *
 * 保留慢速轮询是为了补三个缺口：
 * 1. 归档与置顶不在 runtime 的广播 gate 里，别的端改了这里收不到；
 * 2. 后台被系统冻结期间的通知会丢，回到前台必须整份对齐一次；
 * 3. 新装或换设备时列表从缓存起步，需要一次权威快照。
 *
 * 15 秒 → 2 分钟的取舍：被动通道已覆盖绝大多数变化，兜底只负责「最终一致」。
 * 轮询过快会把 runtime 里被 delta 刷新的 updatedAt 重新拉回列表，
 * 排序抖动的问题就又回来了。
 */
export const SESSION_LIST_REFRESH_MS = 120_000;
/**
 * 最后一个引用释放后延迟多久才真正断开。
 * 列表页 → 聊天页是卸载旧页再挂载新页，中间有一段 refs 为 0；
 * 立刻断开会让每次进会话都重连一次（几百毫秒 + 重新 initialize）。
 */
export const RUNTIME_LINGER_MS = 5_000;
/** 超过此时长未成功刷新即视为 stale。 */
export const SESSIONS_STALE_MS = 60_000;

/** 断网错误码：与 ApiError 的 network/timeout 对应，出现即按断线处理。 */
const OFFLINE_CODES = new Set(['network_error', 'request_timeout']);

export interface SessionsError {
  code: string;
  message: string;
}

export interface SessionsSnapshot {
  sessions: SessionSummary[];
  loading: boolean;
  error: SessionsError | null;
  phase: ConnectionPhase;
  /** 连接不可用（非 idle/ready），界面显示顶部黄条 */
  offline: boolean;
  stale: boolean;
  updatedAt: number | null;
  /** 正在新建会话；新建按钮据此禁用 */
  creating: boolean;
  /**
   * 连接失败的原因码。
   *
   * 界面据此区分「连不上服务器」与「设备离线」——两者给用户的建议不同，
   * 统一说「连接已断开」会让人去修错的地方。
   */
  linkReason: string | undefined;
  /**
   * 列表来自本机缓存。
   *
   * 设备离线时进不了 ACP，列表页只能拿上次拉到的快照；
   * 界面据此显示「当前设备离线」而不是把空列表当成「没有任务」。
   */
  fromCache: boolean;
}

/* ---------------- 运行时（每台设备一条 ACP 连接） ---------------- */

export interface SessionRuntime {
  machineId: string;
  client: AcpClient;
  service: SessionService;
  /** 写操作（发送/新建/取消/应答）；与 service 共用同一条 ACP 连接 */
  writer: SessionWriter;
  /** 模型目录与切换；目录缓存在这一层，避免每次开下拉都拉整个 config */
  models: ModelService;
  /** 进行中的 connect；并发调用共享同一个 Promise */
  connect: Promise<void> | null;
  /** 引用计数：列表页与聊天页可能同时持有 */
  refs: number;
  /** refs 归零后的延迟断开计时器 */
  linger: ReturnType<typeof setTimeout> | null;
}

export interface SessionRuntimeDeps {
  createClient(machineId: string): AcpClient;
  createService(machineId: string, client: AcpClient): SessionService;
  createWriter(machineId: string, client: AcpClient): SessionWriter;
  createModels(machineId: string, client: AcpClient): ModelService;
}

/** 握手被服务端按普通 HTTP 拒掉的两个码：数据流根本没起来，不是设备问题。 */
const HANDSHAKE_FAULT_CODES = new Set([
  'handshake_rejected',
  'handshake_origin_port',
]);

/**
 * 同一次故障只弹一条 toast。
 *
 * 重进页面、切换设备都会重新建连，同一个 403 会反复回来；
 * 每次都弹会把界面刷满，而用户能做的事并没有变。
 */
let lastFaultKey: string | null = null;

/** 测试用：清掉去重记忆。 */
export function resetLinkFaultForTests(): void {
  lastFaultKey = null;
}

/**
 * 数据流连接失败的提示。
 *
 * 只在握手被拒时弹：这一类用户界面上看不到任何线索（连接从没建立，
 * 没有阶段可挂横幅），而原因完全在服务器配置（来源白名单 / 端口），
 * 不说明白用户无从下手。设备离线、网络不通已经有横幅，不再叠 toast。
 */
function reportLinkFault(fault: AcpFault): void {
  if (!HANDSHAKE_FAULT_CODES.has(fault.code)) return;
  const key = `${fault.machineId}#${fault.code}#${fault.status ?? ''}`;
  if (key === lastFaultKey) return;
  lastFaultKey = key;
  logEvent('link.fault.toast', 'warn', {
    scope: 'sessions',
    code: fault.code,
    status: fault.status ?? null,
  });
  showToast(
    fault.code === 'handshake_origin_port'
      ? t('link.dataStreamOriginPort')
      : t('link.dataStreamRejected', { status: String(fault.status ?? 403) }),
  );
}

function defaultDeps(): SessionRuntimeDeps {
  return {
    createClient: machineId =>
      new WebSocketAcpClient({
        ticketProvider: () => deviceService.ticket(machineId),
        onFault: reportLinkFault,
      }),
    createService: (_machineId, client) =>
      new AcpSessionService({
        client,
        getTicket: () => deviceService.ticket(_machineId),
      }),
    createWriter: (_machineId, client) => new SessionWriter({ client }),
    createModels: (_machineId, client) => new ModelService({ client }),
  };
}

let deps: SessionRuntimeDeps = defaultDeps();
const runtimes = new Map<string, SessionRuntime>();

/**
 * 拿（必要时创建）该设备的运行时，并加一个引用。
 * 调用方用完必须 releaseRuntime，否则连接不会被回收。
 */
export function acquireRuntime(machineId: string): SessionRuntime {
  const existing = runtimes.get(machineId);
  if (existing) {
    // 取消待执行的延迟断开，复用现有连接
    if (existing.linger !== null) {
      clearTimeout(existing.linger);
      existing.linger = null;
    }
    existing.refs += 1;
    return existing;
  }
  const client = deps.createClient(machineId);
  const runtime: SessionRuntime = {
    machineId,
    client,
    service: deps.createService(machineId, client),
    writer: deps.createWriter(machineId, client),
    models: deps.createModels(machineId, client),
    connect: null,
    refs: 1,
    linger: null,
  };
  runtimes.set(machineId, runtime);
  return runtime;
}

/**
 * 释放引用。减到 0 后延迟 RUNTIME_LINGER_MS 才断开：
 * 页面切换期间 refs 会短暂归零，立即断开等于每次进会话都重连。
 */
export function releaseRuntime(machineId: string): void {
  const runtime = runtimes.get(machineId);
  if (!runtime) return;
  runtime.refs -= 1;
  if (runtime.refs > 0) return;
  if (runtime.linger !== null) return;

  runtime.linger = setTimeout(() => {
    runtime.linger = null;
    // 期间若又被取用（refs > 0），保持连接
    if (runtime.refs > 0) return;
    runtimes.delete(machineId);
    runtime.client.disconnect().catch(() => undefined);
  }, RUNTIME_LINGER_MS);
}

/** 等待客户端自己完成握手的最长时间；超时后由调用方报错、轮询兜底。 */
export const CONNECT_WAIT_MS = 12_000;
/** 等待期间的阶段检查间隔。 */
const CONNECT_WAIT_POLL_MS = 200;

/**
 * 等客户端离开 connecting/reconnecting。
 *
 * AcpClient 首次 connect 失败会 reject，但后台仍按退避重试；
 * 此时再调一次 connect 会把退避中的传输拆掉重来，所以改为等。
 */
async function waitForSettled(runtime: SessionRuntime): Promise<void> {
  const deadline = Date.now() + CONNECT_WAIT_MS;
  while (Date.now() < deadline) {
    const phase = runtime.client.phase();
    if (phase === 'ready' || phase === 'failed' || phase === 'idle') return;
    await new Promise<void>(resolve =>
      setTimeout(resolve, CONNECT_WAIT_POLL_MS),
    );
  }
}

/**
 * 确保连接可用。
 * 并发调用共享同一次 connect；已 ready 直接返回，正在握手则等它出结果，
 * 只有 idle/failed 才重新发起（connect 会拆掉旧传输，不能乱调）。
 */
export async function ensureConnected(
  runtime: SessionRuntime,
  options: { force?: boolean } = {},
): Promise<void> {
  const phase = runtime.client.phase();
  if (phase === 'ready') return;
  /*
    正在握手时不打断。但后台或系统选择器返回时，socket 往往已经关闭，
    只剩一段退避等待；force 会跳过等待立即重连，避免上传/刷新先撞上
    acp_not_connected。
  */
  if (phase === 'connecting' || (phase === 'reconnecting' && !options.force)) {
    await waitForSettled(runtime);
    return;
  }
  if (runtime.connect) return runtime.connect;
  const attempt = runtime.client.connect(runtime.machineId).finally(() => {
    if (runtime.connect === attempt) runtime.connect = null;
  });
  runtime.connect = attempt;
  return attempt;
}

/** 该设备当前是否有存活运行时（测试用）。 */
export function hasRuntime(machineId: string): boolean {
  return runtimes.has(machineId);
}

/** 测试注入：替换客户端与服务工厂，并清空现有运行时。 */
export function setSessionRuntimeDeps(next: SessionRuntimeDeps | null): void {
  for (const runtime of runtimes.values()) {
    if (runtime.linger !== null) clearTimeout(runtime.linger);
    runtime.client.disconnect().catch(() => undefined);
  }
  runtimes.clear();
  deps = next ?? defaultDeps();
}

/* ---------------- 列表状态 ---------------- */

interface SessionsState {
  machineId: string | null;
  sessions: SessionSummary[];
  loading: boolean;
  error: SessionsError | null;
  phase: ConnectionPhase;
  updatedAt: number | null;
  /** 当前列表来自本机缓存（设备离线时），不是刚拉到的 */
  fromCache: boolean;
  /** 连接失败的原因码；连上后清空 */
  linkReason: string | undefined;
  /**
   * 正在新建会话。
   *
   * 放在 store 而不是某个页面的 useState 里：新建按钮在底部 tab 栏，
   * 而 tab 栏由 App 渲染，拿不到列表页的内部状态。
   */
  creating: boolean;
}

const state: SessionsState = {
  machineId: null,
  sessions: [],
  loading: false,
  error: null,
  phase: 'idle',
  updatedAt: null,
  fromCache: false,
  linkReason: undefined,
  creating: false,
};

const listeners = new Set<() => void>();
let pollTimer: ReturnType<typeof setInterval> | null = null;
let inflight: Promise<void> | null = null;
/** 当前订阅对应的运行时；只在有订阅者时存在 */
let active: SessionRuntime | null = null;

function emit(): void {
  for (const listener of [...listeners]) listener();
}

function toError(error: unknown): SessionsError {
  if (error instanceof ApiError) {
    return { code: error.code, message: error.message };
  }
  const message =
    error instanceof Error && error.message ? error.message : 'unknown_error';
  return { code: 'unknown_error', message };
}

function snapshot(): SessionsSnapshot {
  const phase = state.phase;
  return {
    sessions: state.sessions,
    loading: state.loading,
    error: state.error,
    phase,
    offline:
      phase === 'reconnecting' ||
      phase === 'failed' ||
      (state.error !== null && OFFLINE_CODES.has(state.error.code)),
    stale:
      state.updatedAt !== null &&
      Date.now() - state.updatedAt > SESSIONS_STALE_MS,
    updatedAt: state.updatedAt,
    creating: state.creating,
    fromCache: state.fromCache,
    linkReason: state.linkReason,
  };
}

/** 切换设备时清空列表，避免看到上一台设备的会话。 */
function bindMachine(machineId: string): void {
  if (state.machineId === machineId) return;
  state.machineId = machineId;
  state.sessions = [];
  state.error = null;
  state.updatedAt = null;
  state.loading = false;
  state.phase = 'idle';
  state.fromCache = false;
  state.linkReason = undefined;
  emit();
}

/**
 * 拉一次会话列表。
 * @param silent 静默刷新：不切 loading、失败不清空已有列表
 */
export function refreshSessions(silent = false): Promise<void> {
  const machineId = state.machineId;
  if (!machineId) return Promise.resolve();
  if (inflight) return inflight;

  const runtime = active;
  if (!runtime) return Promise.resolve();

  /*
    目录已经明确说这台设备离线：不发取票请求，直接进离线可读态。

    服务端对离线设备的答案是确定的（device_offline），跑一趟只是白等超时，
    还会让界面先闪一下「正在连接」再变成「连不上」。
    `undefined` 表示目录还没拉到，此时照常尝试——不要把「不知道」当成「离线」。
  */
  if (deviceOnlineState(machineId) === false) {
    state.loading = false;
    state.phase = 'failed';
    /*
      原因码要分两种：关了远程访问与设备离线，用户要做的事不同。
      统一写 device_offline 会让界面提示「去看电脑开没开机」，
      而实际要去把「允许其他设备远程访问」的开关打开。
    */
    state.linkReason =
      deviceRemoteDisabled(machineId) === true
        ? 'remote_access_disabled'
        : 'device_offline';
    emit();
    return Promise.resolve();
  }

  if (!silent) {
    state.loading = true;
    state.error = null;
    emit();
  }

  log.info('发起会话列表请求', { machineId, silent });
  const listStartedAt = Date.now();
  inflight = (async () => {
    try {
      await ensureConnected(runtime);
      const sessions = await runtime.service.list();
      if (state.machineId !== machineId || active !== runtime) return;
      log.info('会话列表已更新', { count: sessions.length });
      logEvent('task.list.result', 'info', {
        scope: 'sessions',
        count: sessions.length,
        ms: Date.now() - listStartedAt,
        silent,
      });
      state.sessions = sessions;
      state.error = null;
      state.updatedAt = Date.now();
      state.fromCache = false;
      state.linkReason = undefined;
      // 拉到就落盘：设备一离线，这份缓存就是列表页唯一的数据来源
      saveArchivedSessions(archiveScopeFor(machineId), sessions).catch(
        () => undefined,
      );
    } catch (error) {
      if (state.machineId !== machineId || active !== runtime) return;
      // 13.4：出错保留已有内容，只挂错误条
      log.error('拉取会话列表失败', describeError(error));
      logEvent('task.list.result', 'warn', {
        scope: 'sessions',
        silent,
        code: codeOf(error),
        error,
      });
      state.error = toError(error);
    } finally {
      state.loading = false;
      state.phase = runtime.client.phase();
      if (state.machineId === machineId) emit();
      /*
        订阅放在 finally 里、且不 await：它是列表刷新的副作用，不是刷新的
        一部分。放进 try 里会多出 N 个 request，把同一个 act 周期里的
        布局回调挤掉（new-task 的 T25 就是这样被影响的）。
      */
      if (state.machineId === machineId && active === runtime) {
        ensureRuntimeBridge(runtime);
        subscribeRunningTasks(runtime, state.sessions);
      }
    }
  })();

  const done = inflight;
  done
    .finally(() => {
      if (inflight === done) inflight = null;
    })
    .catch(() => undefined);
  return done;
}

/**
 * 已经订阅过的会话，按设备分开。
 *
 * 订阅是幂等的，但每次列表刷新都发一遍 N 个 RPC 没必要；这里只记"发过"，
 * 连接重建（runtime 对象换了）时清空重发——新连接在运行时那边是新的 watcher。
 */
const subscribed = new WeakMap<SessionRuntime, Set<string>>();

/**
 * 给所有运行中（或后台子代理还在跑）的任务登记观察者。
 *
 * 不订阅就拿不到审批投递：runtime 只投给打开过这条会话的连接
 * （Registry.Controllers 只认 watcher）。列表页不订阅，退回列表后
 * 到达的审批就没有接收方。
 *
 * 用 `_monkeyai/session/subscribe` 而不是 `session/load`：后者会
 * ensureActive，把一个只是在跑的任务重新拉进引擎、重排资源，代价太大。
 */
function subscribeRunningTasks(
  runtime: SessionRuntime,
  sessions: readonly SessionSummary[],
): void {
  let seen = subscribed.get(runtime);
  if (!seen) {
    seen = new Set();
    subscribed.set(runtime, seen);
  }
  for (const item of sessions) {
    if (item.archivedAt) continue;
    /*
      只看"可能产生审批"的：运行中、有后台子代理、或摘要里已经报告待确认。
      最后一类必须包含——冷启动时任务可能处于等待状态，status 已经不是
      running 了，但审批还挂着。
    */
    const needsWatcher =
      item.status === 'running' ||
      Boolean(item.pendingInteraction) ||
      item.agentsRunning === true;
    if (!needsWatcher || seen.has(item.sessionId)) continue;
    seen.add(item.sessionId);
    runtime.client
      .request('_monkeyai/session/subscribe', { sessionId: item.sessionId })
      .catch(error => {
        // 旧运行时没有这个方法：退回不订阅，列表仍靠摘要里的字段标注
        seen.delete(item.sessionId);
        log.info('订阅任务更新失败', {
          sessionId: item.sessionId,
          error: describeError(error),
        });
      });
  }
}

/** 记录连接阶段；从非 ready 变 ready 时重拉，保证断线重连后数据回来。 */
function pollPhase(): void {
  const runtime = active;
  if (!runtime) return;
  const previous = state.phase;
  const phase = runtime.client.phase();
  state.phase = phase;
  // 原因码只在故障时才有值；连上后 client 会清空
  state.linkReason =
    phase === 'failed' || phase === 'reconnecting'
      ? runtime.client.reason()
      : undefined;
  if (phase !== previous) {
    emit();
    if (phase === 'ready' && previous !== 'ready' && state.machineId) {
      refreshSessions(true).catch(() => undefined);
    }
  }
}

function startPolling(): void {
  if (pollTimer !== null) return;
  pollTimer = setInterval(pollPhase, SESSION_PHASE_POLL_MS);
}

function stopPolling(): void {
  if (pollTimer === null) return;
  clearInterval(pollTimer);
  pollTimer = null;
}

/* ---------------- 被动更新（摘要通知） ---------------- */

/** 通知参数字段的读取口径，与 chat.ts 的 sessionIdOf 保持一致。 */
function field(value: unknown, key: string): string | null {
  if (!value || typeof value !== 'object') return null;
  const found = (value as Record<string, unknown>)[key];
  return typeof found === 'string' ? found : null;
}

/**
 * 合并一份摘要补丁；字段全都一样就返回 null，避免无谓重渲染。
 *
 * parent 是每次通知都新建的对象，按字段值比较，否则子会话每来一条通知都会
 * 让整个列表重新渲染一次。
 */
function mergeSummaryPatch(
  session: SessionSummary,
  patch: Partial<SessionSummary>,
): SessionSummary | null {
  let changed = false;
  for (const key of Object.keys(patch) as (keyof SessionSummary)[]) {
    if (key === 'parent') {
      const before = session.parent;
      const after = patch.parent;
      if (
        before?.sessionId !== after?.sessionId ||
        before?.toolCallId !== after?.toolCallId
      ) {
        changed = true;
        break;
      }
      continue;
    }
    if (session[key] !== patch[key]) {
      changed = true;
      break;
    }
  }
  return changed ? { ...session, ...patch } : null;
}

/**
 * 把一条 `_monkeyai/session/state` 通知合并进列表。
 *
 * runtime 用同一个 method 发两种通知：给正在看这条会话的连接发只含变化字段的
 * 状态，给其余连接发整份摘要。两种都能在这里解释成同一份补丁。
 *
 * 别的端新建的任务会带全量摘要（含 cwd），这里直接补进列表，
 * 不用等下一次兜底轮询；缺 cwd 的补丁渲染不出这一行，就留待轮询。
 */
function applySummaryNotification(machineId: string, params: unknown): void {
  if (state.machineId !== machineId) return;
  const sessionId = field(params, 'sessionId');
  if (!sessionId) return;
  const patch = normalizeSessionSummaryPatch(params);
  if (!patch) return;

  const existing = state.sessions.find(item => item.sessionId === sessionId);
  if (!existing) {
    if (typeof patch.cwd !== 'string' || !patch.updatedAt) return;
    const added: SessionSummary = {
      sessionId,
      cwd: patch.cwd,
      title: patch.title ?? null,
      status: patch.status ?? 'created',
      isDefaultWorkspace: patch.isDefaultWorkspace === true,
      updatedAt: patch.updatedAt,
      ...patch,
    };
    state.sessions = [added, ...state.sessions];
    emit();
    return;
  }

  const merged = mergeSummaryPatch(existing, patch);
  if (!merged) return;
  state.sessions = state.sessions.map(item =>
    item.sessionId === sessionId ? merged : item,
  );
  emit();
}

/** `_monkeyai/session/deleted`：别的端删了任务，这里跟着移出列表。 */
function applyDeletedNotification(machineId: string, params: unknown): void {
  if (state.machineId !== machineId) return;
  const sessionId = field(params, 'sessionId');
  if (!sessionId) return;
  const next = state.sessions.filter(item => item.sessionId !== sessionId);
  if (next.length === state.sessions.length) return;
  state.sessions = next;
  emit();
}

/**
 * 局部更新一条会话摘要（聊天页收到 state 通知时用）。
 * 列表页与聊天页共享同一份数据，返回列表即可看到新标题。
 */
/** Read cached metadata without mounting a list subscription or refreshing it. */
export function sessionTitleSource(
  machineId: string,
  sessionId: string,
): string | undefined {
  return state.machineId === machineId
    ? state.sessions.find(item => item.sessionId === sessionId)?.titleSource
    : undefined;
}

export function patchSessionSummary(
  sessionId: string,
  patch: {
    title?: string | null;
    titleSource?: string | null;
    status?: SessionStatus;
    readAt?: string | null;
    /** 传 undefined 表示"没有待确认"；传种类表示有人在等 */
    pendingInteraction?: SessionSummary['pendingInteraction'];
  },
  machineId?: string,
): void {
  if (machineId && state.machineId !== machineId) return;
  let changed = false;
  state.sessions = state.sessions.map(session => {
    if (session.sessionId !== sessionId) return session;
    const next: SessionSummary = { ...session };
    if (patch.title !== undefined) next.title = patch.title;
    if (patch.titleSource !== undefined)
      next.titleSource = patch.titleSource ?? undefined;
    if (patch.status !== undefined) next.status = patch.status;
    if (patch.readAt !== undefined)
      next.readAt = patch.readAt ?? undefined;
    if (patch.pendingInteraction !== undefined)
      next.pendingInteraction = patch.pendingInteraction;
    changed = true;
    return next;
  });
  if (changed) emit();
}

/**
 * 把「这个任务我看过了」报给 runtime，让别的端不再标未读。
 *
 * 用一条临时连接：已读只是一次小写入，没必要因此把整条列表连接常驻。
 * 失败静默——它只影响提示，不能挡住用户正在做的事情。
 */
export function reportTaskRead(
  machineId: string,
  sessionId: string,
): Promise<void> {
  const runtime = acquireRuntime(machineId);
  return (async () => {
    await ensureConnected(runtime);
    await runtime.writer.markRead(sessionId);
  })()
    .catch(() => undefined)
    .finally(() => releaseRuntime(machineId));
}

/* ---------------- 批量操作（多选） ---------------- */

/** 批量操作里一条失败的原因；界面据此汇报哪几条没成功。 */
export interface BulkFailure {
  sessionId: string;
  reason: string;
}

/** 批量操作结果：成功与失败分开给，不把半成功说成成功。 */
export interface BulkResult {
  done: string[];
  failed: BulkFailure[];
}

/**
 * 归档所选会话。
 *
 * 一条一个 `session/flags` 请求：协议里归档是单会话方法，没有批量版本。
 * 逐条发而不是 `Promise.all`：同时几十个请求会把 ACP 连接洪泛，
 * 服务端按序处理更稳，失败也只影响那一条。
 *
 * 本地先打补丁再重拉：归档后行要立刻从分组里消失（归档的会话不参与分组），
 * 等一次网络往返会让用户以为没反应，忍不住再点一次。
 */
export async function archiveSessions(
  sessionIds: string[],
): Promise<BulkResult> {
  const runtime = active;
  const ids = [...new Set(sessionIds)];
  if (!runtime || ids.length === 0) return { done: [], failed: [] };

  await ensureConnected(runtime).catch(() => undefined);

  const done: string[] = [];
  const failed: BulkFailure[] = [];
  const at = new Date().toISOString();
  for (const sessionId of ids) {
    try {
      await runtime.writer.archive(sessionId, true);
      done.push(sessionId);
    } catch (error) {
      log.error('归档会话失败', { sessionId, ...describeError(error) });
      failed.push({
        sessionId,
        reason:
          error instanceof ApiError && error.message
            ? error.message
            : t('c5.archiveFailed'),
      });
    }
  }

  if (done.length > 0) {
    const archived = new Set(done);
    state.sessions = state.sessions.map(session =>
      archived.has(session.sessionId)
        ? { ...session, archivedAt: at }
        : session,
    );
    emit();
    refreshSessions(true).catch(() => undefined);
  }
  return { done, failed };
}

/**
 * 置顶或取消置顶所选会话。
 *
 * 与归档一样逐条发 `session/flags`：协议里只有单会话的置顶接口。
 * 本地先打补丁再重拉：置顶后行要立刻挪进「置顶」分组，等一次网络往返
 * 会让用户以为没反应。
 */
export async function pinSessions(
  sessionIds: string[],
  pinned = true,
): Promise<BulkResult> {
  const runtime = active;
  const ids = [...new Set(sessionIds)];
  if (!runtime || ids.length === 0) return { done: [], failed: [] };

  await ensureConnected(runtime).catch(() => undefined);

  const done: string[] = [];
  const failed: BulkFailure[] = [];
  for (const sessionId of ids) {
    try {
      await runtime.writer.setPinned(sessionId, pinned);
      done.push(sessionId);
    } catch (error) {
      log.error(pinned ? '置顶会话失败' : '取消置顶会话失败', {
        sessionId,
        ...describeError(error),
      });
      failed.push({
        sessionId,
        reason:
          error instanceof ApiError && error.message
            ? error.message
            : t(pinned ? 'c5.pinFailed' : 'c5.unpinFailed'),
      });
    }
  }

  if (done.length > 0) {
    const changed = new Set(done);
    state.sessions = state.sessions.map(session =>
      changed.has(session.sessionId) ? { ...session, pinned } : session,
    );
    emit();
    refreshSessions(true).catch(() => undefined);
  }
  return { done, failed };
}

/**
 * 批量删除所选会话。
 *
 * 一次请求删多个，服务端返回成功与失败清单：逐个删会在中途失败时留下
 * 「删了一半」的状态，用户没法判断到底成了哪几条。
 */
export async function deleteSessions(
  sessionIds: string[],
): Promise<BulkResult> {
  const runtime = active;
  const ids = [...new Set(sessionIds)];
  if (!runtime || ids.length === 0) return { done: [], failed: [] };

  try {
    await ensureConnected(runtime);
    const result = await runtime.writer.deleteMany(ids);
    if (result.deleted.length > 0) {
      const gone = new Set(result.deleted);
      state.sessions = state.sessions.filter(
        session => !gone.has(session.sessionId),
      );
      emit();
    }
    /*
      服务端按「已删除」处理不存在的会话；没进 deleted 也没进 failed 的，
      说明回执不完整，按失败报出来，不能让用户以为删掉了。
    */
    const reported = new Set([
      ...result.deleted,
      ...result.failed.map(item => item.sessionId),
    ]);
    const failed: BulkFailure[] = [
      ...result.failed,
      ...ids
        .filter(id => !reported.has(id))
        .map(id => ({ sessionId: id, reason: t('c5.noDeleteResult') })),
    ];
    if (result.deleted.length > 0) {
      refreshSessions(true).catch(() => undefined);
    }
    return { done: result.deleted, failed };
  } catch (error) {
    log.error('批量删除会话失败', describeError(error));
    const reason =
      error instanceof ApiError && error.message ? error.message : t('c5.deleteFailed');
    return { done: [], failed: ids.map(id => ({ sessionId: id, reason })) };
  }
}

/**
 * 会话列表钩子。首个订阅者建立连接并拉取，最后一个退订时断开。
 */
export function useSessions(machineId: string): SessionsSnapshot & {
  refresh: () => Promise<void>;
  /** 新建会话；成功后返回 sessionId 与 cwd，失败返回 null */
  create: () => Promise<{ sessionId: string; cwd: string } | null>;
  /** 正在新建 */
  creating: boolean;
} {
  const [current, setCurrent] = useState<SessionsSnapshot>(() => snapshot());
  const runtimeRef = useRef<SessionRuntime | null>(null);

  useEffect(() => {
    bindMachine(machineId);
    const runtime = acquireRuntime(machineId);
    runtimeRef.current = runtime;
    active = runtime;
    state.phase = runtime.client.phase();

    const listener = () => setCurrent(snapshot());
    listeners.add(listener);
    listener();
    startPolling();

    /*
      先读缓存，再拉网络。

      设备离线时 ACP 根本连不上，网络那一步会一直失败；
      没有这一步，用户看到的是「没有任务」而不是「上次看到的任务」。
      拉到新数据后 refreshSessions 会把 fromCache 复位。
    */
    (async () => {
      const cached = await loadArchivedSessions(archiveScopeFor(machineId));
      // 期间可能已经拉到网络数据，别把新的盖成旧的
      if (!cached || state.machineId !== machineId || state.sessions.length > 0)
        return;
      state.sessions = cached;
      state.fromCache = true;
      emit();
    })().catch(() => undefined);

    refreshSessions().catch(() => undefined);

    /*
      被动更新：runtime 的摘要广播是列表的主要来源。
      它只在轮次结束、状态／任务／专家／目标变化时发，流式 delta 不触发，
      所以列表状态与顺序不会被多条任务并行输出带着抖。
    */
    const offState = runtime.client.on(
      '_monkeyai/session/state',
      (_method, params) => {
        applySummaryNotification(machineId, params);
      },
    );
    const offDeleted = runtime.client.on(
      '_monkeyai/session/deleted',
      (_method, params) => {
        applyDeletedNotification(machineId, params);
      },
    );

    /*
      慢速兜底刷新：归档与置顶不在广播 gate 里，后台冻结期间的通知也会丢，
      所以仍要定期整份对齐一次。silent=true 不切 loading，不闪骨架屏。
    */
    const listTimer = setInterval(() => {
      refreshSessions(true).catch(() => undefined);
    }, SESSION_LIST_REFRESH_MS);

    /*
      回到前台补一次：后台期间定时器可能被系统冻结，
      回来看到的会是切走那一刻的旧状态。
    */
    const appState = AppState.addEventListener('change', next => {
      if (next === 'active') refreshSessions(true).catch(() => undefined);
    });

    return () => {
      clearInterval(listTimer);
      appState.remove();
      offState();
      offDeleted();
      listeners.delete(listener);
      if (listeners.size === 0) {
        stopPolling();
        active = null;
        inflight = null;
        state.loading = false;
        state.phase = 'idle';
      }
      runtimeRef.current = null;
      releaseRuntime(machineId);
    };
  }, [machineId]);

  const refresh = useCallback(() => refreshSessions(false), []);

  return { ...current, refresh, create: createSession };
}

/** 所选任务是否全部已置顶；底栏据此决定显示「置顶」还是「取消置顶」。 */
export function allPinnedSessions(sessionIds: readonly string[]): boolean {
  if (sessionIds.length === 0) return false;
  return sessionIds.every(id => {
    const session = state.sessions.find(item => item.sessionId === id);
    return Boolean(session?.pinned);
  });
}

/**
 * 订阅「所选任务是否全部已置顶」。
 *
 * 只挂到列表的 listeners 上，不自己 acquireRuntime：侧栏任务列表已经在订阅，
 * 这里只是让底栏按钮跟着同一个快照变，不会多开一条 ACP 连接。
 */
export function useAllPinned(sessionIds: readonly string[]): boolean {
  const [all, setAll] = useState(() => allPinnedSessions(sessionIds));
  useEffect(() => {
    const update = () => setAll(allPinnedSessions(sessionIds));
    listeners.add(update);
    update();
    return () => {
      listeners.delete(update);
    };
  }, [sessionIds]);
  return all;
}

/** 新建任务的入参；三个字段都可省略，省略时保持原有行为（服务端默认工作区与默认模型/模式）。 */
export interface CreateSessionOptions {
  /** 工作目录；空串表示让执行设备自己建默认工作区 */
  cwd?: string;
  /** 模型 id；不传则用执行设备的默认模型 */
  model?: string;
  /** 权限模式 id；不传则用执行设备的默认模式 */
  mode?: string;
  /** 所属项目 id；透传到 session/new 的 _meta.projectId */
  projectId?: string;
}

/**
 * 新建会话。
 *
 * 不挂在 useSessions 上：新建按钮在底部 tab 栏，那一层没有列表页的 hook 实例。
 * 依赖的只是「当前活动运行时」，本来就是模块级单例，抽出来反而更准确。
 *
 * operationId 每次都是新的：这是用户主动的一次创建，
 * 不是对同一次操作的重试，所以不需要复用幂等键。
 */
export async function createSession(
  options: CreateSessionOptions = {},
): Promise<{ sessionId: string; cwd: string } | null> {
  const runtime = active;
  if (!runtime || state.creating) {
    logEvent('task.create.skip', 'info', {
      scope: 'sessions',
      reason: runtime ? 'creating_busy' : 'no_runtime',
    });
    return null;
  }
  state.creating = true;
  emit();
  const startedAt = Date.now();
  // cwd 里有用户名与目录名，只记「是不是自定义目录」
  const cwdKind = options.cwd ? 'custom' : 'default';
  try {
    await ensureConnected(runtime);
    const created = await runtime.writer.create({
      cwd: options.cwd,
      model: options.model,
      mode: options.mode,
      projectId: options.projectId,
    });
    log.info('新建会话成功', { sessionId: created.sessionId });
    logEvent('task.create.ok', 'info', {
      scope: 'sessions',
      task_id: created.sessionId,
      ms: Date.now() - startedAt,
      cwd_kind: cwdKind,
    });
    // 立刻重拉一次，让新会话出现在列表顶部
    await refreshSessions(true).catch(() => undefined);
    return { sessionId: created.sessionId, cwd: created.cwd };
  } catch (error) {
    log.error('新建会话失败', describeError(error));
    logEvent('task.create.fail', 'error', {
      scope: 'sessions',
      stage: createStage(error),
      code: codeOf(error),
      status: error instanceof ApiError ? error.status : undefined,
      ms: Date.now() - startedAt,
      model: options.model,
      mode: options.mode,
      project_id: options.projectId,
      cwd_kind: cwdKind,
      // 幂等键：重试失败时据此判断服务端是否已经建过会话
      operation_id: (error as { operationId?: string })?.operationId,
      error,
    });
    state.error = toError(error);
    emit();
    return null;
  } finally {
    state.creating = false;
    emit();
  }
}

/**
 * 把创建失败归到能指导用户行动的阶段。
 *
 * 建连阶段失败去看设备与网络；服务端拒绝看 code；响应缺字段是协议问题。
 */
function createStage(error: unknown): string {
  const code = codeOf(error);
  if (code === 'acp_not_connected' || code === 'acp_connection_closed') return 'connect';
  if (code === 'acp_request_timeout') return 'request';
  if (code === 'device_offline' || code === 'device_revoked') return 'connect';
  if (code === 'remote_request_too_large') return 'upload';
  // writer.create 在响应缺 sessionId 时抛普通 Error，没有 code
  if (!code || code === 'unknown_error') return 'validate';
  return 'request';
}


/**
 * 只订阅「正在新建」，不建连接。
 *
 * 给底部 tab 栏用：它需要在任何 tab 上都能显示新建中的禁用态，
 * 但不该因为自己出现就去拉一次会话列表。
 */
export function useSessionCreating(): boolean {
  const [creating, setCreating] = useState(() => state.creating);
  useEffect(() => {
    const listener = () => setCreating(state.creating);
    listeners.add(listener);
    listener();
    return () => {
      listeners.delete(listener);
    };
  }, []);
  return creating;
}

/** 测试与调试用：清空运行时、定时器与状态。 */
export function resetSessionsForTests(): void {
  stopPolling();
  listeners.clear();
  inflight = null;
  active = null;
  for (const runtime of runtimes.values()) {
    if (runtime.linger !== null) clearTimeout(runtime.linger);
    runtime.client.disconnect().catch(() => undefined);
  }
  runtimes.clear();
  state.machineId = null;
  state.sessions = [];
  state.loading = false;
  state.error = null;
  state.phase = 'idle';
  state.updatedAt = null;
}
