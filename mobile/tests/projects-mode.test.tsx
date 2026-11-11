/**
 * [INPUT]: 依赖 ProjectsScreen / ProjectsManageScreen、api/projects 与 lib/project-tasks。
 * [OUTPUT]: 覆盖多目录归一、项目归属（含 projectId 与 cwd 兜底）、概览统计与两个原型页面。
 * [POS]: 项目模式（原型 16L / 17L）的回归；store 用桩替换，不连设备。
 * [PROTOCOL]: 一个项目可关联多个目录——测试里固定放一个双目录项目，
 *            归属判断必须命中第二个目录，防止实现退化成单 cwd 一对一。
 */

import React from 'react';

jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);

const mockProjects = [
  {
    id: 'p-1',
    name: 'api',
    directories: [
      { path: '/work/api', missing: false },
      { path: '/work/web', missing: false },
    ],
    cwd: '/work/api',
    createdAt: '2026-10-30T10:00:00.000Z',
    missing: false,
  },
  {
    id: 'p-2',
    name: 'docs',
    directories: [{ path: '/work/docs', missing: false }],
    cwd: '/work/docs',
    createdAt: '2026-10-29T10:00:00.000Z',
    missing: false,
  },
];

const mockSessions: {
  sessionId: string;
  title: string;
  cwd: string;
  updatedAt: string;
  status: 'running' | 'idle' | 'interrupted';
  isDefaultWorkspace: boolean;
  projectId?: string;
}[] = [
  {
    sessionId: 's-1',
    title: '修复登录重定向',
    cwd: '/work/api',
    updatedAt: '2026-10-31T10:00:00.000Z',
    status: 'running',
    isDefaultWorkspace: false,
    projectId: 'p-1',
  },
  {
    sessionId: 's-2',
    title: '第二目录的历史任务',
    cwd: '/work/web',
    updatedAt: '2026-10-31T09:00:00.000Z',
    status: 'idle',
    isDefaultWorkspace: false,
  },
  {
    sessionId: 's-3',
    title: '别的目录的任务',
    cwd: '/work/other',
    updatedAt: '2026-10-31T08:00:00.000Z',
    status: 'interrupted',
    isDefaultWorkspace: false,
  },
  {
    sessionId: 's-4',
    title: '文档任务',
    cwd: '/work/docs',
    updatedAt: '2026-10-30T08:00:00.000Z',
    status: 'idle',
    isDefaultWorkspace: false,
    projectId: 'p-2',
  },
];

jest.mock('../src/store/projects', () => ({
  useProjects: () => ({
    projects: mockProjects,
    loading: false,
    error: null,
    updatedAt: 1,
    refresh: async () => undefined,
  }),
  createNewProject: jest.fn(),
  renameExistingProject: jest.fn(),
  removeExistingProject: jest.fn(),
}));

jest.mock('../src/store/sessions', () => ({
  useSessions: () => ({
    sessions: mockSessions,
    loading: false,
    error: null,
    phase: 'ready',
    offline: false,
    stale: false,
    updatedAt: 1,
    creating: false,
    fromCache: false,
    linkReason: undefined,
    refresh: async () => undefined,
    create: async () => null,
  }),
}));

import ReactTestRenderer from 'react-test-renderer';

import {
  normalizeProject,
  normalizeProjects,
  ProjectsError,
} from '../src/api/projects';
import {
  projectDirectoryLabel,
  projectTaskStats,
  sessionBelongsToProject,
  sessionsOfProject,
} from '../src/lib/project-tasks';
import { ProjectsScreen } from '../src/screens/ProjectsScreen';
import { ProjectsManageScreen } from '../src/screens/ProjectsManageScreen';

const MACHINE = '82bd4951-1fee-4689-aed4-6e57de26567a';

/** React 19 要求渲染包在 act 里，否则拿不到 root。 */
async function mount(element: React.ReactElement): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree: ReactTestRenderer.ReactTestRenderer | null = null;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(element);
  });
  return tree!;
}

function texts(tree: ReactTestRenderer.ReactTestRenderer): string[] {
  const out: string[] = [];
  const walk = (value: unknown): void => {
    if (typeof value === 'string') {
      out.push(value);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
    }
  };
  for (const node of tree.root.findAllByType('Text' as never)) {
    walk(node.props.children);
  }
  return out;
}

function byTestID(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  return tree.root.findAll(node => node.props.testID === id);
}

