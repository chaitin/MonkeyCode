/**
 * [INPUT]: 依赖 `AcpClient` 的 request；连接由调用方从 store/sessions 的运行时取。
 * [OUTPUT]: `listDirectories` 与目录页归一/校验，以及错误码到中文文案的映射。
 * [POS]: `_monkeyai/directories/list` 的唯一封装；选择工作目录页只认归一后的页结构。
 * [PROTOCOL]: scope 为 session:control **且** files:read；入参 `{ path?, offset?, revision? }`，
 *            每页最多 100 条；响应
 *            `{ target, path, parent, revision, roots[], entries[], nextOffset }`。
 *            revision 是目录 mtime（RFC3339Nano 字符串），offset > 0 时必须原样带回。
 */

import type { AcpClient } from '../services';
import { t } from '../i18n';

/** 目录分页方法名；远程白名单内。 */
export const DIRECTORIES_LIST_METHOD = '_monkeyai/directories/list';

/** 服务端固定的每页上限（workspace.DirectoryPageEntries）。 */
export const DIRECTORY_PAGE_SIZE = 100;

/** 目录选择页最多展示的快捷入口数量，避免根目录列表把整屏占满。 */
export const DIRECTORY_ROOTS_MAX = 32;

/** 没有读取权限时给用户看的固定文案。 */
export function directoryDeniedText(): string {
  return t('api.dir.noReadPermission');
}

/** 快捷入口或子目录项。`home` 只出现在根目录里的用户主目录上。 */
export interface DirectoryChoice {
  name: string;
  path: string;
  home?: boolean;
}

/** 执行设备身份；手机端不消费，保留便于排查「连到了哪台机器」。 */
export interface DirectoryTarget {
  serverId: string;
  userId: string;
  machineId: string;
}

/** 一页目录内容。 */
export interface DirectoryPage {
  target: DirectoryTarget;
  /** 已解析成绝对路径的当前目录 */
  path: string;
  /** 上一级；根目录没有上一级时为 null */
  parent: string | null;
  /** 目录 mtime，翻页必须原样带回，否则服务端报 directory_changed */
  revision: string;
  roots: DirectoryChoice[];
  entries: DirectoryChoice[];
  /** 下一页的 offset；null 表示没有下一页 */
  nextOffset: number | null;
}

/** 请求参数。首次不带 path 时服务端从用户主目录开始。 */
export interface ListDirectoriesParams {
  path?: string;
  offset?: number;
  revision?: string;
}

/** 目录请求失败的码：服务端原因码 + 本端校验码。 */
export type DirectoriesErrorCode =
  | 'invalid_response'
  | 'invalid_offset'
  | 'directory_path_invalid'
  | 'directory_unavailable'
  | 'directory_changed'
  | 'directory_busy'
  | 'directory_timeout'
  | 'permission_denied';

export class DirectoriesError extends Error {
  constructor(
    readonly code: DirectoriesErrorCode | string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'DirectoriesError';
  }
}

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

function isOffset(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
  );
}

function invalid(message: string): never {
  throw new DirectoriesError('invalid_response', message);
}

/**
 * 归一一个快捷入口/子目录项。
 *
 * 单条坏数据返回 null 由上层跳过：目录列表里丢一个文件夹比整页报错轻，
 * 而且这些条目只用于跳转，不影响 current path 的可用性。
 * 路径不限定 `/` 开头——Windows 设备给的是 `C:\...`。
 */
export function normalizeDirectoryChoice(
  value: unknown,
): DirectoryChoice | null {
  const item = record(value);
  const name = str(item?.name);
  const path = str(item?.path);
  if (!item || !name || !path) return null;
  return {
    name,
    path,
    home: item.home === true ? true : undefined,
  };
}

function choices(value: unknown): DirectoryChoice[] {
  if (!Array.isArray(value)) invalid(t('api.dir.badSelection'));
  const out: DirectoryChoice[] = [];
  for (const row of value) {
    const choice = normalizeDirectoryChoice(row);
    if (choice) out.push(choice);
  }
  return out;
}

