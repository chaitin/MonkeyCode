/**
 * [INPUT]: 依赖 store/models 的注入与目录读取，mock 掉 fetch 之外的一切网络。
 * [OUTPUT]: 覆盖「同一账号重复注入不清缓存」与「换账号清空并自动补拉」。
 * [POS]: 模型目录 store 的回归；清了不回会让模型列表在登录后永久变空。
 */

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);

const mockFetchCatalog = jest.fn();
jest.mock('../src/api/models', () => {
  const actual = jest.requireActual('../src/api/models');
  return {
    ...actual,
    fetchModelCatalog: (...args: unknown[]) => mockFetchCatalog(...args),
  };
});

import {
  loadModelCatalog,
  resetModelStoreForTests,
  setModelSource,
  useModelCatalog,
} from '../src/store/models';
import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import AsyncStorage from '@react-native-async-storage/async-storage';

const SERVER = 'https://work.chaitin.net';
const USER = 'user-1';

/** 一次成功的目录读取。 */
function catalogWith(ids: string[]) {
  return {
    models: ids.map(id => ({
      id,
      modelId: id,
      displayName: id,
      protocol: 'anthropic',
      baseUrl: 'https://api.example.com/v1',
      baseUrlKnown: true,
      apiKeyConfigured: true,
      contextWindow: 200_000,
      maxOutputTokens: 8_000,
      supportsVision: false,
      supportsReasoning: false,
      ownership: 'user',
      ownerUserId: USER,
      mine: true,
    })),
    gateway: null,
  };
}

/** 读当前快照：useModelCatalog 依赖订阅，这里用组件取。 */
async function snapshot(): Promise<{ models: unknown[]; ready: boolean }> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  let value: { models: unknown[]; ready: boolean } = {
    models: [],
    ready: false,
  };
  function Probe(): React.JSX.Element {
    value = useModelCatalog();
    return null as unknown as React.JSX.Element;
  }
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<Probe />);
  });
  await ReactTestRenderer.act(async () => {
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  });
  tree.unmount();
  return { models: value.models, ready: value.ready };
}

beforeEach(async () => {
  await AsyncStorage.clear();
  resetModelStoreForTests();
  mockFetchCatalog.mockReset();
  mockFetchCatalog.mockResolvedValue(catalogWith(['m1', 'm2']));
});

describe('模型目录注入', () => {
  it('冷启动先恢复本机模型缓存，一小时内不重新读远端', async () => {
    setModelSource({
      serverUrl: SERVER,
      userId: USER,
      getToken: async () => 't',
    });
    await loadModelCatalog();
    resetModelStoreForTests();
    setModelSource({
      serverUrl: SERVER,
      userId: USER,
      getToken: async () => 't',
    });
    await loadModelCatalog();
    expect((await snapshot()).models).toHaveLength(2);
    expect(mockFetchCatalog).toHaveBeenCalledTimes(1);
  });
  it('切换账号时旧请求不能阻挡新账号读取或覆盖其结果', async () => {
    let finishOld!: (value: ReturnType<typeof catalogWith>) => void;
    mockFetchCatalog.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finishOld = resolve;
        }),
    );
    setModelSource({
      serverUrl: SERVER,
      userId: USER,
      getToken: async () => 't',
    });
    const old = loadModelCatalog();
    for (let i = 0; i < 10; i++) await Promise.resolve();
    mockFetchCatalog.mockResolvedValue(catalogWith(['new-account']));
    setModelSource({
      serverUrl: SERVER,
      userId: 'other',
      getToken: async () => 't',
    });
    await loadModelCatalog();
    finishOld(catalogWith(['old-account']));
    await old;
    expect((await snapshot()).models).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'new-account' })]),
    );
  });
  it('同一服务器 + 同一用户重复注入，不清空已读到的目录', async () => {
    /*
      真机上的症状：模型列表第一次是 11 个，点一次之后变成 0 个且再也不回来。
      原因是 token 刷新会触发 auth.onChange → wireSources 传一个**新对象**进来，
      按引用比较就把它当成「换了账号」清空了，而 useModelCatalog 只在挂载时拉一次。
    */
    setModelSource({
      serverUrl: SERVER,
      userId: USER,
      getToken: async () => 't1',
    });
    await loadModelCatalog();
    expect((await snapshot()).models).toHaveLength(2);

    // 同 key、不同对象：模拟 token 刷新后的重新注入
    setModelSource({
      serverUrl: SERVER,
      userId: USER,
      getToken: async () => 't2',
    });

    expect((await snapshot()).models).toHaveLength(2);
    // 只拉过一次：重复注入不该触发新请求
    expect(mockFetchCatalog).toHaveBeenCalledTimes(1);
  });

  it('换账号会清空并自动补拉', async () => {
    setModelSource({
      serverUrl: SERVER,
      userId: USER,
      getToken: async () => 't1',
    });
    await loadModelCatalog();
    expect((await snapshot()).models).toHaveLength(2);

    mockFetchCatalog.mockResolvedValue(catalogWith(['other']));
    setModelSource({
      serverUrl: SERVER,
      userId: 'user-2',
      getToken: async () => 't2',
    });

    // 注入时已经自动发起了一次读取，等它落地
    await loadModelCatalog();
    const after = await snapshot();
    expect(after.models).toHaveLength(1);
    expect(mockFetchCatalog).toHaveBeenCalledTimes(2);
  });

  it('退出登录（null）后目录清空', async () => {
    setModelSource({
      serverUrl: SERVER,
      userId: USER,
      getToken: async () => 't1',
    });
    await loadModelCatalog();
    expect((await snapshot()).models).toHaveLength(2);

    setModelSource(null);
    expect((await snapshot()).models).toHaveLength(0);
  });

  it('null → null 不重复触发拉取', async () => {
    setModelSource(null);
    setModelSource(null);
    await loadModelCatalog();
    expect(mockFetchCatalog).not.toHaveBeenCalled();
  });
});
