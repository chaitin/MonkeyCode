/**
 * [INPUT]: 原始工具身份、参数与状态；行标题可另外读取 runtime summary。
 * [OUTPUT]: 由 payload 确定的简短调用信息（不重复工具名）、文件增删行数、相邻活动匹配、批次标题与时间文案。
 * [POS]: 手机工具行的纯格式化层；展开信息不读取模型 summary / description / title，也不回显完整参数或输出。
 * [PROTOCOL]: 变更时更新此头部，然后检查 mobile/guidelines.md。
 */
import type { ToolCallDetail } from '../types';

/** Keep model-authored labels outside the payload formatter's input contract. */
type ToolPayload = Pick<
  ToolCallDetail,
  'name' | 'input' | 'status' | 'isError'
>;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function text(input: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys)
    if (typeof input[key] === 'string' && input[key])
      return input[key] as string;
  return '';
}
const oneLine = (value: string) => value.replace(/\s+/g, ' ').trim();
const preview = (value: string, maxLength = 160) => {
  const line = oneLine(value);
  return line.length > maxLength ? `${line.slice(0, maxLength)}…` : line;
};

export function toolStatus(
  call: Pick<ToolPayload, 'status' | 'isError'>,
): ToolCallDetail['status'] {
  return call.isError ? 'failed' : call.status;
}
export function displayToolPath(path: string, cwd = ''): string {
  const normalized = path.replace(/\\/g, '/');
  const root = cwd.replace(/\\/g, '/').replace(/\/+$/, '');
  const windows = /^[a-z]:\//i.test(normalized);
  const target = windows ? normalized.toLowerCase() : normalized;
  const base = windows ? root.toLowerCase() : root;
  if (root && target === base) return '.';
  if (root && target.startsWith(base + '/'))
    return normalized.slice(root.length + 1);
  return normalized.startsWith('/') || windows
    ? normalized.split('/').filter(Boolean).at(-1) ?? normalized
    : normalized;
}

/** Exact inserted/deleted line counts for an Edit replacement; large diffs omit counts. */
function changedLines(
  before: string,
  after: string,
): { added: number; removed: number } | null {
  const lines = (value: string) =>
    value ? value.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n') : [];
  const a = lines(before),
    b = lines(after);
  let start = 0,
    endA = a.length,
    endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const old = a.slice(start, endA),
    next = b.slice(start, endB);
  if (old.length * next.length > 1_000_000) return null;
  const lengths = new Uint32Array(next.length + 1);
  for (const line of old) {
    let previous = 0;
    for (let j = 1; j <= next.length; j++) {
      const above = lengths[j];
      lengths[j] =
        line === next[j - 1]
          ? previous + 1
          : Math.max(lengths[j], lengths[j - 1]);
      previous = above;
    }
  }
  return {
    added: next.length - lengths[next.length],
    removed: old.length - lengths[next.length],
  };
}
function editCounts(input: Record<string, unknown>): string {
  const edits = Array.isArray(input.edits) ? input.edits : [input];
  let added = 0,
    removed = 0;
  for (const raw of edits) {
    const edit = record(raw);
    // The number of replace_all matches is not present in the request.
    if (
      edit.replace_all === true ||
      typeof edit.old_string !== 'string' ||
      typeof edit.new_string !== 'string'
    )
      return '';
    const counts = changedLines(edit.old_string, edit.new_string);
    if (!counts) return '';
    added += counts.added;
    removed += counts.removed;
  }
  return added || removed ? ` (+${added} -${removed})` : '';
}

