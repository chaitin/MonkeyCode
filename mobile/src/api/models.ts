/**
 * [INPUT]: 依赖 src/api/http 的 requestJson/joinUrl/ApiError、src/session/models 的 ModelOption 与共享的接入地址解析和容量默认值。
 * [OUTPUT]: 服务端模型目录读取、个人模型创建/修改/删除与表单校验。保存和端点预览使用同一地址。对话输出须给输入留出空间。编辑其他字段时重读推理开关。写回执区分档位已保存、未确认和待审核。
 * [POS]: 账号模型 HTTP 入口。分页按原始行数推进，模型选择只读取已生效的内容。 作者编辑读取草稿；提交前核对审核单，保留未改的脱敏地址。
 * 见 ../mcai-monorepo/mcai-gh/monkeyai/backend/api/agent.yaml
 *             「/api/v1/models」。目录分页 page_size 上限 100，需要翻页；
 *             ownership_type 区分 system/user，分享来的个人模型也是 user，
 *             靠 user.id 与当前用户比较判断「我的」。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

import { DEFAULT_CHAT_TOKEN_LIMITS, parseModelBaseUrl, isReasoningConfig, sameReasoningConfig, type ReasoningConfig, type ModelSaveReceipt } from '@monkeyai/protocol/models';
import { resourceForEditing, readEditReview, type EditReview } from '@monkeyai/protocol/resource-reviews';
import {
  MODEL_SOURCE_ORDER,
  MODEL_SOURCE_TITLE,
  type ModelOption,
  type ModelOrigin,
} from '../session/models';
import { upstreamModel } from '../lib/model-brand';
import { ApiError, ClientError, joinUrl, requestJson } from './http';
import { t } from '../i18n';

/** 服务端单页上限。 */
export const MODEL_PAGE_SIZE = 100;
/** 最多翻 20 页（2000 个模型），防御异常 total_count。 */
export const MODEL_MAX_PAGES = 20;

/** 能跑对话的协议；其它协议（生图/视频）不进手机端的模型选择。 */
export const CHAT_PROTOCOLS = [
  'anthropic',
  'openai_chat_completions',
  'openai_responses',
] as const;

export type ChatProtocol = (typeof CHAT_PROTOCOLS)[number];

/**
 * 界面上的排列顺序。
 *
 * 与 CHAT_PROTOCOLS 分开：那个是**值域**（isChatProtocol 用它判定），
 * 这个只管显示。Anthropic 放最右——国内用户绝大多数接的是 OpenAI 兼容上游，
 * 最常用的一项应该落在最容易按到的左侧。
 */
export const CHAT_PROTOCOL_ORDER: readonly ChatProtocol[] = [
  'openai_chat_completions',
  'openai_responses',
  'anthropic',
];

export function isChatProtocol(value: unknown): value is ChatProtocol {
  return (
    typeof value === 'string' &&
    (CHAT_PROTOCOLS as readonly string[]).includes(value)
  );
}

/** 一个服务端模型（目录项或个人模型详情）。 */
export interface RemoteModel {
  /** 服务端内部 UUID，也是 session/new 与 session/model/set 的 model 值 */
  id: string;
  /** 上游型号；编辑时回填 model_id */
  modelId: string;
  displayName: string;
  protocol: ChatProtocol;
  baseUrl: string;
  baseUrlKnown: boolean;
  baseUrlRedacted?: boolean;
  draftApprovalId?: string;
  review?: EditReview;
  /** 创建/修改时提交的密钥；目录响应里只有「是否已配置」 */
  apiKeyConfigured: boolean;
  contextWindow: number;
  maxOutputTokens: number;
  supportsVision: boolean;
  supportsReasoning: boolean;
  reasoning?: ReasoningConfig;
  ownership: 'system' | 'user';
  /** 归属者；目录里用于判断是否「我的」 */
  ownerUserId: string | null;
  /** 归属者昵称；分享来的模型在列表里显示「分享自 …」 */
  ownerName: string | null;
  /** 当前用户自己的模型（可以编辑/删除） */
  mine: boolean;
}

