/**
 * [INPUT]: 依赖 src/api/directories 与假的 AcpClient。
 * [OUTPUT]: 覆盖目录分页请求参数、页结构归一、翻页 revision、形状校验与错误码/中文文案。
 * [POS]: `_monkeyai/directories/list` 的协议回归；样本取自桌面端 workspace.DirectoryPage。
 * [PROTOCOL]: scope 为 session:control + files:read；每页 100；不连真实设备。
 */

import {
  DIRECTORIES_LIST_METHOD,
  directoryDeniedText,
  DIRECTORY_PAGE_SIZE,
  DirectoriesError,
  directoriesErrorCode,
  directoriesErrorText,
  isDirectoryDenied,
  listDirectories,
  normalizeDirectoryPage,
} from '../src/api/directories';
import type { AcpClient } from '../src/services';
import { installLocales } from '../src/i18n/locales';
import { setLocale } from '../src/i18n';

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

const REVISION = '2026-10-25T15:23:20.251784123Z';

/** 一页实测形状：主目录 + 根卷，两个子目录，还有下一页。 */
function page(overrides: Record<string, unknown> = {}) {
  return {
    target: {
      serverId: 'server-1',
      userId: 'user-1',
      machineId: '82bd4951-1fee-4689-aed4-6e57de26567a',
    },
    path: '/Users/you/projects/monkeyai-desktop',
    parent: '/Users/you/projects',
    revision: REVISION,
    roots: [
      { name: 'you', path: '/Users/you', home: true },
      { name: 'Volumes', path: '/Volumes' },
    ],
    entries: [
      { name: 'apps', path: '/Users/you/projects/monkeyai-desktop/apps' },
      { name: 'docs', path: '/Users/you/projects/monkeyai-desktop/docs' },
    ],
    nextOffset: 100,
    ...overrides,
  };
}

// 文案来自 i18n；这组断言写的是简中原文。
beforeAll(() => {
  installLocales();
});
beforeEach(() => {
  setLocale('zh-CN');
});

describe('listDirectories', () => {
  it('首屏不带任何可选参数', async () => {
    const { client, calls } = fakeClient(page());

    await listDirectories(client);

    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe(DIRECTORIES_LIST_METHOD);
    expect(calls[0].params).toEqual({});
  });

  it('翻页原样带上 path / offset / revision', async () => {
    const { client, calls } = fakeClient(page({ nextOffset: null }));

    await listDirectories(client, {
      path: '/Users/you',
      offset: 100,
      revision: REVISION,
    });

    expect(calls[0].params).toEqual({
      path: '/Users/you',
      offset: 100,
      revision: REVISION,
    });
  });

  it('空串参数不出现在请求里', async () => {
    const { client, calls } = fakeClient(page({}));

    await listDirectories(client, { path: '', revision: '' });

    expect(calls[0].params).toEqual({});
  });

  it('归一页结构：target / parent / roots.home / nextOffset', async () => {
    const { client } = fakeClient(page());

    const result = await listDirectories(client);

    expect(result.path).toBe('/Users/you/projects/monkeyai-desktop');
    expect(result.parent).toBe('/Users/you/projects');
    expect(result.revision).toBe(REVISION);
    expect(result.target.machineId).toBe(
      '82bd4951-1fee-4689-aed4-6e57de26567a',
    );
    expect(result.roots).toEqual([
      { name: 'you', path: '/Users/you', home: true },
      { name: 'Volumes', path: '/Volumes', home: undefined },
    ]);
    expect(result.entries.map(entry => entry.name)).toEqual(['apps', 'docs']);
    expect(result.nextOffset).toBe(100);
  });

  it('parent 与 nextOffset 允许为 null（根目录 / 最后一页）', async () => {
    const { client } = fakeClient(page({ parent: null, nextOffset: null }));
    const result = await listDirectories(client);
    expect(result.parent).toBeNull();
    expect(result.nextOffset).toBeNull();
  });

  it('Windows 设备的盘符路径不被丢弃', async () => {
    const { client } = fakeClient(
      page({
        path: 'C:\\work\\liferay',
        parent: 'C:\\work',
        entries: [{ name: 'src', path: 'C:\\work\\liferay\\src' }],
      }),
    );
    const result = await listDirectories(client);
    expect(result.entries[0].path).toBe('C:\\work\\liferay\\src');
  });

  it('单条坏目录项跳过，不影响整页', () => {
    const result = normalizeDirectoryPage(
      page({ entries: [{ name: 'ok', path: '/ok' }, { name: '' }, 'junk'] }),
    );
    expect(result.entries).toEqual([
      { name: 'ok', path: '/ok', home: undefined },
    ]);
  });

  it('offset 非法时本端直接拒绝，不发请求', async () => {
    const { client, calls } = fakeClient(page());

    await expect(listDirectories(client, { offset: -1 })).rejects.toMatchObject({
      name: 'DirectoriesError',
      code: 'invalid_offset',
    });
    await expect(
      listDirectories(client, { offset: 1.5 }),
    ).rejects.toMatchObject({ code: 'invalid_offset' });
    expect(calls).toHaveLength(0);
  });

  it('缺少 revision 时报 invalid_response（否则翻页会错页）', async () => {
    const { client } = fakeClient(page({ revision: '' }));
    await expect(listDirectories(client)).rejects.toMatchObject({
      name: 'DirectoriesError',
      code: 'invalid_response',
    });
  });

  it('entries 不是数组时报 invalid_response', async () => {
    const { client } = fakeClient(page({ entries: 'nope' }));
    await expect(listDirectories(client)).rejects.toMatchObject({
      code: 'invalid_response',
    });
  });

  it('nextOffset 为小数时报 invalid_response', async () => {
    const { client } = fakeClient(page({ nextOffset: 100.5 }));
    await expect(listDirectories(client)).rejects.toMatchObject({
      code: 'invalid_response',
    });
  });

  it('页大小常量与服务端一致', () => {
    expect(DIRECTORY_PAGE_SIZE).toBe(100);
  });
});

describe('目录错误码与文案', () => {
  it('从 JSON-RPC data.reason 取原因码', () => {
    const failure = Object.assign(new Error('Invalid params'), {
      code: '-32602',
      data: { reason: 'directory_unavailable' },
    });
    expect(directoriesErrorCode(failure)).toBe('directory_unavailable');
    expect(directoriesErrorText('directory_unavailable')).toBe(
      '目录不存在或无法读取。',
    );
  });

  it('permission_denied 映射到固定文案，并标记为不可选', () => {
    const failure = Object.assign(new Error('Invalid request'), {
      code: '-32600',
      data: { reason: 'permission_denied' },
    });
    const code = directoriesErrorCode(failure);
    expect(isDirectoryDenied(code)).toBe(true);
    expect(directoriesErrorText(code)).toBe(directoryDeniedText());
    expect(directoryDeniedText()).toBe('该目录无读取权限，无法作为工作目录。');
  });

  it('续读时目录被改写则提示重新加载', () => {
    expect(directoriesErrorText('directory_changed')).toContain('重新加载');
    expect(directoriesErrorText('directory_busy')).toContain('稍后');
    expect(directoriesErrorText('directory_timeout')).toContain('超时');
  });

  it('DirectoriesError 的 code 直接透出', () => {
    expect(
      directoriesErrorCode(new DirectoriesError('invalid_response')),
    ).toBe('invalid_response');
  });

  it('未知码保留在文案里', () => {
    expect(directoriesErrorText('strange_code')).toContain('strange_code');
  });
});
