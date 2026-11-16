/**
 * [INPUT]: 依赖 src/api/http 的请求层与 src/lib/contract 的设备归一、版本比较。
 * [OUTPUT]: 提供设备目录的分页拉取、可用性派生与目录错误类型。
 * [POS]: 设备目录的唯一入口；store 与界面不直接拼请求。
 * [PROTOCOL]: 分页规则与判定顺序见 docs/IMPLEMENTATION-NOTES.md 第 3 节（以实测为准）。
 */

import { normalizeDevice, sameDirectoryVersion } from '../lib/contract';
import type { RemoteDeviceView } from '../lib/contract';
import type { DeviceAvailability, DeviceEntry } from '../types';
import { createLogger } from '../lib/log';
import { t } from '../i18n';
import { joinUrl, requestJson } from './http';

const dirLog = createLogger('devices');

/** 服务端固定每页 100 条；多条会触发 page_size 校验。 */
export const DEVICE_DIRECTORY_PAGE_SIZE = 100;
/** 与桌面端一致：最多 10 页 1000 台。 */
export const DEVICE_DIRECTORY_MAX_PAGES = 10;
/** 请求目录时带的协议版本头，服务端据此返回 runtime 视图。 */
export const DEVICE_RUNTIME_API_HEADER = 'X-MAI-Runtime-API';
/** 目录最大条目数。 */
const MAX_DEVICES = DEVICE_DIRECTORY_PAGE_SIZE * DEVICE_DIRECTORY_MAX_PAGES;
/** 版本变化时整批重拉的次数上限。 */
const DEFAULT_ATTEMPTS = 2;

export type DirectoryErrorCode =
  | 'invalid_directory'
  | 'directory_too_large'
  | 'duplicate_machine_id'
  | 'directory_changed';

/** 目录本身不可信（形状错误、重复设备、超过 10 页、分页期间发生变更）。 */
export class DirectoryError extends Error {
  constructor(
    readonly code: DirectoryErrorCode,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'DirectoryError';
  }
}

export interface DeviceDirectory {
  devices: DeviceEntry[];
  total: number;
}

export interface ListDevicesOptions {
  signal?: AbortSignal;
  /** 分页期间版本变化时重拉的次数，默认 2 次（含首次）。 */
  maxAttempts?: number;
}

/**
 * 派生可用性。判定顺序固定，顺序决定原因文案：
 * 1. 无执行能力 → no_execution（鸿蒙等纯控制端设备协议也为空，不能先报协议不兼容）
 * 2. 访问状态被撤销 → revoked
 * 3. 访问状态未启用 → remote_disabled
 * 4. 设备状态为 revoked → revoked
 * 5. 设备不在线 → offline
 * 6. 协议无交集 → incompatible
 */
export function deriveAvailability(device: RemoteDeviceView): DeviceAvailability {
  if (!device.executionSupported) return 'no_execution';
  if (device.accessState === 'revoked') return 'revoked';
  if (device.accessState !== 'enabled') return 'remote_disabled';
  if (device.status === 'revoked') return 'revoked';
  if (device.status !== 'online') return 'offline';
  if (!device.compatible) return 'incompatible';
  return 'available';
}

/** 版本号：非空字符串或非负安全整数，两种都接受但不隐式转换。 */
function isVersionValue(value: unknown): boolean {
  if (typeof value === 'string') return value.length > 0;
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function invalid(message: string): never {
  throw new DirectoryError('invalid_directory', message);
}

/**
 * 拉取完整设备目录。
 *
 * 分页期间 `version` 或 `total` 一旦变化，说明目录在翻页时被改写，
 * 已收集的条目可能混了两个版本，整批作废重来；重试仍变则报错。
 */
export async function listDevices(
  serverUrl: string,
  token: string,
  options: ListDevicesOptions = {},
): Promise<DeviceDirectory> {
  const attempts = Math.max(1, Math.floor(options.maxAttempts ?? DEFAULT_ATTEMPTS));
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const result = await readDirectoryOnce(serverUrl, token, options.signal);
    if (!result.changed) return { devices: result.devices, total: result.total };
    if (attempt === attempts) {
      throw new DirectoryError('directory_changed', t('api.dev.changedDuringPaging'));
    }
  }
  throw new DirectoryError('directory_changed', t('api.dev.changedDuringPaging'));
}

type DirectoryPass =
  | { changed: true }
  | { changed: false; devices: DeviceEntry[]; total: number };

/** 拉一遍分页；版本变化时返回 changed，由上层决定是否重来。 */
async function readDirectoryOnce(
  serverUrl: string,
  token: string,
  signal?: AbortSignal,
): Promise<DirectoryPass> {
  const devices: DeviceEntry[] = [];
  const seen = new Set<string>();
  let version: unknown;
  let total = 0;

  for (let page = 1; page <= DEVICE_DIRECTORY_MAX_PAGES; page += 1) {
    const url = joinUrl(
      serverUrl,
      `/api/v1/endpoints?page=${page}&page_size=${DEVICE_DIRECTORY_PAGE_SIZE}`,
    );
    const body = await requestJson<Record<string, unknown>>(
      url,
      {
        token,
        headers: { [DEVICE_RUNTIME_API_HEADER]: '1' },
        noRedirect: true,
        signal,
      },
      'endpoints',
    );

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      invalid(t('api.dev.badResponse'));
    }
    dirLog.info(t('vx.pageResponse', { page }), {
      items: Array.isArray(body.items) ? body.items.length : 'not-array',
      total: body.total,
      version: String(body.version).slice(0, 16),
    });
    const items = body.items;
    const pageTotal = body.total;
    if (!Array.isArray(items)) invalid(t('api.dev.missingItems'));
    if (!isNonNegativeInteger(pageTotal)) invalid(t('api.dev.badTotal'));
    if (body.page !== undefined && body.page !== page) {
      invalid(t('api.dev.pageEcho'));
    }
    if (
      body.page_size !== undefined &&
      body.page_size !== DEVICE_DIRECTORY_PAGE_SIZE
    ) {
      invalid(t('api.dev.badPageSize'));
    }
    if (pageTotal > MAX_DEVICES) {
      throw new DirectoryError('directory_too_large', t('api.dev.tooManyPages'));
    }

    if (page === 1) {
      if (!isVersionValue(body.version)) invalid(t('api.dev.missingVersion'));
      version = body.version;
      total = pageTotal;
    } else if (
      !sameDirectoryVersion(version, body.version) ||
      pageTotal !== total
    ) {
      return { changed: true };
    }

    for (const row of items) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        invalid(t('api.dev.badEntry'));
      }
      const device = normalizeDevice(row as Record<string, unknown>);
      if (!device.machineId) invalid(t('api.dev.entryMissingMachine'));
      // 重复 machine_id 会让列表 key 冲突、票据串到别的设备
      if (seen.has(device.machineId)) {
        throw new DirectoryError('duplicate_machine_id', t('api.dev.duplicateMachine'));
      }
      seen.add(device.machineId);
      devices.push({ ...device, availability: deriveAvailability(device) });
    }

    if (devices.length >= total) break;
    // 未取满 total 却拿到不满一页：说明服务端少给了数据
    if (items.length !== DEVICE_DIRECTORY_PAGE_SIZE) {
      invalid(t('api.dev.fewerThanTotal'));
    }
  }

  if (devices.length < total) {
    throw new DirectoryError('directory_too_large', t('api.dev.tooManyPages'));
  }
  return { changed: false, devices, total };
}