/** 目录读取结果；gateway 暂时不用，保留给后续代理调用。 */
export interface ModelCatalog {
  models: RemoteModel[];
  gateway: { baseUrl: string; authentication: string } | null;
}

export type ModelWriteResult = (RemoteModel & Pick<ModelSaveReceipt, 'reasoning_saved'>) | { id: string; approval_id: string };

function readModelWrite(payload: unknown, userId: string, requested?: ReasoningConfig): ModelWriteResult {
  const item = record(payload);
  if (item && typeof item.approval_id === 'string' && typeof item.resource_id === 'string') {
    return { id: item.resource_id, approval_id: item.approval_id };
  }
  const model = normalizeUserModel(payload, userId);
  if (!requested) return model;
  const confirmed = model.supportsReasoning && sameReasoningConfig(requested, model.reasoning);
  return { ...model, reasoning_saved: confirmed };
}

/** 新增/修改个人模型的入参（只做对话模型）。 */
export interface ModelDraft {
  baseUrlRedacted?: boolean;
  draftApprovalId?: string;
  modelId: string;
  displayName: string;
  protocol: ChatProtocol;
  baseUrl: string;
  /** 修改时留空表示保留原密钥；创建时必填 */
  apiKey: string;
  contextWindow: number;
  maxOutputTokens: number;
  supportsVision: boolean;
  supportsReasoning?: boolean;
  reasoning?: ReasoningConfig;
}

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : 0;
}

/**
 * 单条目录模型归一。
 *
 * 只保留文本模型：kind 缺省按 text（老服务端不带该字段），上下文为 0 的
 * 生图/生视频模型直接跳过。协议不认识的也跳过，避免选到发不出消息的模型。
 */
export function normalizeRemoteModel(
  value: unknown,
  currentUserId: string | null,
): RemoteModel | null {
  const item = record(value);
  const id = str(item?.id);
  if (!item || !id || item.has_effective_content === false) return null;

  const kind = str(item.kind) ?? 'text';
  if (kind !== 'text') return null;

  const protocol = str(item.protocol);
  if (!isChatProtocol(protocol)) return null;

  const contextWindow = num(item.context_window_tokens);
  if (contextWindow <= 0) return null;

  const owner = record(item.user);
  const ownerUserId = str(owner?.id) ?? null;
  const ownerName = str(owner?.name) ?? null;
  const ownership = item.ownership_type === 'user' ? 'user' : 'system';

  return {
    id,
    /*
      上游型号取自 `model`（`上游型号@资源id` 或裸型号），不是 `model_id`：
      目录响应里没有 model_id，只有编辑详情才带。品牌图标靠这个字段识别厂商，
      取错字段会变成「一个图标都没有」。
    */
    modelId: upstreamModel(id, str(item.model)) || (str(item.model_id) ?? ''),
    displayName: str(item.display_name) ?? id,
    protocol,
    baseUrl: str(item.base_url) ?? '',
    baseUrlKnown: Boolean(str(item.base_url)),
    apiKeyConfigured: item.api_key_configured === true,
    contextWindow,
    maxOutputTokens: num(item.max_output_tokens),
    supportsVision: item.supports_vision === true,
    reasoning: isReasoningConfig(item.reasoning) ? item.reasoning : undefined,
    supportsReasoning: item.supports_reasoning === true,
    ownership,
    ownerUserId,
    ownerName,
    mine:
      ownership === 'user' &&
      currentUserId !== null &&
      ownerUserId === currentUserId,
  };
}

/** 目录响应归一；形状不对时返回空列表而不是抛错。 */
export function normalizeModelCatalog(
  payload: unknown,
  currentUserId: string | null,
): ModelCatalog {
  const body = record(payload);
  const raw = Array.isArray(body?.models) ? body.models : [];
  const models: RemoteModel[] = [];
  for (const item of raw) {
    const model = normalizeRemoteModel(item, currentUserId);
    if (model) models.push(model);
  }

  const gateway = record(body?.model_gateway);
  const baseUrl = str(gateway?.base_url);
  return {
    models,
    gateway: baseUrl
      ? { baseUrl, authentication: str(gateway?.authentication) ?? 'api_key' }
      : null,
  };
}

