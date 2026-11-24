/**
 * [INPUT]: 依赖 ACP 客户端的 `request`（连接由 store/sessions 的 acquireRuntime +
 *          ensureConnected 提供，本模块不自己建连）与 src/api/http 的错误类型。
 * [OUTPUT]: 封装 `_monkeyai/workspace/{list,read,changes,diff}` 四个方法、响应校验、
 *           unified diff 的行数统计 / hunk 解析，以及错误码中文映射。
 * [POS]: 工作区唯一的协议出口；页面与组件不自己拼方法名、不做字段兜底。
 * [PROTOCOL]: 契约见 docs/UI-REFACTOR-PLAN.md §P7：
 *             list 一页 500、目录在前；diff 只给原始文本，`+N −M` 与行号在客户端算。
 */

import type { AcpClient } from '../services';
import { ApiError, ClientError } from './http';
import { t } from '../i18n';

/** 服务端一页的条数；请求不传 limit，由服务端按这个上限截断。 */
export const WORKSPACE_PAGE_SIZE = 500;

/**
 * 只需要 `request` 一个能力。
 *
 * 用结构化子集而不是整个 AcpClient：测试可以只传一个 request 桩，
 * 页面也不该拿这个模块去连设备。
 */
export type WorkspaceClient = Pick<AcpClient, 'request'>;

/* ---------------- 响应类型 ---------------- */

/** 目录项种类；symlink 既可能是文件也可能是目录，按文件处理。 */
export type WorkspaceEntryKind = 'directory' | 'file' | 'symlink';

export interface WorkspaceEntry {
  name: string;
  /** 回传给 list/read 的路径，原样使用，不要自己拼接 */
  path: string;
  kind: WorkspaceEntryKind;
}

export interface WorkspaceListing {
  /** 本次列出的目录路径；根目录时是 cwd */
  path: string;
  entries: WorkspaceEntry[];
  /** 下一页游标；null 表示已经到底 */
  nextOffset: number | null;
}

/** read 的渲染方式；unavailable 时看 reason。 */
export type WorkspaceReadKind =
  | 'text'
  | 'html'
  | 'markdown'
  | 'image'
  | 'link'
  | 'unavailable';

/** 不可预览的原因；界面按它给中文。 */
export type WorkspaceUnavailableReason =
  | 'missing'
  | 'too_large'
  | 'binary'
  | 'not_file';

export interface WorkspaceRead {
  path: string;
  kind: WorkspaceReadKind;
  /** 仅 unavailable 时有值；未知原因也原样透传 */
  reason?: string;
  /**
   * 仅 kind === 'link' 时有值：直接交给 <Image source> 或下载器的地址。
   *
   * 非文本格式或超过 INLINE_PREVIEW_MAX_BYTES 的文件不走 workspace/read
   * 的正文通道——服务端会把整个文件塞进 JSON 走 ACP 回环，图片还会 base64
   * 膨胀 33%，大文件足以把连接拖垮。这种情况改为先签一个 link 再交给
   * HTTP 数据面。
   *
   * **取数方式与能否预览是两件事**：一份 800 KiB 的 markdown 仍然支持预览，
   * 只是正文不该走 ACP；一份 zip 走 link 且不支持预览。见 canPreview。
   */
  linkUrl?: string;
  /**
   * linkUrl 需要的请求头。
   *
   * 远程执行设备签的 grant 必须带设备票据才读得到；本机 runtime 的签名链接
   * 靠路径里的 HMAC 授权，这里为空。
   */
  linkHeaders?: Record<string, string>;
  /** 仅 kind === 'link' 时有值：文件大小，界面用来提示为什么没有内联展示 */
  size?: number;
  /**
   * 仅 kind === 'link' 时有值：内容寻址的缓存键（见 lib/file-cache）。
   *
   * 由「账号+机器+路径+大小+修改时间」算出，同键的文件不会重复下载。
   * 缺大小或修改时间时为 undefined，界面按「每次都下载」处理。
   */
  linkCacheKey?: string;
  /**
   * 仅 kind === 'link' 时有值：这个格式能不能在应用内预览。
   *
   * 与 linkUrl 存在与否无关——大文本也走 link，但仍然可以预览；zip、pdf
   * 这类走 link 且不可预览。界面据此决定渲染还是提示。
   */
  previewable?: boolean;
  /** 仅 text / html / markdown 时有值，可以是空串 */
  content?: string;
}

