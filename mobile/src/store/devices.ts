/**
 * [INPUT]: 依赖 src/api/devices 的目录拉取、src/api/tickets 的票据管理与 React 订阅原语。
 * [OUTPUT]: 提供设备列表缓存、30 秒静默刷新、useDevices 钩子与 DeviceService 实现。
 * [POS]: 设备名单与票据的唯一来源；界面只读它，不自己发请求。
 * [PROTOCOL]: 刷新节奏与 stale 阈值见 docs/IMPLEMENTATION-PLAN.md 第 13.4 节。
 */

import { useCallback, useEffect, useState } from 'react';

import { listDevices } from '../api/devices';
import { resetTaskAttention } from './attention';
import { resetTaskUnread } from './reply-alerts';
import { resetReportedReads } from './task-reads';
import { createLogger } from '../lib/log';
import { logEvent } from '../log';
import { ApiError } from '../api/http';
import { TicketManager } from '../api/tickets';
import type { DeviceService } from '../services';
import type { DeviceEntry } from '../types';
import { t } from '../i18n';

/** 静默刷新间隔。只在有订阅者时跑，避免后台耗电。 */
export const DEVICE_REFRESH_INTERVAL_MS = 30_000;
/** 超过此时长未成功刷新即视为 stale（标题旁显示灰点）。 */
export const DEVICE_STALE_MS = 60_000;

/** 登录态来源。由页面在登录后注入，store 不 import 登录模块。 */
export interface DeviceSource {
  serverUrl: string;
  /**
   * 当前登录用户。
   *
   * 缓存按「服务器 + 用户 + 设备」隔离，必须带上：同一台服务器上换一个账号，
   * 设备目录里可能是完全不同的机器集合，缓存混用会让 A 看到 B 的任务。
   */
  userId: string;
  /** 取当前 access token；允许异步，内部会等它 */
  getToken: () => string | Promise<string>;
}

export interface DeviceStateError {
  code: string;
  message: string;
}

export interface DeviceSnapshot {
  devices: DeviceEntry[];
  loading: boolean;
  error: DeviceStateError | null;
  stale: boolean;
  /** 上次成功刷新的毫秒时间戳；从未成功则为 null */
  updatedAt: number | null;
}

interface StoreState {
  source: DeviceSource | null;
  devices: DeviceEntry[];
  loading: boolean;
  error: DeviceStateError | null;
  updatedAt: number | null;
}

/** 把任意异常归一成界面可展示的错误。 */
function toStateError(error: unknown): DeviceStateError {
  if (error instanceof ApiError) {
    return { code: error.code, message: error.message };
  }
  const message =
    error instanceof Error && error.message ? error.message : 'unknown_error';
  return { code: 'unknown_error', message };
}

const state: StoreState = {
  source: null,
  devices: [],
  loading: false,
  error: null,
  updatedAt: null,
};

const log = createLogger('devices-store');

const listeners = new Set<() => void>();
let refreshTimer: ReturnType<typeof setInterval> | null = null;
let inflight: Promise<void> | null = null;
/** 票据管理随登录态创建；未登录时为 null */
let tickets: TicketManager | null = null;

function snapshot(): DeviceSnapshot {
  return {
    devices: state.devices,
    loading: state.loading,
    error: state.error,
    stale:
      state.updatedAt !== null &&
      Date.now() - state.updatedAt > DEVICE_STALE_MS,
    updatedAt: state.updatedAt,
  };
}

function emit(): void {
  for (const listener of [...listeners]) listener();
}

/**
 * 注入登录态。切账号或退出登录时传 null 清空缓存，
 * 避免上一个账号的设备与票据留在内存里。
 */