/** 服务端 UserModel 详情归一（编辑页回填用）。 */
export function normalizeUserModel(
  payload: unknown,
  currentUserId: string | null,
): RemoteModel {
  const raw = record(payload);
  const item = raw && resourceForEditing(raw);
  const id = str(item?.id);
  if (!item || !id) {
    throw new ApiError(ClientError.invalidResponse, 0, t('api.mod.missingId'));
  }

  const protocol = str(item.protocol);
  if (!isChatProtocol(protocol)) {
    throw new ApiError(ClientError.invalidResponse, 0, t('api.mod.chatOnly'));
  }

  const advanced = record(item.advanced_config);
  const owner = record(item.user);
  const ownerUserId = str(owner?.id) ?? null;

  return {
    id,
    modelId: str(item.model_id) ?? id,
    displayName: str(item.display_name) ?? id,
    protocol,
    baseUrl: str(item.base_url) ?? '',
    baseUrlKnown: item.base_url_redacted !== true,
    ...(item.draft ? { review: readEditReview(item) } : {}),
    ...(item.draft && typeof item.approval_id === 'string' ? { draftApprovalId: item.approval_id } : {}),
    ...(item.base_url_redacted === true && { baseUrlRedacted: true }),
    apiKeyConfigured: item.api_key_configured === true,
    contextWindow: num(advanced?.context_window_tokens),
    maxOutputTokens: num(advanced?.max_output_tokens),
    supportsVision: advanced?.supports_vision === true,
    reasoning: isReasoningConfig(advanced?.reasoning) ? advanced.reasoning : undefined,
    supportsReasoning: advanced?.supports_reasoning === true,
    ownership: 'user',
    ownerUserId,
    ownerName: str(owner?.name) ?? null,
    mine: currentUserId === null || ownerUserId === currentUserId,
  };
}

export interface ModelSource {
  serverUrl: string;
  /** 当前用户；用于区分「我的」与分享来的模型 */
  userId: string;
  getToken: () => string | Promise<string>;
}

/**
 * 拉完整模型目录。
 *
 * 逐页取到 total_count 为止；任何一页失败都整体失败，避免界面展示半份目录
 * 又把「我的模型」判成不存在。
 */
export async function fetchModelCatalog(
  source: ModelSource,
  options: { signal?: AbortSignal } = {},
): Promise<ModelCatalog> {
  const token = await source.getToken();
  const all: unknown[] = [];
  let gateway: ModelCatalog['gateway'] = null;

  for (let page = 1; page <= MODEL_MAX_PAGES; page += 1) {
    const url = joinUrl(
      source.serverUrl,
      `/api/v1/models?page=${page}&page_size=${MODEL_PAGE_SIZE}`,
    );
    const payload = await requestJson<unknown>(
      url,
      { token, signal: options.signal },
      'models',
    );
    const body = record(payload);
    const rows = Array.isArray(body?.models) ? body.models : [];
    all.push(...rows);

    const catalog = normalizeModelCatalog(payload, source.userId);
    if (catalog.gateway) gateway = catalog.gateway;

    const total = typeof body?.total_count === 'number' ? body.total_count : 0;
    if (rows.length === 0 || all.length >= total) break;
  }

  return {
    models: normalizeModelCatalog({ models: all }, source.userId).models,
    gateway,
  };
}

/** 将共享地址校验结果转换为手机表单和连接测试的提示。 */
export function modelDraftAddress(value: string): { url: string; error?: never } | { error: string; url?: never } {
  const result = parseModelBaseUrl(value);
  switch (result.issue) {
    case undefined: return { url: result.url };
    case 'urlRequired': return { error: t('api.mod.needUrl') };
    case 'urlCredentials': return { error: t('api.mod.noCredentials') };
    case 'invalidScheme': return { error: t('api.mod.badScheme') };
    default: return { error: t('api.mod.badUrl') };
  }
}