export type WorkspaceOperation =
  | 'created'
  | 'updated'
  | 'deleted'
  | 'renamed'
  | 'conflict';

export interface WorkspaceChange {
  path: string;
  /** 仅 renamed 时有值：改名前的路径 */
  previousPath?: string;
  operation: WorkspaceOperation;
  /** 是否已暂存；界面用它区分「已暂存 / 未暂存」 */
  staged: boolean;
}

export interface WorkspaceChanges {
  /**
   * 目录是不是 git 仓库。
   * false 时 files 恒为空——必须与「没有改动」区分成两种空态。
   */
  git: boolean;
  files: WorkspaceChange[];
}

export interface WorkspaceDiff {
  path: string;
  /** 原始 unified diff 文本；二进制或未跟踪时可能是空串 */
  diff: string;
  /** 服务端已经截断，界面要标注「diff 过长已截断」 */
  truncated: boolean;
  /** 新文件还没纳入 git，diff 可能为空 */
  untracked: boolean;
}

/* ---------------- 校验工具 ---------------- */

const ENTRY_KINDS = new Set<WorkspaceEntryKind>(['directory', 'file', 'symlink']);
const READ_KINDS = new Set<WorkspaceReadKind>([
  'text',
  'html',
  'markdown',
  'image',
  'unavailable',
]);
const OPERATIONS = new Set<WorkspaceOperation>([
  'created',
  'updated',
  'deleted',
  'renamed',
  'conflict',
]);

/** 响应异常统一成 invalid_response，和 HTTP 通道保持同一个错误码。 */
function invalid(detail: string): ApiError {
  return new ApiError(ClientError.invalidResponse, 0, t('api.ws.badResponse', { detail }));
}

