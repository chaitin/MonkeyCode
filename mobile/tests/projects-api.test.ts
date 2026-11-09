/**
 * [INPUT]: 依赖 src/api/projects 与假的 AcpClient。
 * [OUTPUT]: 覆盖项目列表的请求参数、字段归一、`missing` 标记、形状校验与错误码映射。
 * [POS]: `_monkeyai/projects/list` 的协议回归；样本取自桌面端 runtime/store.Project。
 * [PROTOCOL]: 方法 scope 为 session:read，入参固定 `{}`；不连真实设备。
 */

import {
  PROJECTS_LIST_METHOD,
  ProjectsError,
  listProjects,
  normalizeProject,
  normalizeProjects,
  projectsErrorCode,
  projectsErrorText,
} from '../src/api/projects';
import type { AcpClient } from '../src/services';

interface Call {
  method: string;
  params: Record<string, unknown>;
}

function fakeClient(
  response: unknown,
  failure?: unknown,
): { client: AcpClient; calls: Call[] } {
  const calls: Call[] = [];
  const client = {
    request: jest.fn(async (method: string, params?: unknown) => {
      calls.push({ method, params: (params ?? {}) as Record<string, unknown> });
      if (failure !== undefined) throw failure;
      return response;
    }),
  } as unknown as AcpClient;
  return { client, calls };
}

const MAC_PROJECT = {
  id: 'p-1',
  name: 'monkeyai-app',
  cwd: '/data/dev/projects/ct/inno/monkeyai-app',
  createdAt: '2026-10-20T08:00:00Z',
  expanded: true,
  sort: 'manual',
};

const WINDOWS_PROJECT = {
  id: 'p-2',
  name: 'LIFERAY',
  cwd: 'C:\\work\\liferay',
  createdAt: '2026-10-19T08:00:00Z',
};

describe('listProjects', () => {
  it('调用 _monkeyai/projects/list，入参固定空对象', async () => {
    const { client, calls } = fakeClient([MAC_PROJECT]);

    await listProjects(client);

    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe(PROJECTS_LIST_METHOD);
    expect(calls[0].params).toEqual({});
  });

  it('归一字段，missing 缺省为 false', async () => {
    const { client } = fakeClient([MAC_PROJECT, WINDOWS_PROJECT]);

    const projects = await listProjects(client);

    expect(projects).toHaveLength(2);
    expect(projects[0]).toEqual({
      id: 'p-1',
      name: 'monkeyai-app',
      // 单 cwd 归一成单元素目录数组：调用方不假设「项目只有一条路径」
      directories: [
        {
          path: '/data/dev/projects/ct/inno/monkeyai-app',
          missing: false,
        },
      ],
      cwd: '/data/dev/projects/ct/inno/monkeyai-app',
      createdAt: '2026-10-20T08:00:00Z',
      expanded: true,
      sort: 'manual',
      missing: false,
    });
    // Windows 路径原样保留，不做路径归一
    expect(projects[1].cwd).toBe('C:\\work\\liferay');
    expect(projects[1].missing).toBe(false);
    expect(projects[1].expanded).toBeUndefined();
  });

  it('missing=true 表示 cwd 已不存在，原样带出', async () => {
    const { client } = fakeClient([{ ...MAC_PROJECT, missing: true }]);
    const [project] = await listProjects(client);
    expect(project.missing).toBe(true);
  });

  it('桌面端没有 projects.json 时返回空数组', async () => {
    const { client } = fakeClient([]);
    await expect(listProjects(client)).resolves.toEqual([]);
  });

  it('响应不是数组时报 invalid_response', async () => {
    const { client } = fakeClient({ projects: [MAC_PROJECT] });
    await expect(listProjects(client)).rejects.toMatchObject({
      name: 'ProjectsError',
      code: 'invalid_response',
    });
  });

  it('条目缺少 cwd 时报错，不静默丢行', () => {
    expect(() => normalizeProject({ ...MAC_PROJECT, cwd: '' })).toThrow(
      ProjectsError,
    );
    expect(() => normalizeProjects([{ id: 'x', name: '只有名字' }])).toThrow(
      /cwd/,
    );
  });

  it('expanded 非布尔时丢弃，不把字符串当 true', () => {
    const project = normalizeProject({ ...MAC_PROJECT, expanded: 'yes' });
    expect(project.expanded).toBeUndefined();
  });
});

describe('错误码与文案', () => {
  it('优先取 JSON-RPC data.reason', () => {
    const failure = Object.assign(new Error('Invalid params'), {
      code: '-32602',
      data: { reason: 'permission_denied' },
    });
    expect(projectsErrorCode(failure)).toBe('permission_denied');
    expect(projectsErrorText('permission_denied')).toBe(
      '没有权限访问项目列表。',
    );
  });

  it('没有 data.reason 时回落到 code', () => {
    const failure = Object.assign(new Error('boom'), { code: 'device_offline' });
    expect(projectsErrorCode(failure)).toBe('device_offline');
  });

  it('未知码保留在文案里，方便定位协议问题', () => {
    expect(projectsErrorText('weird_code')).toContain('weird_code');
  });

  it('ProjectsError 自身的 code 直接透出', () => {
    expect(projectsErrorCode(new ProjectsError('invalid_response'))).toBe(
      'invalid_response',
    );
  });
});