/** Bounded operation information from the payload; never model summaries, code or output. */
export function describeToolAction(call: ToolPayload, cwd = ''): string | null {
  const input = record(call.input);
  const name = call.name.replace(/^mcp__.*?__/, '').toLowerCase();
  const status = toolStatus(call);
  const path = preview(
    displayToolPath(text(input, 'file_path', 'notebook_path', 'path'), cwd),
  );
  const verb = (done: string, doing: string, pending: string, failed: string) =>
    status === 'completed'
      ? done
      : status === 'in_progress'
      ? doing
      : status === 'pending'
      ? pending
      : failed;
  if (name === 'executecode' || name === 'execute_code') {
    if (!text(input, 'code').trim()) return null;
    return verb(
      '执行了一些代码',
      '正在执行代码',
      '准备执行代码',
      '执行代码失败',
    );
  }
  if (['edit', 'notebookedit', 'edit_file'].includes(name)) {
    if (!path) return null;
    const target = `${path} 文件`;
    return verb(
      `编辑了 ${target}${status === 'completed' ? editCounts(input) : ''}`,
      `正在编辑 ${target}`,
      `准备编辑 ${target}`,
      `编辑 ${target} 失败`,
    );
  }
  if (['write', 'write_file'].includes(name)) {
    if (!path) return null;
    return verb(
      `写入了 ${path}`,
      `正在写入 ${path}`,
      `准备写入 ${path}`,
      `写入 ${path} 失败`,
    );
  }
  if (['read', 'read_file', 'read_image', 'view_image'].includes(name)) {
    if (!path) return null;
    return verb(
      `读取了 ${path}`,
      `正在读取 ${path}`,
      `准备读取 ${path}`,
      `读取 ${path} 失败`,
    );
  }
  if (
    ['bash', 'powershell', 'cmd', 'execute_command', 'exec_command'].includes(
      name,
    )
  ) {
    const command = preview(text(input, 'command', 'cmd'));
    if (!command) return null;
    const target = `：${command}`;
    return verb(
      `执行了命令${target}`,
      `正在执行命令${target}`,
      `准备执行命令${target}`,
      `执行命令失败${target}`,
    );
  }
  if (['grep', 'glob', 'search', 'search_files'].includes(name)) {
    const pattern = preview(text(input, 'pattern', 'query'), 100);
    if (!pattern && !path) return null;
    return verb(
      `检索了 ${pattern || path || '文件'}`,
      `正在检索 ${pattern || path || '文件'}`,
      `准备检索 ${pattern || path || '文件'}`,
      `检索 ${pattern || path || '文件'} 失败`,
    );
  }
  if (name === 'websearch' || name === 'browser_research') {
    const query = preview(
      text(input, 'query') ||
        (Array.isArray(input.queries)
          ? input.queries
              .filter((item): item is string => typeof item === 'string')
              .slice(0, 3)
              .join('；')
          : ''),
    );
    if (!query) return null;
    const target = `：${query}`;
    return verb(
      `搜索了网页资料${target}`,
      `正在搜索网页资料${target}`,
      `准备搜索网页资料${target}`,
      `搜索网页资料失败${target}`,
    );
  }
  if (name === 'webfetch' || name === 'browser_builtin_open') {
    const url = preview(text(input, 'url'));
    if (!url) return null;
    const target = `：${url}`;
    return verb(
      `读取了网页内容${target}`,
      `正在读取网页内容${target}`,
      `准备读取网页内容${target}`,
      `读取网页内容失败${target}`,
    );
  }
  if (name === 'apply_patch') {
    const patch =
      typeof call.input === 'string'
        ? call.input
        : text(input, 'patch', 'patch_text');
    const files = [
      ...patch.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm),
    ];
    if (!files.length) return null;
    const targets = files
      .slice(0, 3)
      .map(match => displayToolPath(match[1].trim(), cwd))
      .join('、');
    const target = `${preview(targets)}${
      files.length > 3 ? ` 等 ${files.length} 个文件` : ''
    }`;
    return verb(
      `修改了 ${target}`,
      `正在修改 ${target}`,
      `准备修改 ${target}`,
      `修改 ${target} 失败`,
    );
  }
  // Unsupported tools have no expandable information, even if model labels exist.
  return null;
}

