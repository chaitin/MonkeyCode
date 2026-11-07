/** Settings data: account HTTP reads and device-scoped runtime configuration. */
import type {
  CreditAccount,
  ResourcePreferences,
  ExpertDetailsView,
  ResourceDetail,
  UserRule,
  SkillContent,
  ModelTestResult,
  DiscoverModelsResult,
  ResourceOwnership,
} from '@monkeyai/protocol';
import {
  creditUnits,
  isCreditAmount,
  isBillingTimestamp,
} from '@monkeyai/protocol/billing';
import { checkedResourceWriteReceipt } from '@monkeyai/protocol/resource-writes';
import { auth } from '../auth/session';
import { deviceService } from '../store/devices';
import {
  acquireRuntime,
  ensureConnected,
  releaseRuntime,
} from '../store/sessions';
import { uiSnapshot } from '../store/ui';
import { joinUrl, requestJson } from './http';
import { unwrapReadResult } from '../lib/contract';
import { uuidV4 } from '../lib/id';
import { APP_VERSION } from '../build';
import { Platform } from 'react-native';

export interface SettingsResource extends ResourceOwnership {
  id: string;
  name: string;
  description?: string;
  content?: string;
  resourceId?: string;
  command_name?: string;
  required?: boolean;
  prompt?: string;
  skills?: unknown[];
  referenceId?: string;
  source?: string;
  skill_ids?: string[];
  rule_ids?: string[];
}
export interface SettingsConfig {
  viewRevision: number;
  display: { tool_summaries: boolean };
  resourcePreferences: ResourcePreferences;
  server: {
    rules: SettingsResource[];
    skills: SettingsResource[];
    experts: SettingsResource[];
    connectors: SettingsResource[];
  };
  resourceRules: SettingsResource[];
  resourceSkills: SettingsResource[];
  expertSummaries: SettingsResource[];
  skills: SettingsResource[];
  experts?: SettingsResource[];
}

const object = (v: unknown): v is Record<string, unknown> =>
  Boolean(v && typeof v === 'object' && !Array.isArray(v));
export const accountIdentity = () => {
  const a = auth.current();
  return a ? `${a.serverUrl}\n${a.userId}` : '';
};
export function assertAccount(key: string): void {
  if (!key || key !== accountIdentity())
    throw new Error('账号已切换，请重新打开设置');
}

/** Keep every read and write bound to the account and device that opened the page. */
export async function requestSettings<T>(
  machineId: string | null,
  method: string,
  params: Record<string, unknown> = {},
  write = false,
): Promise<T> {
  if (!machineId) throw new Error('请先选择执行设备');
  const key = accountIdentity();
  const userId = auth.current()?.userId;
  const targetAtStart = uiSnapshot().activeMachineId;
  const check = () => {
    assertAccount(key);
    if (uiSnapshot().activeMachineId !== targetAtStart)
      throw new Error('执行设备已切换，请重新打开设置');
  };
  check();
  const runtime = acquireRuntime(machineId);
  try {
    await ensureConnected(runtime);
    check();
    if (runtime.client.phase() !== 'ready') throw new Error('执行设备尚未连接');
    if (!write) {
      const support = runtime.client.capabilities().configReads;
      if (!object(support) || support.version !== 1)
        throw new Error('执行设备版本暂不支持配置读取，请在电脑端更新');
      const ticket = await deviceService.ticket(machineId);
      check();
      const payload = await requestJson<unknown>(
        joinUrl(ticket.httpBase, '/read/config'),
        {
          method: 'POST',
          body: { method, params },
          token: ticket.ticket,
          noRedirect: true,
        },
        'settings/read',
      );
      check();
      if (object(payload) && payload.error)
        throw new Error(
          object(payload.error)
            ? String(payload.error.message || payload.error.code)
            : '读取配置失败',
        );
      if (
        !object(payload) ||
        !object(payload.target) ||
        payload.target.machineId !== machineId ||
        payload.target.userId !== userId
      )
        throw new Error('配置数据来自其他设备或账号');
      const value = unwrapReadResult(payload);
      if (!object(value)) throw new Error('配置响应格式不正确');
      return value as T;
    }
    if (method === '_monkeyai/resources/save') {
      const support = runtime.client.capabilities().resourceWrites;
      if (!object(support) || support.version !== 1)
        throw new Error('执行设备版本暂不支持资源编辑，请在电脑端更新');
      const ticket = await deviceService.ticket(machineId);
      check();
      const input = { ...params, _meta: { operationId: uuidV4() } };
      const payload = await requestJson<unknown>(
        joinUrl(ticket.httpBase, '/write/resource'),
        {
          method: 'POST',
          body: { method, params: input },
          token: ticket.ticket,
          noRedirect: true,
          timeoutMs: 180000,
        },
        'settings/write',
      );
      check();
      if (object(payload) && payload.error)
        throw new Error(
          object(payload.error)
            ? String(payload.error.message || payload.error.code)
            : '保存失败',
        );
      if (
        !object(payload) ||
        !object(payload.target) ||
        payload.target.machineId !== machineId ||
        payload.target.userId !== userId
      )
        throw new Error('资源写入结果无法核对，请重新读取目录');
      let result = payload.result;
      if (object(result) && result.version === 1 && 'state' in result) {
        if (result.state !== 'completed')
          throw new Error(
            result.state === 'failed' && object(result.error)
              ? String(result.error.message)
              : '保存结果尚未确认，请重新读取目录后核对',
          );
        result = result.result;
      }
      return checkedResourceWriteReceipt(method, input, result) as T;
    }
    // No automatic retry for mutations. A lost response must not create a second rule.
    const result = await runtime.client.request<T>(method, {
      ...params,
      _meta: { operationId: uuidV4() },
    });
    check();
    return result;
  } finally {
    releaseRuntime(machineId);
  }
}