export function setDeviceSource(source: DeviceSource | null): void {
  // 同一次登录可能被注入多次（restore 与 onChange 都会调）。
  // 不清空缓存，否则在途请求的结果会被当成「换了账号」丢弃，
  // 界面就会一直显示空列表。
  /*
    同一服务器上换用户也是换账号：只看 serverUrl 会把「换了个人」当成没变，
    沿用上一个人的票据与目录。userId 必须一起比。
  */
  const same =
    source !== null &&
    state.source !== null &&
    state.source.serverUrl === source.serverUrl &&
    state.source.userId === source.userId;
  if (same) {
    log.info('setDeviceSource：登录态未变，跳过重建');
    return;
  }
  resetTaskAttention();
  // 未读也属于账号 / 设备作用域：换人或换设备不能沿用上一份
  resetTaskUnread();
  // 已读上报的去重记录同样按作用域算，换账号后必须重新上报
  resetReportedReads();
  // 换账号或退出时才丢弃在途结果
  inflight = null;
  tickets?.releaseAll();
  tickets = source
    ? new TicketManager({
        serverUrl: source.serverUrl,
        getToken: source.getToken,
      })
    : null;
  state.source = source;
  state.devices = [];
  state.error = null;
  state.updatedAt = null;
  state.loading = false;
  emit();
  // 登录态通常在页面挂载之后才注入，这里补一次首拉
  log.info('setDeviceSource', { signedIn: Boolean(source), listeners: listeners.size });
  if (source && listeners.size > 0) {
    refreshDevices().catch(() => undefined);
  }
}

/**
 * 拉一次目录。
 * @param silent 静默刷新：不切 loading，失败时保留已有列表
 */
export function refreshDevices(silent = false): Promise<void> {
  if (inflight) return inflight;
  const source = state.source;
  if (!source) return Promise.resolve();

  if (!silent) {
    state.loading = true;
    state.error = null;
    emit();
  }

  const listStartedAt = Date.now();
  inflight = (async () => {
    try {
      const token = await source.getToken();
      const directory = await listDevices(source.serverUrl, token);
      // 期间可能已切换账号，旧响应直接丢弃
      if (state.source !== source) return;
      log.info('目录已更新', {
        count: directory.devices.length,
        total: directory.total,
        availability: directory.devices.map(d => d.availability),
      });
      state.devices = directory.devices;
      state.error = null;
      state.updatedAt = Date.now();
      logEvent('device.list.result', 'info', {
        scope: 'devices',
        count: directory.devices.length,
        ms: Date.now() - listStartedAt,
        silent,
      });
    } catch (error) {
      if (state.source !== source) return;
      // 出错不清空已有内容：13.4 要求保留内容并提供重试
      log.error('拉取目录失败', { code: (error as { code?: string })?.code, message: (error as Error)?.message });
      logEvent('device.list.result', 'warn', {
        scope: 'devices',
        ms: Date.now() - listStartedAt,
        silent,
        error,
      });
      state.error = toStateError(error);
    } finally {
      state.loading = false;
      if (state.source === source) emit();
    }
  })();

  const done = inflight;
  // finally 的结果不再使用，单独接住以免留下浮空 Promise
  done
    .finally(() => {
      if (inflight === done) inflight = null;
    })
    .catch(() => undefined);
  return done;
}

/**
 * `DeviceService` 实现（见 src/services.ts）。
 * 票据按设备串行、提前续期；登录态切换时整体释放。
 */
/**
 * 目录里这台设备是否明确离线。
 *
 * 只在「目录已经成功拉过一次」且条目存在时给结论：
 * 还没拉到目录时返回 undefined，调用方不要据此跳过连接——
 * 那会把「还不知道」当成「离线」，冷启动时一次都连不上。
 *
 * 用途：已知连不上就不发取票请求，直接进离线可读态。
 * 服务端每次都会回同一个答案，白跑一趟还要等超时。
 *
 * 「关了远程访问」也算连不上：电脑可能就开着、状态是 online，
 * 但这台手机被拒绝。之前只看 status，于是仍然去取票，失败后落进
 * 「连接已断开，正在重连…」——用户看到的是网络问题，实际要去电脑上开开关。
 */
export function deviceOnlineState(machineId: string): boolean | undefined {
  if (!machineId || state.updatedAt === null) return undefined;
  const device = state.devices.find(item => item.machineId === machineId);
  if (!device) return undefined;
  if (device.accessState !== 'enabled') return false;
  return device.status === 'online';
}

/**
 * 这台设备是不是「装了、但远程访问被关掉了」。
 *
 * 与「离线」分开：离线要去看电脑开没开机，这个要去把开关打开。
 * 只用于选错误码，不参与「连不连得上」的判断（那由 deviceOnlineState 负责）。
 */