/** 提交给服务端的模型正文；创建与修改共用。 */
export function modelWriteBody(draft: ModelDraft, creating: boolean) {
  const validated = checkModelDraft(draft, creating);
  if ('field' in validated) throw new ApiError('invalid_model', 0, validated.message);
  return {
    model_id: draft.modelId,
    display_name: draft.displayName,
    protocol: draft.protocol,
    kind: 'text',
    ...(validated.url !== undefined && { base_url: validated.url }),
    ...(creating || draft.apiKey ? { api_key: draft.apiKey } : {}),
    advanced_config: {
      context_window_tokens: draft.contextWindow,
      max_output_tokens: draft.maxOutputTokens,
      supports_vision: draft.supportsVision,
      ...(draft.supportsReasoning !== undefined && { supports_reasoning: draft.supportsReasoning }),
      ...(draft.supportsReasoning && draft.reasoning && { reasoning: draft.reasoning }),
    },
  };
}

/** 读取自己的模型详情（编辑页回填）；系统模型或他人模型返回 404。 */
export async function fetchUserModel(
  source: ModelSource,
  modelId: string,
): Promise<RemoteModel> {
  const url = joinUrl(source.serverUrl, `/api/v1/models/${encodeURIComponent(modelId)}`);
  return readUserModel(url, await source.getToken(), source.userId);
}

async function readUserModel(url: string, token: string, userId: string): Promise<RemoteModel> {
  return normalizeUserModel(await requestJson<unknown>(url, { token }, 'models.get'), userId);
}

/** 创建个人模型；返回归一后的详情。 */
export async function createUserModel(
  source: ModelSource,
  draft: ModelDraft,
): Promise<ModelWriteResult> {
  const token = await source.getToken();
  const payload = await requestJson<unknown>(
    joinUrl(source.serverUrl, '/api/v1/models'),
    {
      method: 'POST',
      token,
      body: modelWriteBody(draft, true),
    },
    'models.create',
  );
  return readModelWrite(payload, source.userId, draft.reasoning);
}

/** 修改模型时省略未改档位。PUT 携带最新开关，服务端据此保留当前档位。 */
export async function updateUserModel(
  source: ModelSource,
  modelId: string,
  draft: ModelDraft,
): Promise<ModelWriteResult> {
  const body = modelWriteBody(draft, false);
  const url = joinUrl(source.serverUrl, `/api/v1/models/${encodeURIComponent(modelId)}`);
  const token = await source.getToken();
  if (draft.supportsReasoning === undefined || draft.draftApprovalId || draft.baseUrlRedacted) {
    const current = await readUserModel(url, token, source.userId);
    if ((draft.draftApprovalId && current.draftApprovalId !== draft.draftApprovalId) || (!draft.baseUrl.trim() && !current.baseUrlRedacted)) throw Error(t('reviews.draftChanged'));
    if (draft.supportsReasoning === undefined) body.advanced_config.supports_reasoning = current.supportsReasoning;
  }
  const payload = await requestJson<unknown>(url, { method: 'PUT', token, body }, 'models.update');
  return readModelWrite(payload, source.userId, draft.reasoning);
}

/** 删除自己的模型；服务端软删除并清除分享。 */
export async function deleteUserModel(
  source: ModelSource,
  modelId: string,
): Promise<void> {
  const token = await source.getToken();
  await requestJson<unknown>(
    joinUrl(source.serverUrl, `/api/v1/models/${encodeURIComponent(modelId)}`),
    { method: 'DELETE', token },
    'models.delete',
  );
}

/** 服务端模型转界面通用的 ModelOption（设备目录与选择器共用同一种形状）。 */
export function toModelOption(model: RemoteModel): ModelOption {
  return {
    id: model.id,
    displayName: model.displayName,
    // 目录响应常不带 model_id（只有编辑详情才有），空串按缺失处理
    upstreamModelId: model.modelId || undefined,
    contextWindow: model.contextWindow,
    supportsVision: model.supportsVision,
    ...(model.reasoning && { reasoning: model.reasoning }),
    ownership: model.ownership,
    mine: model.mine,
    ownerName: model.ownerName ?? undefined,
    /*
      HTTP 目录没有 source 字段，由 ownership + mine 推出来：
      系统 → system；个人且是我的 → mine；个人但不是我的 → shared（分享来的）。
    */
    source:
      model.ownership === 'system' ? 'system' : model.mine ? 'mine' : 'shared',
  };
}

