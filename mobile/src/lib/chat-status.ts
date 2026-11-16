/** Display-only status helpers. Context occupancy is independent of turn token totals. */
import type { SessionTask } from '@monkeyai/protocol';
import type { TurnUsage } from '../types';
import { t } from '../i18n';
import { projectName } from './session-groups';

/** Explicit project identity wins; never guess project membership from matching directory paths. */
export function workspaceLabel(location: {
  cwd?: string | null;
  projectId?: string | null;
  projectName?: string | null;
  isDefaultWorkspace?: boolean;
}) {
  if (location.projectId)
    return {
      kind: 'project',
      type: t('chat.scopeProject'),
      name:
        location.projectName ||
        (location.cwd ? projectName(location.cwd) : t('chat.scopeProject')),
      icon: 'folder-kanban',
    } as const;
  if (location.isDefaultWorkspace)
    return {
      kind: 'default',
      type: t('chat.workspaceIndependent'),
      name: t('chat.workspaceIndependent'),
      icon: 'layers',
    } as const;
  return {
    kind: 'directory',
    type: t('status.workingDirectory'),
    name: location.cwd
      ? projectName(location.cwd)
      : t('chat.readingLocation'),
    icon: 'folder-open',
  } as const;
}

export function showWorkspaceRow(location: {
  projectId?: string | null;
  isDefaultWorkspace?: boolean;
  git?: boolean | null;
}): boolean {
  return (
    Boolean(location.projectId) ||
    !location.isDefaultWorkspace ||
    location.git !== false
  );
}

export function contextOccupancy(usage: TurnUsage | null) {
  const used = usage?.contextUsed;
  const window = usage?.contextWindow;
  if (
    typeof used !== 'number' ||
    !Number.isFinite(used) ||
    used < 0 ||
    typeof window !== 'number' ||
    !Number.isFinite(window) ||
    window <= 0
  )
    return null;
  return {
    used,
    window,
    percent: Math.round((used / window) * 100),
    fraction: Math.min(1, used / window),
  };
}

export function backgroundTasks(tasks: SessionTask[]): SessionTask[] {
  return tasks.filter(task => task.background || task.type === 'agent');
}

export function runningTaskCount(tasks: SessionTask[]): number {
  return backgroundTasks(tasks).filter(task => task.status === 'running')
    .length;
}

/** 状态行文本的语义分档；紧凑模式与普通模式共用同一份判定。 */
export type TaskStatusKind = 'running' | 'completed' | 'interrupted' | 'other';

/**
 * 状态行的紧凑写法（详情栏一行只放得下几个字）。
 *
 * 旧实现靠 startsWith('进行中') 解析自己生成的中文串，多语言下必然失配——
 * 现在改成按语义分档取值，不再从文案里反推状态。
 */
export function compactTaskStatus(
  kind: TaskStatusKind,
  elapsed?: string,
): string {
  switch (kind) {
    case 'running':
      return elapsed
        ? t('chat.compactRunningElapsed', { elapsed })
        : t('home.statusRunning');
    case 'completed':
      return t('home.statusIdle');
    case 'interrupted':
      return t('home.statusInterrupted');
    default:
      return '';
  }
}