/** 缺参数属于本端调用错误，单独给一个码，便于上层区分「没发出去」和「发出去坏了」。 */
function badRequest(detail: string): ApiError {
  return new ApiError('invalid_request', 0, detail);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/** sessionId 必须非空；三个方法都靠它定位会话工作目录。 */
function requireSessionId(sessionId: unknown): string {
  if (typeof sessionId !== 'string' || sessionId.length === 0) {
    throw badRequest(t('api.shared.missingSessionId'));
  }
  return sessionId;
}

/* ---------------- 四个方法 ---------------- */

export interface ListWorkspaceParams {
  sessionId: string;
  /** 省略表示根目录（会话 cwd） */
  path?: string;
  /** 翻页游标，来自上一页的 nextOffset */
  offset?: number;
}

/**
 * 列一页目录。
 *
 * path 为空时不传：服务端按会话 cwd 起步，自己拼 cwd 反而会拼错。
 */
export async function listWorkspace(
  client: WorkspaceClient,
  params: ListWorkspaceParams,
): Promise<WorkspaceListing> {
  const sessionId = requireSessionId(params.sessionId);
  const request: Record<string, unknown> = { sessionId };
  if (typeof params.path === 'string' && params.path.length > 0) {
    request.path = params.path;
  }
  if (typeof params.offset === 'number' && Number.isFinite(params.offset)) {
    const offset = Math.floor(params.offset);
    // 0 与不传等价，显式省略，避免服务端把 0 当成「从第 0 条继续」的合法游标
    if (offset > 0) request.offset = offset;
  }

  const result = await client.request<unknown>('_monkeyai/workspace/list', request);
  const record = asRecord(result);
  if (!record) throw invalid(t('api.ws.badListResult'));

  const rawEntries = record.entries;
  if (!Array.isArray(rawEntries)) throw invalid(t('api.ws.badEntries'));

  const entries: WorkspaceEntry[] = [];
  for (const raw of rawEntries) {
    const entry = asRecord(raw);
    const name = asString(entry?.name);
    const path = asString(entry?.path);
    const kind = asString(entry?.kind) as WorkspaceEntryKind | null;
    // 单个坏条目只丢自己：目录里出现一个奇怪名字不该让整棵树空掉
    if (!entry || !name || !path || !kind || !ENTRY_KINDS.has(kind)) continue;
    entries.push({ name, path, kind });
  }

  const next = typeof record.nextOffset === 'number' ? record.nextOffset : 0;
  return {
    path: asString(record.path) ?? '',
    entries,
    // 0 / 负数 / 非数字都按「没有下一页」处理
    nextOffset: Number.isFinite(next) && next > 0 ? next : null,
  };
}

export interface ReadWorkspaceParams {
  sessionId: string;
  path: string;
}

export async function workspaceDownloadUrl(client: WorkspaceClient, params: ReadWorkspaceParams): Promise<string> {
  const result = await client.request<unknown>('_monkeyai/workspace/link', {sessionId: params.sessionId, path: params.path, purpose: 'download'});
  const url = asString(asRecord(result)?.url);
  if (!url || !/^https?:\/\//i.test(url)) throw invalid(t('vx.noLinkUrl'));
  return url;
}

/** 读一个文件；kind 决定界面怎么渲染，unavailable 时按 reason 出中文。 */
export async function readWorkspace(
  client: WorkspaceClient,
  params: ReadWorkspaceParams,
): Promise<WorkspaceRead> {
  const sessionId = requireSessionId(params.sessionId);
  if (typeof params.path !== 'string' || params.path.length === 0) {
    throw badRequest(t('api.ws.missingPath'));
  }

  const result = await client.request<unknown>('_monkeyai/workspace/read', {
    sessionId,
    path: params.path,
  });
  const record = asRecord(result);
  if (!record) throw invalid(t('api.ws.badReadResult'));

  const kind = asString(record.kind) as WorkspaceReadKind | null;
  if (!kind || !READ_KINDS.has(kind)) {
    throw invalid(t('api.ws.unknownKind', { kind: String(record.kind) }));
  }

  const read: WorkspaceRead = {
    path: asString(record.path) ?? params.path,
    kind,
  };
  const reason = asString(record.reason);
  if (reason) read.reason = reason;
  const imageUrl = asString(record.imageUrl);
  if (imageUrl) read.linkUrl = imageUrl;
  const content = asString(record.content);
  if (content !== null) read.content = content;
  return read;
}

/**
 * 文件大小与修改时间（`_monkeyai/workspace/stat`）。
 *
 * 预览前先量一次：超过内联上限的文件直接走 link，不必把正文读上来。
 * stat 只回轻量字段，比 read 便宜得多。
 */
export interface WorkspaceStat {
  path: string;
  exists: boolean;
  size: number;
  mtimeMs: number;
}

export async function statWorkspace(
  client: WorkspaceClient,
  params: ReadWorkspaceParams,
): Promise<WorkspaceStat> {
  const result = await client.request<unknown>('_monkeyai/workspace/stat', {
    sessionId: requireSessionId(params.sessionId),
    path: params.path,
  });
  const record = asRecord(result);
  if (!record) return { path: params.path, exists: false, size: 0, mtimeMs: 0 };
  const size = typeof record.size === 'number' && record.size >= 0 ? record.size : 0;
  const mtimeMs =
    typeof record.mtimeMs === 'number' && Number.isFinite(record.mtimeMs)
      ? record.mtimeMs
      : 0;
  return {
    path: asString(record.path) ?? params.path,
    exists: record.exists === true,
    size,
    mtimeMs,
  };
}

export interface ChangesWorkspaceParams {
  sessionId: string;
}

/** 列工作区改动；非 git 目录返回 git:false，界面必须与「无改动」分开显示。 */
export async function changesWorkspace(
  client: WorkspaceClient,
  params: ChangesWorkspaceParams,
): Promise<WorkspaceChanges> {
  const sessionId = requireSessionId(params.sessionId);

  const result = await client.request<unknown>(
    '_monkeyai/workspace/changes',
    { sessionId },
  );
  const record = asRecord(result);
  if (!record) throw invalid(t('api.ws.badChanges'));
  if (typeof record.git !== 'boolean') throw invalid(t('api.ws.badGit'));

  const rawFiles = record.files;
  if (!Array.isArray(rawFiles)) throw invalid(t('api.ws.badFiles'));

  const files: WorkspaceChange[] = rawFiles.map((raw, index) => {
    const file = asRecord(raw);
    const path = asString(file?.path);
    const operation = asString(file?.operation) as WorkspaceOperation | null;
    if (!file || !path || !operation || !OPERATIONS.has(operation)) {
      throw invalid(t('api.ws.entryMissingFields', { index: index + 1 }));
    }
    const change: WorkspaceChange = {
      path,
      operation,
      staged: asBoolean(file.staged, false),
    };
    const previousPath = asString(file.previousPath);
    if (previousPath) change.previousPath = previousPath;
    return change;
  });

  // git:false 时服务端保证 files 为空；万一没守约，这里按协议纠正，避免假改动
  return { git: record.git, files: record.git ? files : [] };
}

export interface DiffWorkspaceParams {
  sessionId: string;
  path: string;
}

/** 读一个文件的原始 diff；行数、hunk、行号全部由客户端自己算。 */
export async function diffWorkspace(
  client: WorkspaceClient,
  params: DiffWorkspaceParams,
): Promise<WorkspaceDiff> {
  const sessionId = requireSessionId(params.sessionId);
  if (typeof params.path !== 'string' || params.path.length === 0) {
    throw badRequest(t('api.ws.missingPath'));
  }

  const result = await client.request<unknown>('_monkeyai/workspace/diff', {
    sessionId,
    path: params.path,
  });
  const record = asRecord(result);
  if (!record) throw invalid(t('api.ws.badDiffResult'));
  if (typeof record.diff !== 'string') throw invalid(t('api.ws.badDiff'));

  return {
    path: asString(record.path) ?? params.path,
    diff: record.diff,
    truncated: asBoolean(record.truncated, false),
    untracked: asBoolean(record.untracked, false),
  };
}

/* ---------------- 纯函数：diff 统计与解析 ---------------- */

/**
 * 统计 unified diff 的增删行数。
 *
 * 只数行首的 `+` / `-`，并排除文件头 `+++` / `---`——否则每个文件都会多算两行。
 * 二进制 diff 没有 hunk，自然得到 0 / 0。
 */
export function countDiffLines(diff: string): {
  added: number;
  removed: number;
} {
  let added = 0;
  let removed = 0;
  if (!diff) return { added, removed };

  for (const raw of diff.split('\n')) {
    const line = stripCR(raw);
    if (line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('+')) {
      added += 1;
    } else if (line.startsWith('-')) {
      removed += 1;
    }
  }
  return { added, removed };
}

export type DiffLineType = 'add' | 'del' | 'ctx';

export interface DiffLine {
  type: DiffLineType;
  /** 去掉行首标记后的正文 */
  text: string;
  /** 删除行与上下文行有旧行号 */
  oldLine?: number;
  /** 新增行与上下文行有新行号 */
  newLine?: number;
}

export interface DiffHunk {
  /** 原样的 hunk 头，例如 `@@ -44,8 +44,15 @@ export async function` */
  header: string;
  lines: DiffLine[];
}

/** `@@ -a,b +c,d @@ 上下文`；b/d 省略时表示 1 行。 */
const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;

/**
 * 把 unified diff 解析成 hunk 与带行号的行。
 *
 * 行号从 hunk 头起算：旧行号只给删除与上下文，新行号只给新增与上下文。
 * 截断的 diff（结束在某个 hunk 中间）按已读到的部分解析，不补、不猜。
 */
export function parseDiffHunks(diff: string): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  if (!diff) return hunks;

  const lines = diff.split('\n');
  let current: DiffHunk | null = null;
  let oldLine = 0;
  let newLine = 0;

  for (let index = 0; index < lines.length; index += 1) {
    const line = stripCR(lines[index]);

    const header = HUNK_HEADER.exec(line);
    if (header) {
      current = { header: line, lines: [] };
      hunks.push(current);
      oldLine = Number(header[1]);
      newLine = Number(header[3]);
      continue;
    }

    // hunk 之前的 `diff --git` / `index` / `---` / `+++` 全部跳过
    if (!current) continue;

    // `\ No newline at end of file`：不是内容行，也不占行号
    if (line.startsWith('\\')) continue;

    // 文件被截断时末尾会留下一个空串；不是上下文行，不能加行号
    if (line.length === 0) continue;

    if (line.startsWith('+++') || line.startsWith('---')) continue;

    if (line.startsWith('+')) {
      current.lines.push({ type: 'add', text: line.slice(1), newLine });
      newLine += 1;
      continue;
    }
    if (line.startsWith('-')) {
      current.lines.push({ type: 'del', text: line.slice(1), oldLine });
      oldLine += 1;
      continue;
    }
    // 上下文行固定以空格开头；其他前缀不属于 unified diff，忽略
    if (line.startsWith(' ')) {
      current.lines.push({
        type: 'ctx',
        text: line.slice(1),
        oldLine,
        newLine,
      });
      oldLine += 1;
      newLine += 1;
    }
  }

  return hunks;
}

function stripCR(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line;
}

/* ---------------- 文案与路径工具 ---------------- */

/** 改动类型的单字标记，和原型文件树里的 M / A / D 一致。 */
export const OPERATION_MARK: Record<WorkspaceOperation, string> = {
  created: 'A',
  updated: 'M',
  deleted: 'D',
  renamed: 'R',
  conflict: 'C',
};

/** 改动类型的中文，用在变更块与无障碍文案里。 */
/** 改动类型文案。做成取值函数，切语言才跟着变。 */
export const OPERATION_TEXT: Record<WorkspaceOperation, () => string> = {
  created: () => t('api.ws.added'),
  updated: () => t('api.ws.modified'),
  deleted: () => t('api.ws.deleted'),
  renamed: () => t('api.ws.renamed'),
  conflict: () => t('api.ws.conflict'),
};

/** 兼容 Windows 与 POSIX 两种分隔符，只做展示用。 */
export function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(part => part.length > 0);
  return parts.length > 0 ? parts[parts.length - 1] : path;
}

