/**
 * [INPUT]: 原始工具身份、参数与状态；行标题可另外读取 runtime summary。
 * [OUTPUT]: 由 payload 确定的简短调用信息（不重复工具名）、文件增删行数、相邻活动匹配、批次标题与时间文案。
 * [POS]: 手机工具行的纯格式化层；展开信息不读取模型 summary / description / title，也不回显完整参数或输出。
 * [PROTOCOL]: 变更时更新此头部，然后检查 mobile/guidelines.md。
 */
import { t } from '../i18n';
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
      t('tools.codeDone'),
      t('tools.codeRunning'),
      t('tools.codePending'),
      t('tools.codeFailed'),
    );
  }
  if (['edit', 'notebookedit', 'edit_file'].includes(name)) {
    if (!path) return null;
    const target = t('tools.fileTarget', { path });
    return verb(
      // 增删行数是纯符号片段，接在标题后，不参与语序
      t('tools.editDone', { target }) +
        (status === 'completed' ? editCounts(input) : ''),
      t('tools.editRunning', { target }),
      t('tools.editPending', { target }),
      t('tools.editFailed', { target }),
    );
  }
  if (['write', 'write_file'].includes(name)) {
    if (!path) return null;
    return verb(
      t('tools.writeDone', { target: path }),
      t('tools.writeRunning', { target: path }),
      t('tools.writePending', { target: path }),
      t('tools.writeFailed', { target: path }),
    );
  }
  if (['read', 'read_file', 'read_image', 'view_image'].includes(name)) {
    if (!path) return null;
    return verb(
      t('tools.readDone', { target: path }),
      t('tools.readRunning', { target: path }),
      t('tools.readPending', { target: path }),
      t('tools.readFailed', { target: path }),
    );
  }
  if (
    ['bash', 'powershell', 'cmd', 'execute_command', 'exec_command'].includes(
      name,
    )
  ) {
    const command = preview(text(input, 'command', 'cmd'));
    if (!command) return null;
    return verb(
      t('tools.commandDone', { target: command }),
      t('tools.commandRunning', { target: command }),
      t('tools.commandPending', { target: command }),
      t('tools.commandFailed', { target: command }),
    );
  }
  if (['grep', 'glob', 'search', 'search_files'].includes(name)) {
    const pattern = preview(text(input, 'pattern', 'query'), 100);
    if (!pattern && !path) return null;
    const target = pattern || path || t('tools.fallbackTarget');
    return verb(
      t('tools.searchDone', { target }),
      t('tools.searchRunning', { target }),
      t('tools.searchPending', { target }),
      t('tools.searchFailed', { target }),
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
    return verb(
      t('tools.webSearchDone', { target: query }),
      t('tools.webSearchRunning', { target: query }),
      t('tools.webSearchPending', { target: query }),
      t('tools.webSearchFailed', { target: query }),
    );
  }
  if (name === 'webfetch' || name === 'browser_builtin_open') {
    const url = preview(text(input, 'url'));
    if (!url) return null;
    return verb(
      t('tools.webFetchDone', { target: url }),
      t('tools.webFetchRunning', { target: url }),
      t('tools.webFetchPending', { target: url }),
      t('tools.webFetchFailed', { target: url }),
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
      .join(t('tools.querySeparator'));
    const target =
      preview(targets) +
      (files.length > 3 ? t('tools.moreFiles', { count: files.length }) : '');
    return verb(
      t('tools.patchDone', { target }),
      t('tools.patchRunning', { target }),
      t('tools.patchPending', { target }),
      t('tools.patchFailed', { target }),
    );
  }
  /*
    新增内置工具：行标题统一成「动作：参数」，动作名取 actionsShort，
    这样每种语言都不必为每个工具再写四份完整句子。
  */
  const labelled = (actionKey: string, target: string) => {
    if (!target) return null;
    const action = t(`tools.actionsShort.${actionKey}`);
    return verb(
      t('tools.actionDone', { action, target }),
      t('tools.actionRunning', { action, target }),
      t('tools.actionPending', { action, target }),
      t('tools.actionFailed', { action, target }),
    );
  };
  const memoryTarget = () => {
    const scope = text(input, 'scope');
    const id = text(input, 'id', 'summary');
    const label =
      scope === 'user'
        ? t('tools.memoryUser')
        : scope === 'project'
        ? t('tools.memoryProject')
        : '';
    return [label, preview(id)].filter(Boolean).join(' · ');
  };
  if (name === 'croncreate') {
    const cron = preview(text(input, 'cron'), 80);
    if (!cron) return null;
    const prompt = preview(text(input, 'prompt'), 80);
    return labelled(
      'cronCreate',
      prompt ? `${cron} · ${prompt}` : cron,
    );
  }
  if (name === 'schedulewakeup') {
    const prompt = preview(text(input, 'prompt'), 80);
    const delay = input.delay_seconds;
    if (input.stop === true) return labelled('scheduleWakeup', t('tools.wakeupStop'));
    const seconds = typeof delay === 'number' ? String(delay) : '';
    const target = [seconds ? t('tools.seconds', { seconds }) : '', prompt]
      .filter(Boolean)
      .join(' · ');
    return labelled('scheduleWakeup', target);
  }
  if (name === 'crondelete') {
    return labelled('cronDelete', preview(text(input, 'id'), 60));
  }
  if (name === 'memoryread' || name === 'memorydelete') {
    return labelled(
      name === 'memoryread' ? 'memoryRead' : 'memoryDelete',
      memoryTarget(),
    );
  }
  if (name === 'memorywrite') {
    return labelled('memoryWrite', memoryTarget());
  }
  if (name === 'memorysearch') {
    return labelled('memorySearch', preview(text(input, 'query'), 100));
  }
  if (name === 'enterworktree') {
    return labelled('enterWorktree', preview(text(input, 'name'), 60));
  }
  if (name === 'exitworktree') {
    const action = text(input, 'action');
    const path = preview(text(input, 'worktree_path'), 80);
    const target =
      action === 'keep'
        ? t('tools.worktreeKeep')
        : action === 'remove'
        ? t('tools.worktreeRemove')
        : path;
    return labelled('exitWorktree', target);
  }
  if (name === 'sendusermessage') {
    return labelled('sendUserMessage', preview(text(input, 'message'), 100));
  }
  if (name === 'reportfindings') {
    const findings = Array.isArray(input.findings) ? input.findings.length : 0;
    return labelled(
      'reportFindings',
      Array.isArray(input.findings) ? t('tools.findingCount', { count: findings }) : '',
    );
  }
  if (name === 'presentfiles') {
    const items = Array.isArray(input.items) ? input.items : [];
    const titles = items
      .map(item => {
        const row = record(item);
        return preview(
          text(row, 'title') || displayToolPath(text(row, 'target'), cwd),
          60,
        );
      })
      .filter(Boolean);
    if (!titles.length) return null;
    const head = titles.slice(0, 2).join(t('tools.querySeparator'));
    return labelled(
      'presentFiles',
      titles.length > 2
        ? head + t('tools.moreFiles', { count: titles.length })
        : head,
    );
  }
  // Unsupported tools have no expandable information, even if model labels exist.
  return null;
}

// Built-ins present in runtime/store/display.go, protocol resource discovery,
// and the desktop plan-tool list. These are labels only, never expandable info.
/**
 * 内置工具 → tools.actions / tools.actionsShort 的键。
 *
 * 这里只留工具名到文案键的映射，文案本身在 locales 里：
 * 中文的「查看了 X」在日语里是「X を表示」，直接把中文句子拆成
 * 前缀 + 动作拼不出来，必须整句查表。
 */
const BUILTIN_ACTION_KEYS: Record<string, string> = {
  tasklist: 'listTasks',
  taskget: 'getTask',
  taskcreate: 'createTask',
  taskupdate: 'updateTask',
  taskoutput: 'readTaskOutput',
  taskstop: 'stopTask',
  todowrite: 'updatePlan',
  agent: 'startSubtask',
  sendmessage: 'sendMessage',
  askuserquestion: 'askUser',
  enterplanmode: 'enterPlan',
  exitplanmode: 'exitPlan',
  capabilitysearch: 'searchCapabilities',
  toolsearch: 'searchTools',
  toolload: 'loadTool',
  skillsearch: 'searchSkills',
  skillload: 'loadSkill',
  skill: 'useSkill',
  workflow: 'runWorkflow',
  structuredoutput: 'structuredOutput',
  mcplistresources: 'listResources',
  mcpreadresource: 'readResource',
  lsp: 'queryCode',
  read: 'readFile',
  readimage: 'readImage',
  write: 'writeFile',
  edit: 'editFile',
  notebookedit: 'editNotebook',
  bash: 'runCommand',
  grep: 'searchFiles',
  glob: 'findFiles',
  websearch: 'searchWeb',
  webfetch: 'fetchWeb',
  executecode: 'runCode',
  apply_patch: 'patch',
  croncreate: 'cronCreate',
  cronlist: 'cronList',
  crondelete: 'cronDelete',
  schedulewakeup: 'scheduleWakeup',
  memoryread: 'memoryRead',
  memorywrite: 'memoryWrite',
  memorysearch: 'memorySearch',
  memorydelete: 'memoryDelete',
  enterworktree: 'enterWorktree',
  exitworktree: 'exitWorktree',
  sendusermessage: 'sendUserMessage',
  reportfindings: 'reportFindings',
  presentfiles: 'presentFiles',
  getcurrenttime: 'currentTime',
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
  const key = BUILTIN_ACTION_KEYS[BUILTIN_ALIASES[name] ?? name];
  if (!key) return undefined;
  const status = toolStatus(call);
  if (status === 'completed') return t(`tools.actions.${key}`);
  const action = t(`tools.actionsShort.${key}`);
  return status === 'in_progress'
    ? t('tools.running', { action })
    : status === 'pending'
    ? t('tools.prepared', { action })
    : t('tools.failed', { action });
}
export function toolRowLabel(call: ToolCallDetail, cwd = ''): string {
  const mcp = /^mcp__(.+?)__(.+)$/.exec(call.name);
  const fallback = mcp
    ? t('tools.mcpCalled', { name: mcp[2] })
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
  return (
    readable(call.summary) || readable(call.description) || t('tools.batch')
  );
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