export async function readSettingsConfig(
  machineId: string | null,
): Promise<SettingsConfig> {
  const value = await requestSettings<SettingsConfig>(
    machineId,
    '_monkeyai/config/get',
  );
  if (
    !value.server ||
    !['rules', 'skills', 'experts', 'connectors'].every(k =>
      Array.isArray(value.server[k as keyof SettingsConfig['server']]),
    ) ||
    !value.resourcePreferences ||
    !object(value.resourcePreferences.enabled) ||
    !object(value.resourcePreferences.tool_states) ||
    !object(value.resourcePreferences.connector_bindings) ||
    typeof value.display?.tool_summaries !== 'boolean' ||
    !Number.isSafeInteger(value.viewRevision)
  )
    throw new Error('配置响应格式不正确');
  return value;
}

/** Read the latest baseline before modifying one default; retain all unrelated choices. */
export async function setResourceDefault(
  machineId: string | null,
  id: string,
  enabled: boolean,
): Promise<void> {
  const config = await readSettingsConfig(machineId);
  const required =
    config.server.rules.some(x => `rule/server/${x.id}` === id && x.required) ||
    config.server.skills.some(
      x => (x.resourceId || `skill/server/${x.id}`) === id && x.required,
    );
  if (required && !enabled) throw new Error('必选资源不能关闭');
  await requestSettings(
    machineId,
    '_monkeyai/resources/preferences/set',
    {
      ...config.resourcePreferences,
      enabled: { ...config.resourcePreferences.enabled, [id]: enabled },
    },
    true,
  );
}

export function formatCredit(value: string): string {
  if (!isCreditAmount(value)) return '—';
  const units = creditUnits(value);
  const absolute = units < 0n ? -units : units;
  const cents = (absolute + 5000n) / 10000n;
  const sign = units < 0n && cents !== 0n ? '-' : '';
  return `${sign}${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
}
export function formatLocalDeadline(value: string): string {
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return '—';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(
    d.getHours(),
  )}:${p(d.getMinutes())}`;
}
function unitsText(units: bigint): string {
  const sign = units < 0n ? '-' : '';
  const abs = units < 0n ? -units : units;
  return formatCredit(
    `${sign}${abs / 1000000n}.${String(abs % 1000000n).padStart(6, '0')}`,
  );
}

export async function fetchCreditAccount(
  signal?: AbortSignal,
): Promise<CreditAccount> {
  const session = auth.current();
  const key = accountIdentity();
  if (!session) throw new Error('请先登录');
  const token = await auth.accessToken();
  assertAccount(key);
  const a = await requestJson<CreditAccount>(
    joinUrl(session.serverUrl, '/api/v1/billing/account'),
    { token, signal },
    'billing/account',
  );
  assertAccount(key);
  if (
    a.user_id !== session.userId ||
    !isCreditAmount(a.balance) ||
    !isCreditAmount(a.quota) ||
    !isBillingTimestamp(a.period_end_at)
  )
    throw new Error('积分数据格式不正确');
  return a;
}

/** Today's net consumption, paginated and exact; never label a partial page as the total. */
export async function fetchTodayConsumption(
  signal?: AbortSignal,
  now = new Date(),
): Promise<string> {
  const session = auth.current();
  const key = accountIdentity();
  if (!session) throw new Error('请先登录');
  const token = await auth.accessToken();
  assertAccount(key);
  const from = new Date(now);
  from.setHours(0, 0, 0, 0);
  let sum = 0n;
  let received = 0;
  for (let page = 1; page <= 200; page++) {
    const q = `page=${page}&page_size=100&from=${encodeURIComponent(
      from.toISOString(),
    )}&until=${encodeURIComponent(now.toISOString())}`;
    const data = await requestJson<{
      items: { credit_delta: string }[];
      total: number;
    }>(
      joinUrl(session.serverUrl, `/api/v1/billing/entries?${q}`),
      { token, signal },
      'billing/today',
    );
    assertAccount(key);
    if (
      !Array.isArray(data.items) ||
      !Number.isSafeInteger(data.total) ||
      data.total < 0 ||
      data.items.some(x => !isCreditAmount(x.credit_delta))
    )
      throw new Error('今日消耗数据格式不正确');
    for (const entry of data.items) sum -= creditUnits(entry.credit_delta);
    received += data.items.length;
    if (received >= data.total) return unitsText(sum);
    if (data.items.length === 0) break;
  }
  throw new Error('今日记录过多，暂时无法汇总');
}

/** Account feedback does not require an execution device to be online. */
export async function submitSettingsFeedback(
  content: string,
  idempotencyKey: string,
): Promise<void> {
  const session = auth.current();
  const key = accountIdentity();
  if (!session) throw new Error('请先登录');
  const token = await auth.accessToken();
  assertAccount(key);
  const result = await requestJson<unknown>(
    joinUrl(session.serverUrl, '/api/v1/feedback'),
    {
      method: 'POST',
      token,
      noRedirect: true,
      headers: { 'Idempotency-Key': idempotencyKey },
      multipart: {
        category: 'bug',
        content: content.trim(),
        platform: String(Platform.OS),
        client_version: APP_VERSION,
      },
    },
    'feedback',
  );
  assertAccount(key);
  if (!object(result)) throw new Error('未收到有效的反馈提交结果');
}

export type {
  ExpertDetailsView,
  ResourceDetail,
  UserRule,
  SkillContent,
  ModelTestResult,
  DiscoverModelsResult,
};