describe('项目数据归一（多目录）', () => {
  it('服务端单 cwd 归一成单元素数组', () => {
    const project = normalizeProject({
      id: 'p-1',
      name: 'api',
      cwd: '/work/api',
      createdAt: '2026-10-30T10:00:00.000Z',
    });
    expect(project.directories).toEqual([{ path: '/work/api', missing: false }]);
    expect(project.cwd).toBe('/work/api');
    expect(project.missing).toBe(false);
  });

  it('directories 数组原样保留，cwd 取首目录', () => {
    const project = normalizeProject({
      id: 'p-1',
      name: 'api',
      cwd: '/work/api',
      directories: [
        { path: '/work/api' },
        { path: '/work/web', missing: true },
      ],
    });
    expect(project.directories).toEqual([
      { path: '/work/api', missing: false },
      { path: '/work/web', missing: true },
    ]);
    expect(project.cwd).toBe('/work/api');
    // 只要还有一个目录在，项目就能继续用
    expect(project.missing).toBe(false);
  });

  it('所有目录都缺失才算项目缺失', () => {
    const project = normalizeProject({
      id: 'p-1',
      name: 'api',
      directories: [
        { path: '/work/api', missing: true },
        { path: '/work/web', missing: true },
      ],
    });
    expect(project.missing).toBe(true);
  });

  it('同一路径去重，缺目录直接报协议错误', () => {
    const project = normalizeProject({
      id: 'p-1',
      name: 'api',
      directories: ['/work/api', '/work/api/'],
    });
    expect(project.directories).toHaveLength(1);

    expect(() => normalizeProject({ id: 'p-1', name: 'api' })).toThrow(
      ProjectsError,
    );
    expect(() => normalizeProjects({})).toThrow(ProjectsError);
  });
});

describe('项目归属与统计（多目录）', () => {
  const project = normalizeProject(mockProjects[0]);

  it('projectId 命中即归属，不受 cwd 影响', () => {
    expect(sessionBelongsToProject(mockSessions[0], project)).toBe(true);
  });

  it('没有 projectId 的老任务按任一目录兜底', () => {
    // 第二个目录也必须命中，否则「多目录」就退化成一对一
    expect(sessionBelongsToProject(mockSessions[1], project)).toBe(true);
    expect(sessionBelongsToProject(mockSessions[2], project)).toBe(false);
  });

  it('项目任务与四档统计', () => {
    const list = sessionsOfProject(mockSessions as never, project);
    expect(list.map(item => item.sessionId)).toEqual(['s-1', 's-2']);
    expect(projectTaskStats(list)).toEqual({
      total: 2,
      running: 1,
      done: 1,
      interrupted: 0,
    });
  });

  it('子会话不算项目任务，也不进统计', () => {
    // 子代理会话由父会话的 Agent 调用发起，计入项目概览会把一个任务算两次
    const child = {
      ...mockSessions[0],
      sessionId: 's-1-child',
      parent: { sessionId: 's-1', toolCallId: 'call-1' },
    };
    const list = sessionsOfProject(
      [...(mockSessions as never[]), child as never],
      project,
    );
    expect(list.map(item => item.sessionId)).toEqual(['s-1', 's-2']);
    expect(projectTaskStats(list).total).toBe(2);
  });

  it('目录摘要：单目录给路径，多目录给数量', () => {
    expect(projectDirectoryLabel(project)).toBe('2 个目录 · /work/api');
    expect(projectDirectoryLabel(normalizeProject(mockProjects[1]))).toBe(
      '/work/docs',
    );
  });
});

describe('项目页（16L）', () => {
  it('列出项目胶囊与多目录项目的任务', async () => {
    const tree = await mount(
      <ProjectsScreen
        machineId={MACHINE}
        selectedProjectId="p-1"
        onSelectProject={jest.fn()}
        onOpenSession={jest.fn()}
        onOpenManage={jest.fn()}
      />,
    );
    const all = texts(tree);
    expect(all).toContain('api');
    expect(all).toContain('docs');
    // 概览卡的目录摘要：多目录不写成单个路径
    expect(all).toContain('2 个目录 · /work/api');

    // 项目任务：projectId 命中的与第二个目录兜底的都要在
    expect(all).toContain('修复登录重定向');
    expect(all).toContain('第二目录的历史任务');
    // 别的目录的任务不属于这个项目
    expect(all).not.toContain('别的目录的任务');
  });

  it('选中项目时把完整项目上报给 App', async () => {
    const onSelectProject = jest.fn();
    const tree = await mount(
      <ProjectsScreen
        machineId={MACHINE}
        selectedProjectId="p-2"
        onSelectProject={onSelectProject}
        onOpenSession={jest.fn()}
        onOpenManage={jest.fn()}
      />,
    );
    await ReactTestRenderer.act(async () => {
      byTestID(tree, 'projects-chip-p-1')[0].props.onPress();
    });
    expect(onSelectProject).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'p-1' }),
    );
  });
});

describe('项目管理页（17L）', () => {
  it('项目行显示目录摘要，操作表逐条列出多个目录', async () => {
    const tree = await mount(
      <ProjectsManageScreen
        machineId={MACHINE}
        onBack={jest.fn()}
        onAddProject={jest.fn()}
        onOpenProject={jest.fn()}
      />,
    );
    expect(texts(tree)).toContain('2 个目录 · /work/api');
    expect(texts(tree)).toContain('2 个项目 · 3 个任务');

    await ReactTestRenderer.act(async () => {
      byTestID(tree, 'manage-project-more-p-1')[0].props.onPress();
    });

    const all = texts(tree);
    // 操作表里两个目录都列出来，而不是只显示首目录
    expect(all).toContain('/work/api');
    expect(all).toContain('/work/web');
    expect(all).toContain('移除项目');
    expect(all).toContain('不影响本地文件');
  });
});
