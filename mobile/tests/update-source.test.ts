jest.mock('../src/build', () => ({ APP_RELEASE_URL: 'https://static.test/mobile/' }));
jest.mock('../src/api/client-updates', () => ({ readClientUpdates: jest.fn() }));

function load(custom = false) {
  jest.resetModules();
  jest.doMock('../src/oem', () => ({ OEM: { id: custom ? 'brand' : 'default' } }));
  const read = require('../src/api/client-updates').readClientUpdates as jest.Mock;
  const source = require('../src/update/source') as typeof import('../src/update/source');
  return { source, read };
}

it('未登录时使用构建内嵌目录', async () => {
  const { source } = load();
  source.setUpdateServer(null);
  await expect(source.resolveUpdateSource()).resolves.toEqual({ base: 'https://static.test/mobile/', mode: null });
});

it('定制版仅在当前实例明确开启离线分发时返回更新地址', async () => {
  const { source, read } = load(true);
  expect((await source.resolveUpdateSource()).base).toBeNull();
  source.setUpdateServer('https://server.test');
  for (const field of [{ state: 'unavailable' }, { state: 'absent' }, { state: 'valid', value: { mode: 'online', feedUrls: { mobile: 'https://static.test/mobile/' } } }]) {
    read.mockResolvedValueOnce(field);
    expect((await source.resolveUpdateSource()).base).toBeNull();
  }
  read.mockResolvedValueOnce({ state: 'valid', value: { mode: 'offline', feedUrls: {} } });
  expect((await source.resolveUpdateSource()).base).toBe('https://server.test/client-dl/mobile/');
});

it('在线/离线按服务器下发的组件目录覆盖内置源', async () => {
  const { source, read } = load();
  read.mockResolvedValueOnce({ state: 'valid', value: { mode: 'online', feedUrls: { mobile: 'https://feed.test/mobile/' } } });
  source.setUpdateServer('https://server.test');
  await expect(source.resolveUpdateSource()).resolves.toEqual({ base: 'https://feed.test/mobile/', mode: 'online' });

  read.mockResolvedValueOnce({ state: 'valid', value: { mode: 'offline', feedUrls: {} } });
  source.setUpdateServer('https://other.test');
  await expect(source.resolveUpdateSource()).resolves.toEqual({ base: 'https://other.test/client-dl/mobile/', mode: 'offline' });
});

it('显式非法配置报错，不静默回退内置源', async () => {
  const { source, read } = load();
  read.mockResolvedValueOnce({ state: 'invalid', message: 'mobile 更新地址必须是 HTTPS' });
  source.setUpdateServer('https://server.test');
  await expect(source.resolveUpdateSource()).rejects.toThrow('必须是 HTTPS');
});

it('账号切换后丢弃上一台服务器的迟到结果', async () => {
  const { source, read } = load();
  let resolveFirst: (value: unknown) => void = () => {};
  read.mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve; }));
  source.setUpdateServer('https://first.test');
  const pending = source.resolveUpdateSource();
  source.setUpdateServer('https://second.test');
  resolveFirst({ state: 'valid', value: { mode: 'online', feedUrls: { mobile: 'https://first.test/feed/' } } });
  await expect(pending).rejects.toHaveProperty('name', 'UpdateSourceChangedError');
});

it('品牌接口不可用时保留内置源', async () => {
  const { source, read } = load();
  read.mockResolvedValueOnce({ state: 'unavailable' });
  source.setUpdateServer('https://server.test');
  await expect(source.resolveUpdateSource()).resolves.toEqual({ base: 'https://static.test/mobile/', mode: null });
});