/** 统一成 `/` 便于比较；只用于判断前缀，不改写返回给界面的原文。 */
function toSlashes(value: string): string {
  return value.replace(/\\/g, '/');
}

/**
 * 把工作区里的绝对路径改写成相对工作目录的路径。
 *
 * 变更列表里每条都带完整绝对路径时，前缀（`/data/dev/projects/...`）占了半行，
 * 真正区分的部分反而被截断——145 个文件看下来全是同一条前缀。
 *
 * 边界：
 * - 不在 cwd 之下（服务端给了仓库外的路径）→ 原样返回，不猜
 * - path 就是 cwd 本身 → 用末段当名字
 * - Windows 路径大小写不同也算同一前缀（文件系统不区分），切出来的部分保留原大小写
 */
export function relativePath(path: string, cwd: string | null | undefined): string {
  if (!path || !cwd) return path;
  const full = toSlashes(path);
  const root = toSlashes(cwd).replace(/\/+$/, '');
  if (!root) return path;
  if (full === root) return baseName(full);

  const prefix = `${root}/`;
  // 归一化只替换字符、不改变长度，所以下标可以直接拿去切原文
  if (
    full.length > prefix.length &&
    full.slice(0, prefix.length).toLowerCase() === prefix.toLowerCase()
  ) {
    return path.slice(prefix.length);
  }
  return path;
}

