/**
 * [INPUT]: 依赖 src/api/environments 的分页拉取与 mock fetch。
 * [OUTPUT]: 覆盖分页终止、machine_id 归一、坏条目跳过、形状错误与页数上限。
 * [POS]: 云电脑标记的数据边界回归；它只影响图标与分组，不能因坏响应拖垮设备目录。
 * [PROTOCOL]: 服务端字段见 apps/runtime/internal/controlplane/environments.go。
 */

import {
  CloudEnvironmentError,
  ENVIRONMENT_MAX_PAGES,
  ENVIRONMENT_PAGE_SIZE,
  environmentMachineIds,
  listCloudEnvironments,
} from '../src/api/environments';

const SERVER = 'http://115.159.57.250';
const TOKEN = 'access-token-for-tests';

const MACHINE = '82bd4951-1fee-4689-aed4-6e57de26567a';
const OTHER = 'fcf9ae76-afaa-457f-8bfa-8c3c9134cff3';

function environment(overrides: Record<string, unknown> = {}) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    user_id: '00000000-0000-4000-8000-0000000000aa',
    name: '云端工作机',
    machine_id: MACHINE,
    generation: 1,
    observed_generation: 1,
    desired: 'running',
    phase: 'running',
    stale: false,
    runtime_ready: true,
    connectable: true,
    storage_retained: true,
    workload_verified: true,
    reason: '',
    spec: { resource: { cpu_millis: 4000, memory_bytes: 8 * 1024 ** 3 } },
    ...overrides,
  };
}

function page(items: unknown[], pageNumber = 1) {
  return {
    items,
    page: pageNumber,
    page_size: ENVIRONMENT_PAGE_SIZE,
  };
}

function mockPages(pages: unknown[][]) {
  const urls: string[] = [];
  global.fetch = jest.fn(async (input: unknown) => {
    const url = String(input);
    urls.push(url);
    const pageNumber = Number(
      new URL(url).searchParams.get('page') ?? '1',
    );
    const body = pages[pageNumber - 1] ?? [];
    return new Response(JSON.stringify(page(body, pageNumber)), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as unknown as typeof fetch;
  return urls;
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe('listCloudEnvironments', () => {
  it('一页不满就结束，不再请求下一页', async () => {
    const urls = mockPages([[environment()]]);
    const environments = await listCloudEnvironments(SERVER, TOKEN);

    expect(environments.map(item => item.id)).toEqual([
      '11111111-1111-4111-8111-111111111111',
    ]);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain('/api/v1/environments?page=1&page_size=100');
  });

  it('满页时继续翻页，直到拿到不满一页', async () => {
    const full = Array.from({ length: ENVIRONMENT_PAGE_SIZE }, (_, index) =>
      environment({
        id: `11111111-1111-4111-8111-${String(index).padStart(12, '0')}`,
        machine_id: null,
      }),
    );
    const urls = mockPages([full, [environment()]]);
    const environments = await listCloudEnvironments(SERVER, TOKEN);

    expect(environments).toHaveLength(ENVIRONMENT_PAGE_SIZE + 1);
    expect(urls).toHaveLength(2);
  });

  it('machine_id 归一成小写，未就绪时保留 null', async () => {
    const urls = mockPages([
      [
        environment({ machine_id: MACHINE.toUpperCase() }),
        environment({
          id: '22222222-2222-4222-8222-222222222222',
          machine_id: null,
          phase: 'preparing',
        }),
      ],
    ]);
    const environments = await listCloudEnvironments(SERVER, TOKEN);

    expect(environments[0].machineId).toBe(MACHINE);
    expect(environments[1].machineId).toBeNull();
    expect(environmentMachineIds(environments)).toEqual(new Set([MACHINE]));
    expect(urls).toHaveLength(1);
  });

  it('跳过形状不对的条目，不影响同一页里的有效条目', async () => {
    mockPages([
      [
        { id: 'not-a-uuid', name: 'x', machine_id: MACHINE, phase: 'running', desired: 'running' },
        { id: OTHER, name: '', machine_id: MACHINE, phase: 'running', desired: 'running' },
        { id: OTHER, name: '坏 machine', machine_id: 'nope', phase: 'running', desired: 'running' },
        { id: OTHER, name: '坏 phase', machine_id: MACHINE, phase: 'flying', desired: 'running' },
        environment(),
      ],
    ]);
    const environments = await listCloudEnvironments(SERVER, TOKEN);

    expect(environments).toHaveLength(1);
    expect(environments[0].name).toBe('云端工作机');
  });

  it('items 不是数组时抛 invalid_response', async () => {
    global.fetch = jest.fn(
      async () =>
        new Response(JSON.stringify({ items: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    ) as unknown as typeof fetch;

    await expect(listCloudEnvironments(SERVER, TOKEN)).rejects.toMatchObject({
      code: 'invalid_response',
    });
  });

  it('一直满页时按页数上限报错', async () => {
    const full = Array.from({ length: ENVIRONMENT_PAGE_SIZE }, (_, index) =>
      environment({
        id: `11111111-1111-4111-8111-${String(index).padStart(12, '0')}`,
        machine_id: null,
      }),
    );
    const pages = Array.from(
      { length: ENVIRONMENT_MAX_PAGES + 1 },
      () => full,
    );
    mockPages(pages);

    await expect(
      listCloudEnvironments(SERVER, TOKEN),
    ).rejects.toBeInstanceOf(CloudEnvironmentError);
  });

  it('HTTP 失败原样上抛，交给 store 决定降级', async () => {
    global.fetch = jest.fn(
      async () =>
        new Response(JSON.stringify({ error: { code: 'permission_denied' } }), {
          status: 403,
        }),
    ) as unknown as typeof fetch;

    await expect(listCloudEnvironments(SERVER, TOKEN)).rejects.toMatchObject({
      code: 'permission_denied',
      status: 403,
    });
  });
});
