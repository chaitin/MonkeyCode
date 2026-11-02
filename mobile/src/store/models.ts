/**
 * [INPUT]: 依赖 src/api/models 的目录拉取与登录态来源 ModelSource。
 * [OUTPUT]: 服务端模型目录的模块级缓存、useModelCatalog 钩子与强制刷新。
 * [POS]: 模型配置页、新建任务页共用的唯一目录来源；store 不 import 认证模块。
 * [PROTOCOL]: 缓存按「服务器 + 用户」隔离，换账号必须失效；
 *             写模型（增删改）后调用 invalidate 再 reload。
 */

import { useCallback, useEffect, useState } from 'react';

import { ApiError, ClientError } from '../api/http';
import {
  createUserModel,
  deleteUserModel,
  fetchModelCatalog,
  fetchUserModel,
  updateUserModel,
  type ModelDraft,
  type ModelSource,
  type RemoteModel,
} from '../api/models';
import { createLogger } from '../lib/log';

const log = createLogger('models-store');

export interface ModelCatalogError {
  code: string;
  message: string;
}

export interface ModelCatalogSnapshot {
  models: RemoteModel[];
  loading: boolean;
  /** 是否至少成功读过一次；false 且 error 为空表示还没开始 */
  ready: boolean;
  error: ModelCatalogError | null;
  /** 强制重读；用户下拉刷新或写操作之后调用 */
  reload: () => Promise<void>;
}

interface SourceState {
  source: ModelSource | null;
  models: RemoteModel[];
  loading: boolean;
  ready: boolean;
  error: ModelCatalogError | null;
  /** 缓存键：服务器 + 用户；变了说明换了账号 */
  key: string | null;
}

const state: SourceState = {
  source: null,
  models: [],
  loading: false,
  ready: false,
  error: null,
  key: null,
};

const listeners = new Set<() => void>();
let inflight: Promise<void> | null = null;

function emit(): void {
  listeners.forEach(listener => listener());
}

function keyOf(source: ModelSource): string {
  return `${source.serverUrl}\u0000${source.userId}`;
}

function toStateError(error: unknown): ModelCatalogError {
  if (error instanceof ApiError) {
    return { code: error.code, message: error.message };
  }
  return {
    code: 'unknown_error',
    message: error instanceof Error ? error.message : 'unknown_error',
  };
}

/** 注入登录态；App 在登录/换账号时调用。 */
/**
 * 注入登录态。
 *
 * 键相同就**不清缓存**：同一次登录会重复注入很多次——token 刷新、用户资料
 * 同步（`auth.onChange`）都会让 App 重新 `wireSources`，每次都是一个新对象。
 * 按引用比较就每次都清空，而 `useModelCatalog` 只在挂载时拉一次，
 * 结果就是「模型列表进过一次之后变成 0 个、再也回不来」。
 *
 * 与 `store/devices` 的 `setDeviceSource` 同一条规则：比内容，不比对象。
 * key 变了（换服务器或换账号）才真的丢掉缓存，并立刻重新拉一次。
 */
export function setModelSource(source: ModelSource | null): void {
  const nextKey = source ? keyOf(source) : null;
  if (state.key === nextKey) {
    // 同一个账号：只更新取值函数（里面的 token 可能已经换了）
    state.source = source;
    return;
  }
  state.source = source;
  state.key = nextKey;
  state.models = [];
  state.ready = false;
  state.error = null;
  emit();
  /*
    换账号后自动补一次。
    useModelCatalog 的挂载 effect 只在组件第一次挂载时跑；如果组件早于登录态
    挂载（设置页、对话页都可能），不在这里补拉就永远停在空列表。
  */
  if (source) loadModelCatalog(true).catch(() => undefined);
}

/** 清缓存；写模型之后调用，下次 reload 会重新拉。 */
export function invalidateModelCatalog(): void {
  state.models = [];
  state.ready = false;
  emit();
}

/**
 * 读目录。
 *
 * 同一时刻只发一份请求；force 用于用户主动刷新与写操作后的重读。
 */
export async function loadModelCatalog(force = false): Promise<void> {
  const source = state.source;
  if (!source) return;
  if (!force && state.ready) return;
  if (inflight) return inflight;

  const startedKey = state.key;
  state.loading = true;
  state.error = null;
  emit();

  inflight = (async () => {
    try {
      const catalog = await fetchModelCatalog(source);
      // 请求期间换了账号：结果不能落到新账号上
      if (state.key !== startedKey) return;
      state.models = catalog.models;
      state.ready = true;
      log.info('模型目录已加载', { count: catalog.models.length });
    } catch (error) {
      if (state.key !== startedKey) return;
      state.error = toStateError(error);
      state.ready = true;
      log.warn('模型目录加载失败', state.error);
    } finally {
      state.loading = false;
      inflight = null;
      emit();
    }
  })();

  return inflight;
}

/** 订阅目录；首次挂载自动读一次。 */
export function useModelCatalog(): ModelCatalogSnapshot {
  const [, setTick] = useState(0);
  useEffect(() => {
    const listener = () => setTick(value => value + 1);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);

  useEffect(() => {
    loadModelCatalog().catch(() => undefined);
  }, []);

  const reload = useCallback(async () => {
    await loadModelCatalog(true);
  }, []);

  return {
    models: state.models,
    loading: state.loading,
    ready: state.ready,
    error: state.error,
    reload,
  };
}

/**
 * 保存个人模型：modelId 为空是新建，否则修改。
 *
 * 写成功后立刻让目录失效并重拉，列表与徽标马上反映最新状态；
 * 设备侧目录由新建任务/切换模型时的 config/sync 拉取。
 */
export async function saveModel(
  modelId: string | null,
  draft: ModelDraft,
): Promise<RemoteModel> {
  const source = state.source;
  if (!source) {
    throw new ApiError(ClientError.unauthorized, 0, '尚未登录');
  }
  const saved = modelId
    ? await updateUserModel(source, modelId, draft)
    : await createUserModel(source, draft);
  await refreshAfterWrite();
  return saved;
}

/** 删除自己的模型。 */
export async function removeModel(modelId: string): Promise<void> {
  const source = state.source;
  if (!source) {
    throw new ApiError(ClientError.unauthorized, 0, '尚未登录');
  }
  await deleteUserModel(source, modelId);
  await refreshAfterWrite();
}

/**
 * 写操作之后重读目录。
 *
 * 先等上一次在途请求结束：否则 force 会被在途请求吞掉，
 * 列表停在被写之前的快照上。
 */
async function refreshAfterWrite(): Promise<void> {
  if (inflight) await inflight.catch(() => undefined);
  invalidateModelCatalog();
  await loadModelCatalog(true);
}

/** 读自己的模型详情；编辑页回填用。 */
export async function loadUserModel(modelId: string): Promise<RemoteModel> {
  const source = state.source;
  if (!source) {
    throw new ApiError(ClientError.unauthorized, 0, '尚未登录');
  }
  return fetchUserModel(source, modelId);
}

/** 测试用：清空模块级缓存。 */
export function resetModelStoreForTests(): void {
  state.source = null;
  state.models = [];
  state.loading = false;
  state.ready = false;
  state.error = null;
  state.key = null;
  inflight = null;
  listeners.clear();
}
