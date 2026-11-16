/**
 * [INPUT]: 依赖 `api/projects` 的 Project 形状与 `types` 的 SessionSummary。
 * [OUTPUT]: 项目 ↔ 任务的归属判断、项目任务统计与多目录展示辅助。
 * [POS]: 项目模式的纯函数层：页面只负责画，口径全部在这里，测试也在这里对齐。
 * [PROTOCOL]: 一个项目可以关联多个目录（`project.directories`），归属按「任一目录命中」判断：
 *            1. 会话带 `projectId` 时以它为准；
 *            2. 旧会话没有 `projectId`，用 cwd 落在项目的任一目录下兜底；
 *            不要在任何调用点假设项目只有 `project.cwd` 一个目录。
 */

import type { Project, ProjectDirectory } from '../api/projects';
import { normalizePath } from '../api/projects';
import type { SessionSummary } from '../types';
import { t } from '../i18n';

/** 项目关联的全部目录路径（已去重、去尾斜杠）。 */
export function projectDirectories(project: Project): string[] {
  return project.directories.map(directory => normalizePath(directory.path));
}

/** 仍存在、可以用作工作目录的目录；新建任务只能从这里挑。 */
export function usableDirectories(project: Project): ProjectDirectory[] {
  return project.directories.filter(directory => !directory.missing);
}

/** 项目是否还能用来新建任务：至少有一个目录还在。 */
export function isProjectUsable(project: Project): boolean {
  return usableDirectories(project).length > 0;
}

/**
 * 会话是否属于该项目。
 *
 * `projectId` 优先：它明确表达了「这条任务是在这个项目里建的」。
 * 没有 projectId 的老会话用 cwd 兜底——App 早期建任务时不传
 * `_meta.projectId`，只按 id 判断会让项目视图里看不到任何老任务。
 */
export function sessionBelongsToProject(
  session: SessionSummary,
  project: Project,
): boolean {
  if (session.projectId) return session.projectId === project.id;
  const cwd = normalizePath(session.cwd);
  if (!cwd) return false;
  return projectDirectories(project).includes(cwd);
}

/**
 * 项目下的任务，按原顺序（调用方通常已排好序）。
 *
 * 子会话（`parent` 有值）不算项目任务：它们由父会话的 Agent 调用发起，
 * 从父会话的子任务面板进入。桌面端项目列表同样按这个口径过滤。
 */
export function sessionsOfProject(
  sessions: readonly SessionSummary[],
  project: Project,
): SessionSummary[] {
  return sessions.filter(
    session => !session.parent && sessionBelongsToProject(session, project),
  );
}

/** 概览卡的三档统计；「全部」是四项加总。 */
export interface ProjectTaskStats {
  total: number;
  running: number;
  done: number;
  interrupted: number;
}

/**
 * 统计项目任务。
 *
 * 状态归类与任务列表同一套口径（见 SessionRow 的 STATUS_TEXT）：
 * running 算进行中；idle / created 算已完成（没在跑）；interrupted / error 算已中断。
 * 「等待输入」不属于项目统计的四档，归到进行中——它还在等用户，不算结束。
 */
export function projectTaskStats(
  sessions: readonly SessionSummary[],
): ProjectTaskStats {
  const stats: ProjectTaskStats = {
    total: sessions.length,
    running: 0,
    done: 0,
    interrupted: 0,
  };
  for (const session of sessions) {
    switch (session.status) {
      case 'running':
        stats.running += 1;
        break;
      case 'interrupted':
      case 'error':
        stats.interrupted += 1;
        break;
      default:
        stats.done += 1;
    }
  }
  return stats;
}

/**
 * 项目的目录摘要文案。
 *
 * 单目录直接给路径；多目录给「N 个目录 · 首目录」，让列表行保持一行高度，
 * 完整目录列表在项目管理页里展开，不在这里挤成一团。
 */
export function projectDirectoryLabel(project: Project): string {
  const directories = project.directories;
  if (directories.length === 0) return '';
  if (directories.length === 1) return directories[0].path;
  return t('c7.dirCount', {
    count: directories.length,
    path: directories[0].path,
  });
}

/** 项目下仍可用的默认工作目录：首个未缺失的目录，全部缺失时回落到首目录。 */
export function projectDefaultDirectory(project: Project): string {
  return usableDirectories(project)[0]?.path ?? project.cwd;
}

/**
 * 项目名兜底：服务端要求 name 非空，但归一后仍可能拿到空白串（旧数据）。
 * 名称取不到时用首目录末段，实在没有就给「未命名项目」。
 */
export function projectDisplayName(project: Project): string {
  const name = project.name.trim();
  if (name) return name;
  const path = normalizePath(project.cwd);
  const tail = path.split(/[\\/]/).filter(Boolean).pop();
  return tail || t('c7.untitledProject');
}