export function deviceRemoteDisabled(
  machineId: string,
): boolean | undefined {
  if (!machineId || state.updatedAt === null) return undefined;
  const device = state.devices.find(item => item.machineId === machineId);
  if (!device) return undefined;
  /*
    只认 enabled：服务端对「关闭远程访问」回的也是 `revoked`
    （实测 availability 直接变成 revoked），两者对用户是同一件事——回去重新授权。
  */
  return device.accessState !== 'enabled';
}

/**
 * 缓存作用域：服务器 + 用户 + 设备。
 *
 * 三者缺一都会串数据：
 * - 只有 deviceId：不同服务器上可能有同名的 machineId
 * - 只有 serverUrl + deviceId：同一服务器换账号会看到上一个人的任务
 *
 * 服务器地址归一化（去掉尾斜杠、转小写 host），否则 `https://a/` 与 `https://a`
 * 会各存一份缓存。
 */
export function archiveScopeFor(machineId: string): string | null {
  const source = state.source;
  if (!source || !machineId) return null;
  const server = source.serverUrl.trim().replace(/\/+$/, '').toLowerCase();
  const user = source.userId.trim();
  if (!server || !user) return null;
  return `${server}#${user}#${machineId}`;
}

export const deviceService: DeviceService = {
  async list(): Promise<DeviceEntry[]> {
    const source = state.source;
    if (!source) throw new ApiError('not_signed_in', 0, t('c7.notInjected'));
    const token = await source.getToken();
    const directory = await listDevices(source.serverUrl, token);
    return directory.devices;
  },
  ticket(machineId: string) {
    if (!tickets) {
      return Promise.reject(
        new ApiError('not_signed_in', 0, t('c7.notInjected')),
      );
    }
    return tickets.ticket(machineId);
  },
  release(machineId: string): void {
    tickets?.release(machineId);
  },
};

function startTimer(): void {
  if (refreshTimer !== null) return;
  refreshTimer = setInterval(() => {
    // 静默刷新：不切 loading，失败保留旧列表
    refreshDevices(true).catch(() => undefined);
  }, DEVICE_REFRESH_INTERVAL_MS);
}

function stopTimer(): void {
  if (refreshTimer === null) return;
  clearInterval(refreshTimer);
  refreshTimer = null;
}

/**
 * 设备列表钩子。第一个订阅者触发首次拉取与定时器，最后一个退订时停表。
 */
export function useDevices(): DeviceSnapshot & {
  /** 手动刷新（会切 loading）；轮询用 refreshSilently，避免页面闪骨架 */
  refresh: () => Promise<void>;
  /** 静默刷新：失败保留旧列表，引用稳定，适合放进定时器 */
  refreshSilently: () => Promise<void>;
} {
  const [current, setCurrent] = useState<DeviceSnapshot>(() => snapshot());

  useEffect(() => {
    const listener = () => setCurrent(snapshot());
    listeners.add(listener);
    // 订阅前可能已有数据，先对齐一次
    listener();
    startTimer();
    if (state.source && state.updatedAt === null && !inflight) {
      refreshDevices().catch(() => undefined);
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) stopTimer();
    };
  }, []);

  const refresh = useCallback(() => refreshDevices(false), []);
  const refreshSilently = useCallback(() => refreshDevices(true), []);

  return { ...current, refresh, refreshSilently };
}

/**
 * 测试与调试用：读当前快照。
 *
 * 需要它才能断言「刷新失败时不推进 updatedAt」——这条保证了安装引导页
 * 在轮询偶尔失败时不会把入口状态打回未知。
 */
export function deviceSnapshotForTests(): DeviceSnapshot {
  return snapshot();
}

/** 测试与调试用：清空全部内部状态并停表。 */
export function resetDeviceStoreForTests(): void {
  stopTimer();
  listeners.clear();
  inflight = null;
  tickets?.releaseAll();
  tickets = null;
  state.source = null;
  state.devices = [];
  state.loading = false;
  state.error = null;
  state.updatedAt = null;
}