/** 取父目录的各段，用于面包屑；根目录返回空数组。 */
export function parentSegments(path: string): string[] {
  const parts = path.split(/[\\/]/).filter(part => part.length > 0);
  return parts.slice(0, -1);
}

/** 错误码 → 文案；取值延迟到调用时，才跟得上当前语言。 */
const ERROR_TEXT: Record<string, () => string> = {
  permission_denied: () => t('api.ws.noPermission'),
  invalid_response: () => t('api.shared.responseUnreadable'),
  invalid_request: () => t('api.shared.incompleteParams'),
  network_error: () => t('api.shared.networkRetry'),
  request_timeout: () => t('api.shared.requestTimeout'),
  acp_not_connected: () => t('api.shared.deviceDisconnected'),
  acp_connection_closed: () => t('api.shared.deviceDisconnected'),
  acp_request_timeout: () => t('api.shared.deviceTimeout'),
  acp_no_ticket: () => t('api.shared.ticketExpired'),
  device_offline: () => t('api.shared.deviceOffline'),
};

/**
 * 错误 → 能直接显示的中文。
 *
 * 不吞未知错误：有 message 就用它，至少能看到设备到底说了什么。
 */
export function describeWorkspaceError(error: unknown): string {
  if (error instanceof ApiError) {
    return ERROR_TEXT[error.code]?.() ?? error.message ?? t('api.ws.readFailed');
  }
  const candidate = (error as { code?: unknown } | null)?.code;
  if (typeof candidate === 'string' && ERROR_TEXT[candidate]) {
    return ERROR_TEXT[candidate]();
  }
  if (error instanceof Error && error.message) return error.message;
  return t('api.ws.readFailed');
}

