/**
 * [INPUT]: 依赖 AcpClient 与 src/lib/id 的 uuid。
 * [OUTPUT]: 提供模型目录读取、当前会话模型切换与思考深度设置。
 * [POS]: 模型选择的协议层；目录保留服务端声明的思考档位供选择器展示。界面只拿归一后的列表，不感知 config/get 的庞大结构。
 * 目录来自 `_monkeyai/config/get`（resources:manage），
 * 切换走 `_monkeyai/session/model/set` 并携带 _meta.expectedRevision。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

import { isReasoningConfig, type ReasoningConfig } from '@monkeyai/protocol/models';
import { createLogger, describeError } from '../lib/log';
import { upstreamModel } from '../lib/model-brand';
import type { AcpClient } from '../services';
import { t } from '../i18n';

const log = createLogger('models');

/** 界面上一个可选的模型。 */
export interface ModelOption {
  /** 送进 session/model/set 的 id（AgentModel.id） */
  id: string;
  displayName: string;
  /**
   * 上游型号（服务端下发的 model_id）。
   *
   * 设备目录不带这个字段，缺失时品牌识别回退按 displayName 匹配。
   */
  upstreamModelId?: string;
  /** 上下文窗口，用于提示「这个模型能装多少」 */
  contextWindow: number;
  supportsVision: boolean;
  reasoning?: ReasoningConfig;
  /** system = 平台提供，user = 自己添加 */
  ownership: 'system' | 'user';
  /** 仅服务端目录会填：当前账号自己的模型可编辑（分享来的不算） */
  mine?: boolean;
  /**
   * 模型来源，用于界面分组。
   *
   * 设备目录的 `source` 字段直接映射过来（服务端已经按「自己的 / 他人分享 /
   * 系统」分好类，见 runtime models.Registry.List）；服务端 HTTP 目录没有这个
   * 字段，由 ownership + mine 推出来。
   */
  source: ModelOrigin;
  /**
   * 分享人昵称；只有「他人分享」的模型会有。
   *
   * 服务端目录的 `user.name` 就是这个字段的来源，设备目录同样下发 `user`。
   * 缺省（undefined）表示拿不到，界面上不显示「分享自 …」，不要编一个「未知用户」。
   */
  ownerName?: string;
}

/**
 * 模型归属（分组依据）。
 *
 * 与 ownership（system / user）不是一回事：ownership 只说「是不是个人资源」，
 * 分组要区分「我的」和「别人分享给我的」——两者都是 user，但只有前者能编辑。
 *
 * 命名避开 ModelSource：api/models.ts 里那个是「HTTP 数据源」接口，
 * 两者同名会让导入变成一团。
 */
export type ModelOrigin = 'mine' | 'shared' | 'system';

/** 分组顺序与标题：我的 → 他人分享 → 系统。 */
export const MODEL_SOURCE_ORDER: readonly ModelOrigin[] = [
  'mine',
  'shared',
  'system',
];

export const MODEL_SOURCE_TITLE: Record<ModelOrigin, () => string> = {
  mine: () => t('modelSource.mine'),
  shared: () => t('modelSource.shared'),
  system: () => t('modelSource.system'),
};

export function defaultEffortLabel(config: ReasoningConfig): string {
  const effort = config.default_effort;
  return t('modelForm.defaultEffort') + ' · ' + (effort === 'none' ? t('modelForm.effortOff') : effort);
}

export interface ModelDirectoryView {
  models: ModelOption[];
  defaultModelId: string | null;
  /** 记忆的思考深度，按 model id 索引 */
  thinking: Record<string, { enabled: boolean; effort?: string }>;
}

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined;
}

/**
 * 从 `config/get` 的响应里抽出模型目录。
 *
 * 实测结构：`{ models: { default_model_id, all: [...], thinking: {...} } }`。
 * 生图/生视频模型的 context_window_tokens 是 0，按对话模型过滤掉。
 */
/**
 * 归一模型来源。
 *
 * 服务端下发 `source` 就直接用；老版本没有这个字段时按 ownership 兜底：
 * system → 系统，user → 分享（无法确认是不是自己的，就不给编辑入口，
 * 免得点进去 404）。
 */
function normalizeSource(value: unknown, ownership: 'system' | 'user'): ModelOrigin {
  const raw = str(value);
  if (raw === 'mine' || raw === 'shared' || raw === 'system') return raw;
  return ownership === 'system' ? 'system' : 'shared';
}

export function normalizeModelDirectory(payload: unknown): ModelDirectoryView {
  const body = record(payload);
  const modelsField = record(body?.models);
  const raw = Array.isArray(modelsField?.all) ? modelsField.all : [];

  const models: ModelOption[] = [];
  for (const item of raw) {
    const model = record(item);
    const id = str(model?.id);
    if (!id) continue;
    const contextWindow = num(model?.context_window_tokens) ?? 0;
    // 上下文为 0 的是生图/生视频模型，不能用于对话
    if (contextWindow <= 0) continue;
    const kind = str(model?.kind) ?? 'text';
    if (kind !== 'text') continue;
    const ownership = model?.ownership_type === 'user' ? 'user' : 'system';
    models.push({
      id,
      // 设备目录的模型与 HTTP 目录同构，`model` 也是「上游型号[@资源id]」
      upstreamModelId: upstreamModel(id, str(model?.model)) || undefined,
      displayName: str(model?.display_name) ?? id,
      contextWindow,
      supportsVision: model?.supports_vision === true,
      ...(isReasoningConfig(model?.reasoning) && { reasoning: model.reasoning }),
      ownership,
      source: normalizeSource(model?.source, ownership),
      // 设备目录不带 mine，靠 source 反推：只有「我的」才可编辑
      mine: model?.source === 'mine' ? true : undefined,
      ownerName: str(record(model?.user)?.name),
    });
  }

  const thinking: Record<string, { enabled: boolean; effort?: string }> = {};
  const rawThinking = record(modelsField?.thinking);
  if (rawThinking) {
    for (const [key, value] of Object.entries(rawThinking)) {
      const entry = record(value);
      if (!entry) continue;
      const effort = str(entry.effort);
      thinking[key] = effort
        ? { enabled: entry.enabled !== false, effort }
        : { enabled: entry.enabled !== false };
    }
  }

  return {
    models,
    defaultModelId: str(modelsField?.default_model_id) ?? null,
    thinking,
  };
}

