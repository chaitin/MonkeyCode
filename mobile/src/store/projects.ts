/**
 * [INPUT]: 依赖 api/projects 的六个封装、store/sessions 的运行时（acquireRuntime/ensureConnected）。
 * [OUTPUT]: `useProjects(machineId)`：项目列表、加载态、错误码，以及增删改的写操作。
 * [POS]: 项目数据的唯一来源；项目页、项目管理页、新建任务页共用这一份，不再各自拉列表。
 * [PROTOCOL]: 列表缓存按 machineId 隔离（换设备必须清空）；写操作成功后就地更新，
 *             并顺带静默重拉一次，保证与桌面端的 projects.json 对齐。
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import {
  createProject as apiCreateProject,
  listProjects,
  projectsErrorCode,
  projectsErrorText,
  removeProject as apiRemoveProject,
  renameProject as apiRenameProject,
  type Project,
} from '../api/projects';
import { createLogger, describeError } from '../lib/log';
import {
  acquireRuntime,
  ensureConnected,
  releaseRuntime,
  type SessionRuntime,
} from './sessions';

const log = createLogger('projects');

export interface ProjectsError {
  code: string;
  message: string;
}

export interface ProjectsSnapshot {
  projects: Project[];
  loading: boolean;
  error: ProjectsError | null;
  /** 成功拉过一次的时间；null 表示还没成功过（冷启动第一帧） */
  updatedAt: number | null;
}

interface ProjectsState extends ProjectsSnapshot {
  machineId: string | null;
}

const state: ProjectsState = {
  machineId: null,
  projects: [],
  loading: false,
  error: null,
  updatedAt: null,
};

const listeners = new Set<() => void>();
let active: SessionRuntime | null = null;
let inflight: Promise<void> | null = null;
/** 换设备/换账号时递增，晚到的响应不再写回 */
let generation = 0;

function emit(): void {
  for (const listener of [...listeners]) listener();
}

function snapshot(): ProjectsSnapshot {
  return {
    projects: state.projects,
    loading: state.loading,
    error: state.error,
    updatedAt: state.updatedAt,
  };
}

function bindMachine(machineId: string): void {
  if (state.machineId === machineId) return;
  state.machineId = machineId;
  state.projects = [];
  state.loading = false;
  state.error = null;
  state.updatedAt = null;
  generation += 1;
  emit();
}

function toError(error: unknown): ProjectsError {
  const code = projectsErrorCode(error);
  return { code, message: projectsErrorText(code) };
}

/** 拉一次项目列表；silent=true 不切 loading、失败不清空已有列表。 */
export function refreshProjects(silent = false): Promise<void> {
  const machineId = state.machineId;
  const runtime = active;
  if (!machineId || !runtime) return Promise.resolve();
  if (inflight) return inflight;

  const run = generation;
  if (!silent) {
    state.loading = true;
    state.error = null;
    emit();
  }

  inflight = (async () => {
    try {
      await ensureConnected(runtime);
      const projects = await listProjects(runtime.client);
      if (run !== generation) return;
      state.projects = projects;
      state.error = null;
      state.updatedAt = Date.now();
    } catch (error) {
      if (run !== generation) return;
      log.warn('读取项目列表失败', describeError(error));
      state.error = toError(error);
    } finally {
      if (run === generation) {
        state.loading = false;
        emit();
      }
    }
  })();

  const done = inflight;
  done
    .finally(() => {
      if (inflight === done) inflight = null;
    })
    .catch(() => undefined);
  return done;
}

/**
 * 写操作共用的执行壳。
 *
 * 不依赖模块级 `active`：创建项目时页面可能已经切走（选目录页在
 * 项目页卸载之后），这时 active 已被清空。自己取一次运行时引用，
 * 用完释放，refs 归零后会按 linger 正常回收。
 */
async function withMachine<T>(
  machineId: string,
  work: (runtime: SessionRuntime) => Promise<T>,
): Promise<T> {
  const runtime = acquireRuntime(machineId);
  try {
    await ensureConnected(runtime);
    return await work(runtime);
  } finally {
    releaseRuntime(machineId);
  }
}

/** 新建项目（单目录；多目录是后续协议能力）。 */
export async function createNewProject(
  machineId: string,
  name: string,
  cwd: string,
): Promise<Project> {
  const project = await withMachine(machineId, runtime =>
    apiCreateProject(runtime.client, { name: name.trim(), cwd }),
  );
  state.projects = [project, ...state.projects.filter(item => item.id !== project.id)];
  emit();
  refreshProjects(true).catch(() => undefined);
  return project;
}

/** 重命名项目。 */
export async function renameExistingProject(
  machineId: string,
  id: string,
  name: string,
): Promise<Project> {
  const project = await withMachine(machineId, runtime =>
    apiRenameProject(runtime.client, id, name.trim()),
  );
  state.projects = state.projects.map(item =>
    item.id === project.id ? project : item,
  );
  emit();
  return project;
}

/** 移除项目：只从列表隐藏，不删本地文件。 */
export async function removeExistingProject(
  machineId: string,
  id: string,
): Promise<void> {
  const projects = await withMachine(machineId, runtime =>
    apiRemoveProject(runtime.client, id),
  );
  state.projects = projects;
  emit();
}

/**
 * 项目列表钩子。
 *
 * 首个挂载它的页面负责建立连接并拉取；页面卸载后连接按 refs 延迟回收，
 * 与任务列表共用同一条 ACP 连接（acquireRuntime 是引用计数）。
 */
export function useProjects(machineId: string): ProjectsSnapshot & {
  refresh(): Promise<void>;
} {
  const [current, setCurrent] = useState<ProjectsSnapshot>(() => snapshot());
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    if (!machineId) {
      bindMachine('');
      active = null;
      return () => {
        mounted.current = false;
      };
    }

    bindMachine(machineId);
    const runtime = acquireRuntime(machineId);
    active = runtime;

    const listener = () => {
      if (mounted.current) setCurrent(snapshot());
    };
    listeners.add(listener);
    listener();

    refreshProjects().catch(() => undefined);

    return () => {
      mounted.current = false;
      listeners.delete(listener);
      // 没有其它页面在看项目时，清掉运行时指针，写操作不再打到旧设备
      if (listeners.size === 0 && active === runtime) active = null;
      releaseRuntime(machineId);
    };
  }, [machineId]);

  const refresh = useCallback(() => refreshProjects(false), []);

  return { ...current, refresh };
}

/** 测试与调试用：清空状态。 */
export function resetProjectsForTests(): void {
  listeners.clear();
  inflight = null;
  active = null;
  generation += 1;
  state.machineId = null;
  state.projects = [];
  state.loading = false;
  state.error = null;
  state.updatedAt = null;
}