export function describeDownloadFailure(stage: 'link'|'download'|'saving'|'open', error: unknown): string {
  const e = asRecord(error);
  const code = String(e?.code ?? '');
  const message =
    typeof error === 'string'
      ? error
      : error instanceof Error
      ? error.message
      : String(e?.message ?? '');
  const http = /\bHTTP (\d{3})\b/i.exec(message)?.[1];
  /*
    打开失败与下载本身无关：链接拿到了、文件也落盘了，只是这台设备上没有
    能处理该类型的应用。给它单独的文案，别把「未能获取下载链接」拼在前面，
    那样读起来像是网络出了问题，把用户引向错误的排查方向。
  */
  if (stage === 'open') {
    /*
      原生侧用两种前缀表达「打不开」：
        unavailable: …  没有能处理该类型的应用（16000019 / 16000001，或定位失败）
        open_failed: …  其它原因（想定权限、文件被删、provider 异常）
      前者给引导用户改用下载的文案，后者保留原始信息便于排查。
    */
    const noApp = /\bunavailable\b|没有能打开此类文件/i.test(message);
    const raw = message.length > 200 ? message.slice(0, 200) + '…' : message;
    if (noApp) return t('vx.noAppForFile');
    return raw ? `${t('vx.openFileFailed')} · ${raw}` : t('vx.openFileFailed');
  }
  // 下载失败优先给可操作的原因；未知错误再附原始报错，便于定位设备/网络问题。
  const known = Object.hasOwn(ERROR_TEXT, code) ? code : Object.keys(ERROR_TEXT).find(key => message === key);
  const reason = known ? ERROR_TEXT[known]() : http === '403' ? t('api.ws.noPermission') : http ? 'HTTP ' + http :
    /ENOSPC|no space left|out of space|空间不足/i.test(message) ? t('vx.downloadNoSpace') :
    /timed? ?out|timeout|超时/i.test(message) ? t('api.shared.requestTimeout') :
    /offline|not connected|network connection|unknownhost|network is unreachable|网络连接/i.test(message) ? t('api.shared.networkRetry') : '';
  const label = t(stage === 'link' ? 'vx.downloadLinkFailed' : stage === 'saving' ? 'common.saveFailed' : 'vx.downloadFileFailed');
  // 原始报错可能含签名链接或本地路径；这里按用户要求保留，截断超长文本避免撑坏弹层。
  const raw = message.length > 600 ? message.slice(0, 600) + '…' : message;
  const details = [reason, raw && raw !== reason && raw !== known ? raw : ''].filter(Boolean);
  return details.length > 0 ? label + ' · ' + details.join(' · ') : label;
}
