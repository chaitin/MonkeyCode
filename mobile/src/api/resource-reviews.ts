/**
 * [INPUT]: 依赖账号令牌、本人资源及审核记录分页、共享审核解析器。
 * [OUTPUT]: 分页查询六类资源的作者清单与本人审核记录。区分旧服务端与请求失败。
 * [POS]: 手机资源管理页独立读取审核记录，不依赖执行设备。 重提前复核审核单、正式版本和变更字段的原值。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ShareableResourceType } from '@monkeyai/protocol';
import { memberReview, readEditReview, readResourceInventory } from '@monkeyai/protocol/resource-reviews';
import { auth } from '../auth/session';
import { ApiError, joinUrl, requestJson } from './http';
import { assertAccount } from './settings';

export const reviewPageSize = 20;

async function readPage(key: string, path: string, signal?: AbortSignal) {
  assertAccount(key);
  const { serverUrl } = auth.current()!;
  const token = await auth.accessToken();
  assertAccount(key);
  try {
    const data = await requestJson<{ items: unknown[]; total: number }>(
      joinUrl(serverUrl, path), { token, signal, noRedirect: true }, 'resources/reviews',
    );
    assertAccount(key);
    if (!Array.isArray(data?.items) || !Number.isSafeInteger(data.total) || data.total < 0) throw Error('invalid_resource_review_response');
    return data;
  } catch (error) {
    assertAccount(key);
    if (error instanceof ApiError && (error.status === 404 || error.status === 405)) return null;
    throw error;
  }
}

export async function readReviews(key: string, page: number, signal?: AbortSignal) {
  const data = await readPage(key, '/api/v1/approvals?page=' + page + '&page_size=' + reviewPageSize, signal);
  assertAccount(key);
  const userId = auth.current()!.userId;
  return { items: data?.items.map(item => memberReview(item, userId)) ?? [], total: data?.total ?? 0, unsupported: data === null };
}

export function readPersonalInventory(key: string, kind: ShareableResourceType, signal?: AbortSignal) {
  return readResourceInventory(page => readPage(key, '/api/v1/resources/mine?resource_type=' + kind + '&page_size=100&page=' + page, signal), signal);
}

export type DraftRef = { kind: ShareableResourceType; id: string; approvalId: string };
const paths = { kb: 'kb', model: 'models', rule: 'rules', expert: 'experts', skill: 'skills', connector: 'connectors' };
const textFields = {
  kb: ['name', 'description'], rule: ['name', 'content'], skill: ['name', 'description', 'content'],
  connector: ['name', 'description', 'url'], expert: ['name', 'description', 'prompt'], model: ['display_name', 'model_id', 'base_url'],
} as const;
export type DraftField = (typeof textFields)[ShareableResourceType][number];

async function draftEndpoint(account: string, ref: DraftRef) {
  assertAccount(account);
  const url = joinUrl(auth.current()!.serverUrl, '/api/v1/' + paths[ref.kind] + '/' + encodeURIComponent(ref.id));
  const token = await auth.accessToken();
  assertAccount(account);
  return { url, token };
}

export async function readEditableDraft(account: string, ref: DraftRef, signal?: AbortSignal) {
  const { url, token } = await draftEndpoint(account, ref);
  let etag: string | null = null;
  const row = await requestJson<Record<string, unknown>>(url, {
    token, signal, noRedirect: true, headers: { 'Accept-Encoding': 'identity' },
    onResponseHeaders: headers => { etag = headers?.get('etag') ?? null; },
  }, 'resources/draft');
  assertAccount(account);
  const review = readEditReview(row);
  if (row?.id !== ref.id || !review || review.ticket !== ref.approvalId || row.ownership_type !== 'user' ||
      !row.draft || typeof row.draft !== 'object' || Array.isArray(row.draft)) throw Error('resource_draft_changed');
  if (ref.kind !== 'model' && row.has_effective_content &&
      (!Number.isSafeInteger(row.revision) || Number(row.revision) < 1 || etag !== '"' + String(row.revision) + '"')) throw Error('resource_revision_unavailable');
  const draft = row.draft as Record<string, unknown>;
  const fields = textFields[ref.kind].map(key => {
    if (draft[key] != null && typeof draft[key] !== 'string') throw Error('invalid_resource_review_response');
    return { key, value: String(draft[key] ?? ''), redacted: draft[key + '_redacted'] === true };
  });
  return { fields, etag: etag as string | null, ...review };
}

export async function saveEditableDraft(account: string, ref: DraftRef, initial: Awaited<ReturnType<typeof readEditableDraft>>, edits: Partial<Record<DraftField, string>>) {
  const fields = initial.fields.filter(({ key, value }) => edits[key] !== undefined && edits[key] !== value);
  if (!fields.length) throw Error('invalid_resource_review_response');
  const current = await readEditableDraft(account, ref);
  if (initial.etag !== current.etag || fields.some(field => !current.fields.some(next => next.key === field.key && next.redacted === field.redacted && next.value === field.value))) throw Error('resource_draft_changed');
  const { url, token } = await draftEndpoint(account, ref);
  const result = await requestJson<{ id?: string; resource_id?: string; approval_id?: string }>(url, {
    token, noRedirect: true, method: 'PUT', headers: initial.etag ? { 'If-Match': initial.etag } : {},
    body: Object.fromEntries(fields.map(({ key }) => [key, edits[key]])),
  }, 'resources/draft');
  assertAccount(account);
  if (result?.id !== ref.id || (result.approval_id !== undefined && (result.resource_id !== ref.id || typeof result.approval_id !== 'string' || !result.approval_id))) throw Error('invalid_resource_review_response');
  return result;
}
