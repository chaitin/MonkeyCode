/**
 * [INPUT]: 依赖 `AcpClient` 的 request 与 ACP 运行时（由调用方注入，不自建连接）。
 * [OUTPUT]: 项目列表/创建/更新/移除/排序的封装与归一，以及错误码与中文文案。
 * [POS]: `_monkeyai/projects/*` 的唯一封装；页面只拿归一后的 Project[]，不拼方法名。
 * [PROTOCOL]: scope 为 session:read（list）或 session:control（create/update/remove/move）。
 *            list 入参固定 `{}`，响应是 Project[]。
 *            服务端当前每个项目只有一个 cwd；客户端一律归一成 `directories: ProjectDirectory[]`，
 *            单目录只是长度为 1 的情况——后续支持一个项目关联多个目录时不用改调用方。
 *            `missing` 表示该目录已不存在。
 */

import type { AcpClient } from '../services';
import { t } from '../i18n';

/** 项目列表方法名；远程白名单内，连上即可调。 */
export const PROJECTS_LIST_METHOD = '_monkeyai/projects/list';
/** 创建项目：`{ name, cwd }`，返回新建的 Project。 */
export const PROJECTS_CREATE_METHOD = '_monkeyai/projects/create';
/** 更新项目：`{ id, name?, cwd?, expanded?, sort?, directories? }`，返回更新后的 Project。 */
export const PROJECTS_UPDATE_METHOD = '_monkeyai/projects/update';
/** 移除项目：`{ id }`，返回移除后的完整 Project[]。 */
export const PROJECTS_REMOVE_METHOD = '_monkeyai/projects/remove';
/** 调整顺序：`{ id, beforeId }`，返回排序后的完整 Project[]。 */
export const PROJECTS_MOVE_METHOD = '_monkeyai/projects/move';

/** 一个项目关联的目录。 */
export interface ProjectDirectory {
  /** 绝对路径 */
  path: string;
  /** 该目录已不存在（被改名/删除） */
  missing: boolean;
}

/** 一个已添加的项目（界面直接消费）。 */
export interface Project {
  id: string;
  name: string;
  /**
   * 关联的目录，至少一个。
   *
   * 服务端目前只给单个 `cwd`，这里也归一成数组；一个项目关联多个目录是
   * 后续能力，界面与匹配逻辑都按数组写，不在调用点假设「只有一个」。
   */
  directories: ProjectDirectory[];
  /**
   * 首目录路径。
   *
   * 兼容面：`session/new` 的 cwd、旧调用方、桌面端协议都还是单值。
   * 新代码判归属请用 `projectDirectories()` / `sessionBelongsToProject()`。
   */
  cwd: string;
  /** 桌面端写入的 ISO 时间；缺失时给空串，界面不展示 */
  createdAt: string;
  /** 桌面端侧边栏是否展开，手机端不用，原样带出 */
  expanded?: boolean;
  /** 桌面端手动排序键 */
  sort?: string;
  /** 所有关联目录都不存在：仍可查看历史任务，但不能用它新建任务 */
  missing: boolean;
}

/** 项目列表自身不可信（形状错误、条目缺字段）。 */
export type ProjectsErrorCode = 'invalid_response' | 'permission_denied';

export class ProjectsError extends Error {
  constructor(
    readonly code: ProjectsErrorCode | string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'ProjectsError';
  }
}

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

/** 路径比较口径：去掉两端空白与结尾斜杠（根目录 `/` 保留）。 */
export function normalizePath(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed === '/') return trimmed;
  return trimmed.replace(/[\\/]+$/, '');
}

function singleDirectory(
  value: unknown,
  fallbackMissing: boolean,
): ProjectDirectory | null {
  if (typeof value === 'string') {
    const path = value.trim();
    if (!path) return null;
    return { path, missing: fallbackMissing };
  }
  const item = record(value);
  if (!item) return null;
  const path = str(item.path) ?? str(item.cwd);
  if (!path) return null;
  return { path, missing: item.missing === true || fallbackMissing };
}

/**
 * 归一目录列表。
 *
 * 兼容三种来源，顺序固定：
 * 1. `directories: [{ path, missing }]`（未来的多目录形状）
 * 2. `cwds: string[]`（另一种可能的旧草稿形状）
 * 3. `cwd: string`（当前服务端）
 *
 * 同一路径去重，避免服务端重复下发时统计口径翻倍。
 */
export function normalizeDirectories(
  item: Record<string, unknown>,
  fallbackMissing: boolean,
): ProjectDirectory[] {
  const raw = Array.isArray(item.directories)
    ? item.directories
    : Array.isArray(item.cwds)
      ? item.cwds
      : item.cwd !== undefined
        ? [item.cwd]
        : [];

  const seen = new Set<string>();
  const result: ProjectDirectory[] = [];
  for (const entry of raw) {
    const directory = singleDirectory(entry, fallbackMissing);
    if (!directory) continue;
    const key = normalizePath(directory.path);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(directory);
  }
  return result;
}

