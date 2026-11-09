/**
 * [INPUT]: 依赖 src/session/models 与假的 AcpClient。
 * [OUTPUT]: 验证目录归一、过滤、缓存与切换参数（含 expectedRevision）。
 * [POS]: 模型选择的协议回归；revision 缺失会被远程直接拒。
 * [PROTOCOL]: 目录来自 _monkeyai/config/get，切换走 _monkeyai/session/model/set。
 */

import {
  ModelService,
  normalizeModelDirectory,
} from '../src/session/models';
import type { AcpClient } from '../src/services';

/** 实测 config/get 的 models 结构（截取字段）。 */
const CONFIG_SAMPLE = {
  viewRevision: 7,
  models: {
    default_model_id: '4f4916f9-1111-4111-8111-111111111111',
    all: [
      {
        id: '4f4916f9-1111-4111-8111-111111111111',
        model: 'claude-sonnet-4@1',
        display_name: 'Claude Sonnet 4',
        protocol: 'anthropic',
        kind: 'text',
        context_window_tokens: 1048576,
        max_output_tokens: 64000,
        supports_vision: true,
        ownership_type: 'system',
        credit_multiplier: 1,
      },
      {
        id: 'aaaa1111-2222-4333-8444-555555555555',
        display_name: '我的 GPT',
        protocol: 'openai',
        kind: 'text',
        context_window_tokens: 128000,
        max_output_tokens: 16384,
        supports_vision: false,
        ownership_type: 'user',
      },
      // 生图模型：上下文为 0，必须过滤掉
      {
        id: 'img-1',
        display_name: 'Seedream',
        kind: 'image',
        context_window_tokens: 0,
        max_output_tokens: 0,
        supports_vision: false,
        ownership_type: 'system',
      },
      // 没有 id 的脏数据
      { display_name: '无 id', context_window_tokens: 1000 },
    ],
    thinking: {
      '4f4916f9-1111-4111-8111-111111111111': { enabled: true, effort: 'medium' },
      'aaaa1111-2222-4333-8444-555555555555': { enabled: false },
    },
  },
};

describe('normalizeModelDirectory', () => {
  it('抽出可用对话模型，过滤掉生图模型', () => {
    const view = normalizeModelDirectory(CONFIG_SAMPLE);
    expect(view.models).toHaveLength(2);
    expect(view.models.map(m => m.displayName)).toEqual([
      'Claude Sonnet 4',
      '我的 GPT',
    ]);
  });

  it('保留上下文窗口、视觉能力与归属', () => {
    const view = normalizeModelDirectory(CONFIG_SAMPLE);
    expect(view.models[0]).toMatchObject({
      id: '4f4916f9-1111-4111-8111-111111111111',
      contextWindow: 1048576,
      supportsVision: true,
      ownership: 'system',
    });
    expect(view.models[1]).toMatchObject({
      ownership: 'user',
      supportsVision: false,
    });
  });

  it('给出默认模型 id', () => {
    const view = normalizeModelDirectory(CONFIG_SAMPLE);
    expect(view.defaultModelId).toBe('4f4916f9-1111-4111-8111-111111111111');
  });

  it('归一思考深度记忆', () => {
    const view = normalizeModelDirectory(CONFIG_SAMPLE);
    expect(view.thinking['4f4916f9-1111-4111-8111-111111111111']).toEqual({
      enabled: true,
      effort: 'medium',
    });
    expect(view.thinking['aaaa1111-2222-4333-8444-555555555555']).toEqual({
      enabled: false,
    });
  });

  it('结构不对时返回空目录而不是抛错', () => {
    for (const bad of [null, undefined, 42, 'x', {}, { models: null }]) {
      const view = normalizeModelDirectory(bad);
      expect(view.models).toEqual([]);
      expect(view.defaultModelId).toBeNull();
    }
  });

  it('缺 display_name 时回落到 id', () => {
    const view = normalizeModelDirectory({
      models: { all: [{ id: 'm1', context_window_tokens: 1000 }] },
    });
    expect(view.models[0].displayName).toBe('m1');
  });
});

interface Call {
  method: string;
  params: Record<string, unknown>;
}

function fakeClient(response: unknown = CONFIG_SAMPLE): {
  client: AcpClient;
  calls: Call[];
} {
  const calls: Call[] = [];
  const client = {
    request: jest.fn(async (method: string, params?: unknown) => {
      calls.push({ method, params: (params ?? {}) as Record<string, unknown> });
      return response;
    }),
  } as unknown as AcpClient;
  return { client, calls };
}