export interface ModelServiceOptions {
  client: AcpClient;
}

/**
 * 模型目录与切换。
 *
 * 目录读一次缓存住：`config/get` 返回整个设置页视图（含技能、连接器、规则），
 * 体积可达几百 KB，不该每次打开下拉框都拉一遍。
 */
export class ModelService {
  private readonly client: AcpClient;
  private cached: ModelDirectoryView | null = null;
  private inflight: Promise<ModelDirectoryView> | null = null;

  constructor(options: ModelServiceOptions) {
    this.client = options.client;
  }

  /** 读目录；有缓存直接返回。force 用于用户主动刷新。 */
  async directory(force = false): Promise<ModelDirectoryView> {
    if (!force && this.cached) return this.cached;
    if (this.inflight) return this.inflight;

    this.inflight = (async () => {
      const done = log.timed('读取模型目录');
      try {
        const payload = await this.client.request<unknown>(
          '_monkeyai/config/get',
          {},
        );
        const view = normalizeModelDirectory(payload);
        this.cached = view;
        done();
        log.info('模型目录', {
          count: view.models.length,
          default: view.defaultModelId,
        });
        return view;
      } catch (error) {
        done(error);
        throw error;
      }
    })();

    const task = this.inflight;
    task
      .finally(() => {
        if (this.inflight === task) this.inflight = null;
      })
      .catch(() => undefined);
    return task;
  }

  /** 清缓存；会话切换或配置同步后调用。 */
  invalidate(): void {
    this.cached = null;
  }

  /**
   * 让设备从服务端重新拉一次目录。
   *
   * 手机端在模型配置页直接改了服务端资源，设备的缓存还是旧的；
   * 新建任务或切换模型之前同步一次，session/new 与 session/model/set
   * 才能拿到刚添加的模型。归 resources:manage。
   */
  async sync(): Promise<void> {
    const done = log.timed('同步服务端目录');
    try {
      await this.client.request('_monkeyai/config/sync', {});
      done();
      this.invalidate();
    } catch (error) {
      done(error);
      log.warn('同步服务端目录失败', describeError(error));
      throw error;
    }
  }

  /**
   * 设置默认模型。
   *
   * 设置页的「当前默认」写这里：它没有会话上下文，也不需要
   * `expectedRevision`（默认值是账号级偏好，不是会话配置）。
   */
  async setDefaultModel(modelId: string): Promise<void> {
    const done = log.timed('设置默认模型');
    try {
      await this.client.request('_monkeyai/config/models/default', {
        id: modelId,
      });
      done();
      this.invalidate();
    } catch (error) {
      done(error);
      log.warn('设置默认模型失败', describeError(error));
      throw error;
    }
  }

  /**
   * 记住某个模型下次的思考深度。
   *
   * 这是**全局偏好**，不属于某个会话：远程白名单里
   * `_monkeyai/preferences/model-thinking/set` 归 session:control，
   * 不需要 `_meta.expectedRevision`（它不涉及会话配置版本）。
   * 设置页「模型配置」的强度四档走这里；会话内的即时切换走 setModel。
   */
  async setPreferenceThinking(
    modelId: string,
    thinking: { enabled: boolean; effort?: string } | null,
  ): Promise<void> {
    const done = log.timed('记住模型思考深度');
    try {
      await this.client.request('_monkeyai/preferences/model-thinking/set', {
        model: modelId,
        thinking,
      });
      done();
      // 目录里缓存的 thinking 表已过期，下次读重新拉
      this.invalidate();
    } catch (error) {
      done(error);
      log.warn('记住思考深度失败', describeError(error));
      throw error;
    }
  }

  /**
   * 给会话换模型。
   *
   * `_meta.expectedRevision` 在远程是**必填**：服务端用它拒绝并发覆盖。
   * revision 来自会话的 configurationRevision，界面从状态通知里拿到。
   */
  async setModel(options: {
    sessionId: string;
    modelId: string;
    expectedRevision: number;
    thinking?: { enabled: boolean; effort?: string } | null;
  }): Promise<void> {
    const meta: Record<string, unknown> = {
      expectedRevision: options.expectedRevision,
    };
    const params: Record<string, unknown> = {
      sessionId: options.sessionId,
      model: options.modelId,
      _meta: meta,
    };
    if (options.thinking !== undefined) params.thinking = options.thinking;

    const done = log.timed('切换会话模型');
    try {
      await this.client.request('_monkeyai/session/model/set', params);
      done();
      // 换模型后目录里的默认值可能变，下次读重新拉
      this.invalidate();
    } catch (error) {
      done(error);
      log.warn('切换模型失败', describeError(error));
      throw error;
    }
  }
}