/**
 * 按「我的 → 他人分享 → 系统」分组。
 *
 * 组内保持传入顺序（服务端按最近使用/创建排序），不在这里再排一次：
 * 任务列表那种按时间排的规则套到模型上没有意义。
 * 空组不返回，调用方不必自己过滤。
 */
export function groupModelsBySource<T extends { source: ModelOrigin }>(
  models: T[],
): { source: ModelOrigin; title: () => string; models: T[] }[] {
  return MODEL_SOURCE_ORDER.flatMap(source => {
    const items = models.filter(model => model.source === source);
    if (items.length === 0) return [];
    return [{ source, title: MODEL_SOURCE_TITLE[source], models: items }];
  });
}

/** 各协议真正被打到的端点后缀；运行时就是简单拼接，见 §T8。 */
const ENDPOINT_SUFFIX: Record<ChatProtocol, string> = {
  anthropic: '/messages',
  openai_chat_completions: '/chat/completions',
  openai_responses: '/responses',
};

/** 解析结果。 */
export interface ResolvedEndpoint {
  method: 'POST';
  url: string;
  /**
   * 配置看起来有问题时的提示（不阻止保存）。
   *
   * 合法地址上的非标准路径可能属于私有网关，所以路径提示不阻止保存。
   */
  warning?: string;
}

/**
 * 上游地址 → 实际请求的完整端点。
 *
 * 规则逐字复刻运行时（vendor/ohmyagent/internal/provider 的三个构造函数）：
 * - anthropic：先去尾斜杠，**没有 `/v1` 结尾就补 `/v1`**，再拼 `/messages`
 * - 两个 OpenAI 协议：只去尾斜杠，**不补 `/v1`**，分别拼 `/chat/completions`、`/responses`
 *
 * 之所以要在界面上显示，就是因为最后这条：填 `https://api.openai.com`
 * 实际会打到 `https://api.openai.com/chat/completions`（少一段 `/v1`），
 * 只有把拼好的 URL 摆出来，用户才看得出自己填错了。
 *
 * @returns 空地址返回 null（界面不显示）；非法地址返回 `{ error }`
 */
export function resolveEndpoint(
  baseUrl: string,
  protocol: ChatProtocol,
): ResolvedEndpoint | { error: string } | null {
  const address = parseModelBaseUrl(baseUrl);
  if (address.issue === 'urlRequired') return null;
  if (address.issue === 'invalidScheme') return { error: t('api.mod.urlScheme') };
  if (address.issue === 'urlCredentials') return { error: t('api.mod.noCredentials') };
  if (address.issue !== undefined) return { error: t('api.mod.urlFormat') };
  const trimmed = address.url.replace(/\/+$/, '');
  const suffix = ENDPOINT_SUFFIX[protocol];

  /*
    已经填了完整端点（把 /chat/completions 整条粘进来）时照原样拼，
    运行时会得到 `/chat/completions/chat/completions` —— 这种要明确提示，
    否则用户只会看到一堆 404 猜不着原因。
  */
  const alreadyFull = trimmed.toLowerCase().endsWith(suffix);
  // anthropic 的运行时在构造时补 /v1；OpenAI 两档不补
  const base =
    protocol === 'anthropic' && !trimmed.endsWith('/v1')
      ? `${trimmed}/v1`
      : trimmed;

  const result: ResolvedEndpoint = { method: 'POST', url: `${base}${suffix}` };

  if (alreadyFull) {
    result.warning = t('c7.urlSuffix', {
      suffix,
      url: result.url,
    });
  } else if (
    protocol !== 'anthropic' &&
    !/\/v\d+[a-z]*$/i.test(trimmed) &&
    !/\/openai(\/|$)/i.test(trimmed)
  ) {
    /*
      OpenAI 两档不补 /v1，而官方地址必须带它。
      只在「路径里完全没有版本段」时提示：带 /openai 的代理前缀（Azure、
      各类中转站）本来就不长这样，提示了反而是噪音。
    */
    result.warning = t('api.mod.noAutoV1');
  }

  return result;
}