// Built-ins present in runtime/store/display.go, protocol resource discovery,
// and the desktop plan-tool list. These are labels only, never expandable info.
const BUILTIN_ACTIONS: Record<string, readonly [string, string]> = {
  tasklist: ['查看了任务列表', '查看任务列表'],
  taskget: ['查看了任务详情', '查看任务详情'],
  taskcreate: ['创建了任务', '创建任务'],
  taskupdate: ['更新了任务', '更新任务'],
  taskoutput: ['读取了任务输出', '读取任务输出'],
  taskstop: ['停止了任务', '停止任务'],
  todowrite: ['更新了计划', '更新计划'],
  agent: ['启动了子任务', '启动子任务'],
  sendmessage: ['发送了消息', '发送消息'],
  askuserquestion: ['询问了你的意见', '向你提问'],
  enterplanmode: ['进入了规划模式', '进入规划模式'],
  exitplanmode: ['提交了执行计划', '提交执行计划'],
  capabilitysearch: ['检索了可用能力', '检索可用能力'],
  toolsearch: ['检索了工具', '检索工具'],
  toolload: ['加载了工具', '加载工具'],
  skillsearch: ['检索了技能', '检索技能'],
  skillload: ['加载了技能', '加载技能'],
  skill: ['使用了技能', '使用技能'],
  workflow: ['执行了工作流', '执行工作流'],
  structuredoutput: ['生成了结构化结果', '生成结构化结果'],
  mcplistresources: ['查看了资源列表', '查看资源列表'],
  mcpreadresource: ['读取了资源', '读取资源'],
  lsp: ['查询了代码信息', '查询代码信息'],
  read: ['读取了文件', '读取文件'],
  readimage: ['读取了图片', '读取图片'],
  write: ['写入了文件', '写入文件'],
  edit: ['编辑了文件', '编辑文件'],
  notebookedit: ['编辑了笔记本', '编辑笔记本'],
  bash: ['执行了命令', '执行命令'],
  grep: ['检索了文件', '检索文件'],
  glob: ['查找了文件', '查找文件'],
  websearch: ['搜索了网页资料', '搜索网页资料'],
  webfetch: ['读取了网页内容', '读取网页内容'],
  executecode: ['执行了一些代码', '执行代码'],
};
const BUILTIN_ALIASES: Record<string, string> = {
  read_file: 'read',
  read_image: 'readimage',
  view_image: 'readimage',
  write_file: 'write',
  edit_file: 'edit',
  powershell: 'bash',
  cmd: 'bash',
  execute_command: 'bash',
  exec_command: 'bash',
  search: 'grep',
  search_files: 'grep',
  execute_code: 'executecode',
};
function builtinToolLabel(call: ToolPayload): string | undefined {
  const name = call.name.toLowerCase();
  const actions = BUILTIN_ACTIONS[BUILTIN_ALIASES[name] ?? name];
  if (!actions) return undefined;
  const [done, action] = actions;
  const status = toolStatus(call);
  return status === 'completed'
    ? done
    : status === 'in_progress'
    ? `正在${action}`
    : status === 'pending'
    ? `准备${action}`
    : `${action}失败`;
}
export function toolRowLabel(call: ToolCallDetail, cwd = ''): string {
  const mcp = /^mcp__(.+?)__(.+)$/.exec(call.name);
  const fallback = mcp
    ? `调用了 ${mcp[2]} 工具`
    : builtinToolLabel(call) ?? call.name;
  const readable = (label?: string) =>
    label && oneLine(label).toLowerCase() !== call.name.toLowerCase()
      ? label
      : undefined;
  return oneLine(
    readable(call.summary) ||
      readable(call.description) ||
      describeToolAction(call, cwd) ||
      fallback,
  );
}

/**
 * 带内层调用的 ExecuteCode 行标题。
 *
 * 有引擎可读摘要就用摘要（与桌面一致），否则统一说「批量执行」：
 * 这一行下面还要列出具体操作，再写「执行了一些代码」等于什么也没说。
 */
export function toolBatchLabel(call: ToolCallDetail): string {
  const readable = (label?: string) => {
    const line = oneLine(label ?? '');
    return line && line.toLowerCase() !== call.name.toLowerCase() ? line : '';
  };
  return readable(call.summary) || readable(call.description) || '批量执行';
}