/** 响应归一。target 只做形状校验，字段缺失时给空串（界面不依赖）。 */
export function normalizeDirectoryPage(payload: unknown): DirectoryPage {
  const body = record(payload);
  if (!body) invalid(t('api.dir.badShape'));

  const path = str(body.path);
  const revision = str(body.revision);
  if (!path) invalid(t('api.dir.missingPath'));
  if (!revision) invalid(t('api.dir.missingRevision'));

  const target = record(body.target);
  if (!target) invalid(t('api.dir.missingTarget'));

  const parentValue = body.parent;
  if (parentValue !== null && parentValue !== undefined && typeof parentValue !== 'string') {
    invalid(t('api.dir.badParent'));
  }

  const rawNext = body.nextOffset;
  if (rawNext !== null && rawNext !== undefined && !isOffset(rawNext)) {
    invalid(t('api.dir.badNext'));
  }

  return {
    target: {
      serverId: str(target.serverId) ?? '',
      userId: str(target.userId) ?? '',
      machineId: str(target.machineId) ?? '',
    },
    path,
    parent: typeof parentValue === 'string' ? parentValue : null,
    revision,
    roots: choices(body.roots),
    entries: choices(body.entries),
    nextOffset: isOffset(rawNext) ? rawNext : null,
  };
}

/**
 * 读一页目录。
 *
 * 参数按协议逐项可选：首次浏览不传 path，服务端落到用户主目录；
 * `offset > 0` 时必须带上上一页的 revision，服务端据此拒绝翻页期间被改写的目录。
 */
export async function listDirectories(
  client: AcpClient,
  params: ListDirectoriesParams = {},
): Promise<DirectoryPage> {
  const request: Record<string, unknown> = {};
  if (params.path !== undefined && params.path !== '') {
    request.path = params.path;
  }
  if (params.offset !== undefined) {
    if (!isOffset(params.offset)) {
      throw new DirectoriesError('invalid_offset', t('api.dir.badOffset'));
    }
    request.offset = params.offset;
  }
  if (params.revision !== undefined && params.revision !== '') {
    request.revision = params.revision;
  }

  const payload = await client.request<unknown>(DIRECTORIES_LIST_METHOD, request);
  return normalizeDirectoryPage(payload);
}

/**
 * 取错误码。
 *
 * 目录方法的失败是 JSON-RPC InvalidParams/InvalidRequest，
 * 真正的原因码在 `error.data.reason`（如 `directory_unavailable`、`permission_denied`），
 * `error.code` 只是 -32602 / -32600，不能直接拿来给用户看。
 */
export function directoriesErrorCode(error: unknown): string {
  if (error instanceof DirectoriesError) return error.code;
  const data = record((error as { data?: unknown } | null)?.data);
  const reason = str(data?.reason);
  if (reason) return reason;
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && code) return code;
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === 'string' && message ? message : 'unknown_error';
}

/** 是否是「没有读取权限」：整页不可用，也不能选作工作目录。 */
export function isDirectoryDenied(code: string): boolean {
  return code === 'permission_denied';
}

/** 错误码 → 界面文案。未知码保留码本身，方便定位协议问题。 */
export function directoriesErrorText(code: string): string {
  switch (code) {
    case 'permission_denied':
      return directoryDeniedText();
    case 'directory_path_invalid':
      return t('api.dir.badPath');
    case 'directory_unavailable':
      return t('api.dir.notFound');
    case 'directory_changed':
      return t('api.dir.changed');
    case 'directory_busy':
      return t('api.dir.busy');
    case 'directory_timeout':
      return t('api.dir.timeout');
    case 'invalid_offset':
      return t('api.dir.badPosition');
    case 'invalid_response':
      return t('api.dir.listFormat');
    case 'network_error':
    case 'request_timeout':
      return t('api.shared.networkCheckRetry');
    case 'acp_not_connected':
    case 'acp_connection_closed':
    case 'acp_request_timeout':
      return t('api.shared.reconnecting');
    default:
      return t('c7.dirReadFailed', { code });
  }
}