describe('ModelService.directory', () => {
  it('走 _monkeyai/config/get 并归一', async () => {
    const { client, calls } = fakeClient();
    const service = new ModelService({ client });
    const view = await service.directory();

    expect(calls[0].method).toBe('_monkeyai/config/get');
    expect(view.models).toHaveLength(2);
  });

  it('第二次读走缓存，不再请求', async () => {
    const { client, calls } = fakeClient();
    const service = new ModelService({ client });
    await service.directory();
    await service.directory();
    expect(calls).toHaveLength(1);
  });

  it('force 强制重拉', async () => {
    const { client, calls } = fakeClient();
    const service = new ModelService({ client });
    await service.directory();
    await service.directory(true);
    expect(calls).toHaveLength(2);
  });

  it('并发调用共享同一个请求', async () => {
    const { client, calls } = fakeClient();
    const service = new ModelService({ client });
    await Promise.all([service.directory(), service.directory(), service.directory()]);
    expect(calls).toHaveLength(1);
  });

  it('invalidate 后重新拉', async () => {
    const { client, calls } = fakeClient();
    const service = new ModelService({ client });
    await service.directory();
    service.invalidate();
    await service.directory();
    expect(calls).toHaveLength(2);
  });

  it('请求失败向上抛，且不缓存空结果', async () => {
    const client = {
      request: jest.fn(async () => {
        throw new Error('permission_denied');
      }),
    } as unknown as AcpClient;
    const service = new ModelService({ client });

    await expect(service.directory()).rejects.toThrow('permission_denied');

    // 失败后可以再试
    await expect(service.directory()).rejects.toThrow('permission_denied');
    expect((client.request as jest.Mock).mock.calls.length).toBe(2);
  });
});

describe('ModelService.setModel', () => {
  it('带 sessionId、model 与 expectedRevision', async () => {
    const { client, calls } = fakeClient({});
    const service = new ModelService({ client });

    await service.setModel({
      sessionId: 's1',
      modelId: 'm2',
      expectedRevision: 12,
    });

    expect(calls[0].method).toBe('_monkeyai/session/model/set');
    expect(calls[0].params.sessionId).toBe('s1');
    expect(calls[0].params.model).toBe('m2');
    expect(calls[0].params._meta).toEqual({ expectedRevision: 12 });
  });

  it('可以同时设置思考深度', async () => {
    const { client, calls } = fakeClient({});
    const service = new ModelService({ client });

    await service.setModel({
      sessionId: 's1',
      modelId: 'm2',
      expectedRevision: 5,
      thinking: { enabled: true, effort: 'high' },
    });

    expect(calls[0].params.thinking).toEqual({ enabled: true, effort: 'high' });
  });

  it('thinking 为 null 时显式传 null（回到模型默认）', async () => {
    const { client, calls } = fakeClient({});
    const service = new ModelService({ client });
    await service.setModel({
      sessionId: 's1',
      modelId: 'm2',
      expectedRevision: 1,
      thinking: null,
    });
    expect(calls[0].params.thinking).toBeNull();
  });

  it('不传 thinking 时不出现在参数里', async () => {
    const { client, calls } = fakeClient({});
    const service = new ModelService({ client });
    await service.setModel({ sessionId: 's1', modelId: 'm2', expectedRevision: 1 });
    expect('thinking' in calls[0].params).toBe(false);
  });

  it('切换成功后清目录缓存', async () => {
    const { client, calls } = fakeClient(CONFIG_SAMPLE);
    const service = new ModelService({ client });
    await service.directory();
    expect(calls).toHaveLength(1);

    await service.setModel({ sessionId: 's1', modelId: 'm2', expectedRevision: 1 });
    await service.directory();
    // 第一次 config/get + 一次 model/set + 又一次 config/get
    expect(calls.map(c => c.method)).toEqual([
      '_monkeyai/config/get',
      '_monkeyai/session/model/set',
      '_monkeyai/config/get',
    ]);
  });

  it('失败时向上抛，调用方据此提示', async () => {
    const client = {
      request: jest.fn(async () => {
        throw new Error('configuration_conflict');
      }),
    } as unknown as AcpClient;
    const service = new ModelService({ client });
    await expect(
      service.setModel({ sessionId: 's1', modelId: 'm2', expectedRevision: 1 }),
    ).rejects.toThrow('configuration_conflict');
  });
});