/** Only offer expansion when the formatted payload adds information to the row. */
export function toolCallInformation(
  call: ToolPayload,
  label: string,
): string | null {
  const name = call.name.replace(/^mcp__.*?__/, '').toLowerCase();
  if (name === 'executecode' || name === 'execute_code') return null;
  const information = describeToolAction(call);
  if (!information) return null;
  const identity = preview(call.name);
  const content = (value: string) => {
    const line = oneLine(value);
    if (
      identity &&
      line.slice(0, identity.length).toLowerCase() === identity.toLowerCase()
    ) {
      const rest = line.slice(identity.length);
      if (/^\s*[·:：]\s*/.test(rest)) return rest.replace(/^\s*[·:：]\s*/, '');
    }
    return line;
  };
  return content(information) === content(label) ? null : information;
}

export function sameToolActivity(
  a: ToolCallDetail,
  b: ToolCallDetail,
): boolean {
  if (toolStatus(a) !== toolStatus(b)) return false;
  // A runtime batch summary deliberately describes multiple tools with the same activity.
  if (a.summary && b.summary && oneLine(a.summary) === oneLine(b.summary))
    return true;
  const label = toolRowLabel(a);
  const sameLabel = Boolean(label && label === toolRowLabel(b));
  // Distinct raw payloads can be indistinguishable in this UI (e.g. MCP code
  // evaluations). Keep every call in the group, while drawing the row only once.
  if (
    sameLabel &&
    !toolCallInformation(a, label) &&
    !toolCallInformation(b, label)
  )
    return true;
  if (a.summary || b.summary) return false;
  if (a.name !== b.name) return false;
  try {
    return (
      a.kind === b.kind &&
      JSON.stringify(a.input) === JSON.stringify(b.input) &&
      sameLabel
    );
  } catch {
    return false;
  }
}
/**
 * 工具类别（T20）。
 *
 * 只按工具名归一到一个粗类别：行里要的是一眼看出「这是命令 / 读文件 / 搜索 / 联网」，
 * 而不是每种 MCP 工具都配一枚图标。桌面端 apps/web 的 toolActionIcons 用同一套分类，
 * 手机端在 ui/Icon 里挑形状最接近的 Lucide 图标。
 */
export type ToolKind =
  | 'command'
  | 'read'
  | 'edit'
  | 'search'
  | 'web'
  | 'code'
  | 'image'
  | 'skill'
  | 'other';

const TOOL_KIND_BY_NAME: Record<string, ToolKind> = {
  bash: 'command',
  powershell: 'command',
  cmd: 'command',
  execute_command: 'command',
  exec_command: 'command',
  read: 'read',
  read_file: 'read',
  read_image: 'image',
  view_image: 'image',
  write: 'edit',
  write_file: 'edit',
  edit: 'edit',
  edit_file: 'edit',
  notebookedit: 'edit',
  apply_patch: 'edit',
  grep: 'search',
  glob: 'search',
  search: 'search',
  search_files: 'search',
  websearch: 'web',
  browser_research: 'web',
  webfetch: 'web',
  browser_builtin_open: 'web',
  executecode: 'code',
  execute_code: 'code',
  skill: 'skill',
  skillload: 'skill',
  skillsearch: 'search',
  toolsearch: 'search',
  capabilitysearch: 'search',
  tasklist: 'read',
  taskget: 'read',
  todowrite: 'edit',
};

/** 归一工具类别；未知工具落到 other。 */
export function toolKind(name: string): ToolKind {
  const normalized = name.replace(/^mcp__.*?__/, '').toLowerCase();
  return TOOL_KIND_BY_NAME[normalized] ?? 'other';
}

export function shortToolDuration(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  return seconds < 60
    ? `${seconds}s`
    : seconds % 60
    ? `${minutes}m${seconds % 60}s`
    : `${minutes}m`;
}
