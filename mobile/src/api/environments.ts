/**
 * [INPUT]: 依赖 src/api/http 的请求层与 src/lib/contract 的 UUID 校验。
 * [OUTPUT]: 提供云电脑环境的分页拉取、条目校验与 machine_id 提取；形状不可信时抛 CloudEnvironmentError。
 * [POS]: 云电脑控制面在手机端的唯一入口；只读身份字段给设备列表打标，不提交生命周期或计费变更。
 * [PROTOCOL]: 字段与分页以 apps/runtime/internal/controlplane/environments.go 为基准；
 *             列表无 total，取到不满一页即结束。
 */

import { isValidUuid } from '../lib/contract';
import { createLogger } from '../lib/log';
import { joinUrl, requestJson } from './http';

const log = createLogger('environments');

/** 与桌面端一致：每页 100 条。 */
export const ENVIRONMENT_PAGE_SIZE = 100;
/** 防护性上限：10 页 1000 台，超过视为异常响应。 */
export const ENVIRONMENT_MAX_PAGES = 10;

/** 归一后的云电脑，只保留设备列表要用的身份与展示字段。 */
export interface CloudEnvironment {
  id: string;
  name: string;
  /** 执行环境注册后的设备键；未就绪时为 null。 */
  machineId: string | null;
  phase: string;
  desired: string;
}

export type CloudEnvironmentErrorCode =
  | 'invalid_response'
  | 'too_many_pages';

/** 云电脑列表本身不可信（形状错误或超出页数上限）。 */
export class CloudEnvironmentError extends Error {
  constructor(
    readonly code: CloudEnvironmentErrorCode,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'CloudEnvironmentError';
  }
}

const PHASES = [
  'pending',
  'preparing',
  'starting',
  'running',
  'stopping',
  'stopped',
  'deleting',
  'deleted',
  'failed',
] as const;
const DESIRED = ['running', 'stopped', 'deleted'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' && value !== null && !Array.isArray(value)
  );
}

/**
 * 归一一条环境。
 *
 * 云电脑只给设备列表打标：单条坏数据不该让整张设备表消失，
 * 因此形状不对的条目返回 null 并跳过，而不是抛错。
 */
function normalizeEnvironment(row: unknown): CloudEnvironment | null {
  if (!isRecord(row)) return null;
  const id = String(row.id ?? '').toLowerCase();
  const name = typeof row.name === 'string' ? row.name.trim() : '';
  const rawMachine = row.machine_id;
  const machineId =
    typeof rawMachine === 'string' && rawMachine
      ? rawMachine.toLowerCase()
      : null;
  const phase = String(row.phase ?? '');
  const desired = String(row.desired ?? '');
  if (!isValidUuid(id) || !name || name.length > 128) return null;
  if (machineId !== null && !isValidUuid(machineId)) return null;
  if (!(PHASES as readonly string[]).includes(phase)) return null;
  if (!(DESIRED as readonly string[]).includes(desired)) return null;
  return { id, name, machineId, phase, desired };
}

export interface ListCloudEnvironmentsOptions {
  signal?: AbortSignal;
}

/**
 * 拉取本人全部云电脑。
 *
 * 列表接口不回 total：拿到不满一页就结束；连续满页超过上限视为异常，
 * 避免服务端异常时把手机拖进无上限翻页。
 */
export async function listCloudEnvironments(
  serverUrl: string,
  token: string,
  options: ListCloudEnvironmentsOptions = {},
): Promise<CloudEnvironment[]> {
  const seen = new Set<string>();
  const out: CloudEnvironment[] = [];

  for (let page = 1; page <= ENVIRONMENT_MAX_PAGES; page += 1) {
    const url = joinUrl(
      serverUrl,
      `/api/v1/environments?page=${page}&page_size=${ENVIRONMENT_PAGE_SIZE}`,
    );
    const body = await requestJson<unknown>(
      url,
      { token, noRedirect: true, signal: options.signal },
      'environments',
    );
    if (!isRecord(body)) {
      throw new CloudEnvironmentError(
        'invalid_response',
        'environments: body is not an object',
      );
    }
    const items = body.items;
    if (!Array.isArray(items)) {
      throw new CloudEnvironmentError(
        'invalid_response',
        'environments: items is not an array',
      );
    }

    for (const row of items) {
      const environment = normalizeEnvironment(row);
      if (environment === null) {
        log.warn('跳过形状不对的云电脑条目');
        continue;
      }
      // 同一实例跨页重复会让标记集合与界面 key 都不稳定
      if (seen.has(environment.id)) continue;
      seen.add(environment.id);
      out.push(environment);
    }

    if (items.length < ENVIRONMENT_PAGE_SIZE) {
      return out;
    }
  }

  throw new CloudEnvironmentError(
    'too_many_pages',
    'environments: exceeded page limit',
  );
}

/** 已注册执行环境、可以作为设备目标的 machine_id。 */
export function environmentMachineIds(
  environments: CloudEnvironment[],
): Set<string> {
  const ids = new Set<string>();
  for (const environment of environments) {
    if (environment.machineId) ids.add(environment.machineId);
  }
  return ids;
}