/** 上下文窗口按 1024 折算，与上游的二进制写法一致（T32）。 */
export const TOKEN_UNIT = 1024;

/**
 * token 数 → 界面上的 K 值。
 *
 * 按 1024 进制：131072 → `128`，102400 → `100`，1048576 → `1024`。
 * 非整 K 保留一位小数，避免用户看到 128 却实际存着 131072 这种对不上的情况。
 */
export function tokensToK(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '';
  const k = tokens / TOKEN_UNIT;
  if (Number.isInteger(k)) return String(k);
  // 一位小数足够；再多的精度在输入框里读不出来
  const rounded = Math.round(k * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/** 界面上的 K 值 → token 数。空串或非法值返回 0，交给校验拦。 */
export function kToTokens(text: string): number {
  const value = Number(text.replace(/[^0-9.]/g, ''));
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.round(value * TOKEN_UNIT);
}

/**
 * 最大输出档位（单位 K）。
 *
 * 服务端只要求非负整数、没有上限也没有枚举（见 api/agent.yaml 的
 * `max_output_tokens`），所以档位纯属界面约定：给常见值，不让人手打 8192 这类数字。
 * 手机表单使用固定档位；编辑原有非标准值时保留原值，用户调整后才吸附到预设。
 *
 * 输出档位按十进制 K 折算。
 */
export const OUTPUT_PRESETS = [4, 8, 16, 32, 64, 128, 256, 384] as const;
/** 上下文档位直接使用 Token 数，包含共享默认值和原有的二进制档位。 */
export const CONTEXT_TOKEN_PRESETS = [
  32 * TOKEN_UNIT, 64 * TOKEN_UNIT, 128 * TOKEN_UNIT, 192 * TOKEN_UNIT,
  DEFAULT_CHAT_TOKEN_LIMITS.context_window_tokens, 384 * TOKEN_UNIT, 1024 * TOKEN_UNIT,
];

/** 字段校验错误，文案使用当前界面语言。 */
export interface ModelDraftIssue {
  field: keyof ModelDraft;
  message: string;
}

function checkModelDraft(draft: ModelDraft, creating: boolean): ModelDraftIssue | { url?: string } {
  if (!draft.displayName.trim())
    return { field: 'displayName', message: t('api.mod.needName') };
  if (!draft.modelId.trim())
    return { field: 'modelId', message: t('api.mod.needModel') };
  const address = !creating && draft.baseUrlRedacted && !draft.baseUrl.trim() ? { url: undefined, error: undefined } : modelDraftAddress(draft.baseUrl);
  if (address.error !== undefined) return { field: 'baseUrl', message: address.error };
  if (creating && !draft.apiKey.trim())
    return { field: 'apiKey', message: t('api.mod.needKey') };
  if (!Number.isFinite(draft.contextWindow) || draft.contextWindow <= 0) {
    return { field: 'contextWindow', message: t('api.mod.badContext') };
  }
  if (!Number.isFinite(draft.maxOutputTokens) || draft.maxOutputTokens < 0) {
    return { field: 'maxOutputTokens', message: t('api.mod.negativeOutput') };
  }
  if (draft.maxOutputTokens >= draft.contextWindow) {
    return { field: 'maxOutputTokens', message: t('api.mod.outputExceedsContext') };
  }
  return { url: address.url };
}

export function validateModelDraftIssue(draft: ModelDraft, options: { creating: boolean }): ModelDraftIssue | null {
  const result = checkModelDraft(draft, options.creating);
  return 'field' in result ? result : null;
}

/** Message-only compatibility entry for callers that do not render per-field errors. */
export function validateModelDraft(
  draft: ModelDraft,
  options: { creating: boolean },
): string | null {
  return validateModelDraftIssue(draft, options)?.message ?? null;
}
