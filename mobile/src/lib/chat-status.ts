/** Display-only status helpers. Context occupancy is independent of turn token totals. */
import type { SessionTask } from '@monkeyai/protocol';
import type { TurnUsage } from '../types';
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
      type: '项目',
      name:
        location.projectName ||
        (location.cwd ? projectName(location.cwd) : '项目'),
      icon: 'folder-kanban',
    } as const;
  if (location.isDefaultWorkspace)
    return {
      kind: 'default',
      type: '独立工作区',
      name: '独立工作区',
      icon: 'layers',
    } as const;
  return {
    kind: 'directory',
    type: '工作目录',
    name: location.cwd ? projectName(location.cwd) : '读取工作位置中…',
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

export function compactTaskStatus(text: string): string {
  if (text.startsWith('进行中'))
    return text
      .replace('，本轮已耗时 ', ' · ')
      .replace(/ 小时/g, '时')
      .replace(/ 分钟/g, '分')
      .replace(/ /g, '')
      .replace('·', ' · ');
  if (text.startsWith('已完成')) return '已完成';
  if (text.startsWith('已中断')) return '已中断';
  return text;
}