/** 单条项目归一；缺少 id/name/目录视为协议漂移，直接报错而不是静默丢行。 */
export function normalizeProject(value: unknown): Project {
  const item = record(value);
  if (!item) {
    throw new ProjectsError('invalid_response', t('api.prj.badEntry'));
  }
  const id = str(item.id);
  const name = str(item.name);
  if (!id || !name) {
    throw new ProjectsError('invalid_response', t('api.prj.entryMissingId'));
  }

  const listed = item.missing === true;
  const directories = normalizeDirectories(item, listed);
  if (directories.length === 0) {
    throw new ProjectsError('invalid_response', t('api.prj.entryMissingDirs'));
  }

  return {
    id,
    name,
    directories,
    cwd: directories[0].path,
    createdAt: str(item.createdAt) ?? '',
    expanded:
      typeof item.expanded === 'boolean' ? item.expanded : undefined,
    sort: str(item.sort),
    missing: directories.every(directory => directory.missing),
  };
}

/** 整个响应归一：必须是数组；桌面端没有 projects.json 时返回 `[]`。 */
export function normalizeProjects(payload: unknown): Project[] {
  if (!Array.isArray(payload)) {
    throw new ProjectsError('invalid_response', t('api.prj.badList'));
  }
  return payload.map(normalizeProject);
}

/** 拉取项目列表。入参固定空对象：服务端不认 offset/关键字。 */
export async function listProjects(client: AcpClient): Promise<Project[]> {
  const payload = await client.request<unknown>(PROJECTS_LIST_METHOD, {});
  return normalizeProjects(payload);
}

/** 新建项目的入参。目录当前只支持一个：服务端 `create` 只认 `cwd`。 */
export interface CreateProjectInput {
  name: string;
  /** 绝对路径 */
  cwd: string;
}

/** 新建项目；返回服务端归一后的条目。 */
export async function createProject(
  client: AcpClient,
  input: CreateProjectInput,
): Promise<Project> {
  const payload = await client.request<unknown>(PROJECTS_CREATE_METHOD, {
    name: input.name,
    cwd: input.cwd,
  });
  return normalizeProject(payload);
}

/** 更新项目的入参；未传的字段不变。 */
export interface UpdateProjectInput {
  id: string;
  name?: string;
  /** 改目录（桌面端叫 relocate） */
  cwd?: string;
  expanded?: boolean;
  sort?: string;
}

/** 更新项目；返回服务端归一后的条目。 */
export async function updateProject(
  client: AcpClient,
  input: UpdateProjectInput,
): Promise<Project> {
  const payload = await client.request<unknown>(PROJECTS_UPDATE_METHOD, input);
  return normalizeProject(payload);
}

/** 重命名项目（update 的窄封装，调用点更好读）。 */
export function renameProject(
  client: AcpClient,
  id: string,
  name: string,
): Promise<Project> {
  return updateProject(client, { id, name });
}

/** 移除项目：只从列表隐藏，不动本地文件；返回移除后的完整列表。 */
export async function removeProject(
  client: AcpClient,
  id: string,
): Promise<Project[]> {
  const payload = await client.request<unknown>(PROJECTS_REMOVE_METHOD, { id });
  return normalizeProjects(payload);
}

/** 调整项目顺序：挪到 beforeId 之前，null 表示挪到末尾。 */
export async function moveProject(
  client: AcpClient,
  id: string,
  beforeId: string | null,
): Promise<Project[]> {
  const payload = await client.request<unknown>(PROJECTS_MOVE_METHOD, {
    id,
    beforeId,
  });
  return normalizeProjects(payload);
}

/**
 * 取错误码。
 *
 * ACP 把「请求被拒」的原因码放在 JSON-RPC error.data.reason 里
 * （`permission_denied` 走 InvalidRequest，其余走 InvalidParams），
 * 所以先看这里，再回落到 AcpError.code 与本端错误码。
 */
export function projectsErrorCode(error: unknown): string {
  if (error instanceof ProjectsError) return error.code;
  const data = record((error as { data?: unknown } | null)?.data);
  const reason = str(data?.reason);
  if (reason) return reason;
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && code) return code;
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === 'string' && message ? message : 'unknown_error';
}

/** 错误码 → 界面文案。未知码保留码本身，方便定位协议问题。 */
export function projectsErrorText(code: string): string {
  switch (code) {
    case 'permission_denied':
      return t('api.prj.noPermission');
    case 'network_error':
    case 'request_timeout':
      return t('api.shared.networkCheckRetry');
    case 'acp_not_connected':
    case 'acp_connection_closed':
    case 'acp_request_timeout':
      return t('api.shared.reconnecting');
    case 'invalid_response':
      return t('api.prj.badListFormat');
    case 'project_name_invalid':
      return t('api.prj.badName');
    case 'project_folder_invalid':
      return t('api.prj.folderUnusable');
    case 'project_folder_exists':
      return t('api.prj.exists');
    case 'project_folder_missing':
      return t('api.prj.folderGone');
    case 'project_not_found':
      return t('api.prj.gone');
    default:
      return t('api.prj.failed', { code });
  }
}
