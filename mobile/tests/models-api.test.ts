/**
 * [INPUT]: 依赖 src/api/models 与 mock 掉的全局 fetch。
 * [OUTPUT]: 验证模型目录归一、按原始页翻页、首版草稿过滤，以及个人模型增删改与校验。
 * [POS]: 模型资源 HTTP 层的回归；目录归错会让用户选到发不出消息的模型。
 * 端点与字段见 backend/api/agent.yaml 的 /api/v1/models。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

import {
  OUTPUT_PRESETS,
  resolveEndpoint,
  createUserModel,
  deleteUserModel,
  fetchModelCatalog,
  fetchUserModel,
  kToTokens,
  TOKEN_UNIT,
  normalizeModelCatalog,
  normalizeRemoteModel,
  tokensToK,
  updateUserModel,
  validateModelDraft,
  type ModelDraft,
  type ModelSource,
} from '../src/api/models';

const SERVER = 'https://server.invalid';
const USER = 'user-1';

const source: ModelSource = {
  serverUrl: SERVER,
  userId: USER,
  getToken: () => 'token-1',
};

/** 实测目录条目（截取字段）。 */
const SYSTEM_MODEL = {
  id: 'model-1',
  model: 'claude-sonnet-4@model-1',
  display_name: 'Claude Sonnet 4',
  protocol: 'anthropic',
  kind: 'text',
  context_window_tokens: 200_000,
  max_output_tokens: 8192,
  supports_vision: true,
  ownership_type: 'system',
  user: { id: 'admin', name: 'Admin' },
};

const MY_MODEL = {
  id: 'model-2',
  model: 'gpt-4o@model-2',
  display_name: '我的 GPT',
  protocol: 'openai_chat_completions',
  kind: 'text',
  context_window_tokens: 128_000,
  max_output_tokens: 4096,
  supports_vision: false,
  ownership_type: 'user',
  user: { id: USER, name: 'Me' },
};

const SHARED_MODEL = {
  ...MY_MODEL,
  id: 'model-3',
  // 后缀里的资源 id 必须与自身 id 一致，否则剥不掉，型号会带着 `@model-x` 到处跑
  model: 'deepseek-v3@model-3',
  display_name: '别人分享的',
  user: { id: 'other', name: 'Other' },
};

type FetchMock = jest.Mock<Promise<unknown>, [string, RequestInit?]>;

const originalFetch = global.fetch;

function mockFetch(): FetchMock {
  const fn = jest.fn() as unknown as FetchMock;
  global.fetch = fn as unknown as typeof global.fetch;
  return fn;
}

function reply(status: number, body: unknown): Promise<unknown> {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    text: () => Promise.resolve(body === undefined ? '' : JSON.stringify(body)),
  });
}

afterEach(() => {
  global.fetch = originalFetch;
});

describe('normalizeModelCatalog', () => {
  it('保留文本模型，区分系统 / 我的 / 分享', () => {
    const catalog = normalizeModelCatalog(
      { models: [SYSTEM_MODEL, MY_MODEL, SHARED_MODEL] },
      USER,
    );
    expect(catalog.models.map(model => model.displayName)).toEqual([
      'Claude Sonnet 4',
      '我的 GPT',
      '别人分享的',
    ]);
    expect(catalog.models[0]).toMatchObject({
      ownership: 'system',
      mine: false,
      contextWindow: 200_000,
      supportsVision: true,
    });
    expect(catalog.models[1]).toMatchObject({ ownership: 'user', mine: true });
    expect(catalog.models[2]).toMatchObject({ ownership: 'user', mine: false });
  });

  it('上游型号取自 model 字段，并剥掉 @资源id 后缀', () => {
    const catalog = normalizeModelCatalog(
      { models: [SYSTEM_MODEL, MY_MODEL, SHARED_MODEL] },
      USER,
    );
    /*
      服务端只给 `model`，没有 model_id。它可能是 `上游型号@资源id` 这种拼好的形式，
      品牌图标靠这个字段认厂商 —— 取错字段就是一个图标都显示不出来。
    */
    expect(catalog.models.map(model => model.modelId)).toEqual([
      'claude-sonnet-4',
      'gpt-4o',
      'deepseek-v3',
    ]);
  });

  it('过滤生图模型、非对话协议与脏数据', () => {
    const catalog = normalizeModelCatalog(
      {
        models: [
          {
            ...SYSTEM_MODEL,
            id: 'img',
            kind: 'image',
            context_window_tokens: 0,
          },
          { ...SYSTEM_MODEL, id: 'video', protocol: 'video_generation' },
          { ...SYSTEM_MODEL, id: 'zero', context_window_tokens: 0 },
          { display_name: '没有 id' },
          SYSTEM_MODEL,
        ],
      },
      USER,
    );
    expect(catalog.models.map(model => model.id)).toEqual(['model-1']);
  });

  it('kind 缺省按 text 处理，兼容老服务端', () => {
    const model = normalizeRemoteModel(
      { ...SYSTEM_MODEL, kind: undefined },
      USER,
    );
    expect(model?.id).toBe('model-1');
  });

  it('结构不对时返回空目录', () => {
    for (const bad of [null, undefined, 42, 'x', {}, { models: null }]) {
      expect(normalizeModelCatalog(bad, USER).models).toEqual([]);
    }
  });
});

describe('fetchModelCatalog', () => {
  it('首版草稿占满第一页时仍能选用下一页已有正式版的待审模型', async () => {
    const fetch = mockFetch();
    fetch.mockReturnValueOnce(reply(200, { models: Array.from({ length: 100 }, (_, i) => ({
      ...SYSTEM_MODEL, id: 'draft-' + i, has_effective_content: false, review_status: 'pending',
    })), total_count: 101 })).mockReturnValueOnce(reply(200, { models: [{
      ...MY_MODEL, has_effective_content: true, review_status: 'pending',
    }], total_count: 101 }));
    expect((await fetchModelCatalog(source)).models.map(item => item.id)).toEqual([MY_MODEL.id]);
  });
  it('逐页取到 total_count 为止，并合并到一份目录', async () => {
    const fetch = mockFetch();
    fetch
      .mockReturnValueOnce(
        reply(200, {
          models: [SYSTEM_MODEL],
          total_count: 2,
          page: 1,
          page_size: 1,
          model_gateway: {
            base_url: 'https://gateway.invalid/v1',
            authentication: 'api_key',
          },
        }),
      )
      .mockReturnValueOnce(
        reply(200, {
          models: [MY_MODEL],
          total_count: 2,
          page: 2,
          page_size: 1,
        }),
      );

    const catalog = await fetchModelCatalog(source);
    expect(catalog.models.map(model => model.id)).toEqual([
      'model-1',
      'model-2',
    ]);
    expect(catalog.gateway?.baseUrl).toBe('https://gateway.invalid/v1');
    expect(String(fetch.mock.calls[0][0])).toBe(
      `${SERVER}/api/v1/models?page=1&page_size=100`,
    );
    expect(fetch.mock.calls[0][1]).toMatchObject({
      headers: expect.objectContaining({ Authorization: 'Bearer token-1' }),
    });
  });

  it('空页立即停止，不会无休止翻页', async () => {
    const fetch = mockFetch();
    fetch.mockReturnValue(reply(200, { models: [], total_count: 100 }));
    const catalog = await fetchModelCatalog(source);
    expect(catalog.models).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

const DRAFT: ModelDraft = {
  displayName: '我的模型',
  modelId: 'gpt-4o',
  protocol: 'openai_chat_completions',
  baseUrl: 'https://api.example.com/v1',
  apiKey: 'sk-test',
  contextWindow: 128_000,
  maxOutputTokens: 4096,
  supportsVision: true,
};

describe('个人模型写接口', () => {
  const reasoning = { supported_efforts: ['low', 'high'] as ('low' | 'high')[], default_effort: 'high' as const };
  const configured = { ...DRAFT, supportsReasoning: true, reasoning };

  it('目录和个人详情分别从模型与 advanced_config 读取思考档位', async () => {
    expect(normalizeRemoteModel({ ...SYSTEM_MODEL, supports_reasoning: true, reasoning }, USER)?.reasoning).toEqual(reasoning);
    const fetch = mockFetch();
    fetch.mockReturnValueOnce(reply(200, { ...MY_MODEL, advanced_config: { supports_reasoning: true, reasoning } }));
    const saved = await updateUserModel(source, MY_MODEL.id, configured);
    expect(saved).toMatchObject({ reasoning, reasoning_saved: true });
    const [, init] = fetch.mock.calls[0];
    expect(JSON.parse(String(init?.body)).advanced_config).toMatchObject({ supports_reasoning: true, reasoning });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('老服务端保存模型但未确认档位时只创建一次', async () => {
    const fetch = mockFetch();
    fetch.mockReturnValueOnce(reply(201, { ...MY_MODEL, advanced_config: { supports_reasoning: true } }));
    const saved = await createUserModel(source, configured);
    expect(saved).toMatchObject({ id: MY_MODEL.id, reasoning_saved: false });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('审核中的模型保留资源和审核单身份', async () => {
    const fetch = mockFetch();
    fetch.mockReturnValueOnce(reply(202, { id: MY_MODEL.id, resource_id: MY_MODEL.id, approval_id: 'review-1' }));
    expect(await createUserModel(source, configured)).toEqual({ id: MY_MODEL.id, approval_id: 'review-1' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('创建走 POST /api/v1/models，密钥与能力一起提交', async () => {
    const fetch = mockFetch();
    fetch.mockReturnValue(
      reply(201, {
        id: 'model-9',
        model_id: 'gpt-4o',
        display_name: '我的模型',
        protocol: 'openai_chat_completions',
        base_url: 'https://api.example.com/v1',
        api_key_configured: true,
        advanced_config: {
          context_window_tokens: 128_000,
          max_output_tokens: 4096,
          supports_vision: true,
        },
        user: { id: USER, name: 'Me' },
      }),
    );

    const saved = await createUserModel(source, { ...DRAFT, baseUrl: ' HTTPS://api.example.com/v1 ' });
    expect(saved.id).toBe('model-9');
    expect(saved).toMatchObject({ mine: true });

    const [url, init] = fetch.mock.calls[0];
    expect(String(url)).toBe(`${SERVER}/api/v1/models`);
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({
      model_id: 'gpt-4o',
      display_name: '我的模型',
      protocol: 'openai_chat_completions',
      kind: 'text',
      base_url: 'https://api.example.com/v1',
      api_key: 'sk-test',
      advanced_config: {
        context_window_tokens: 128_000,
        max_output_tokens: 4096,
        supports_vision: true,
      },
    });
  });

  it.each([false, true])('普通编辑使用服务端当前开关 %s，保留密钥和档位', async enabled => {
    const fetch = mockFetch();
    fetch.mockReturnValue(
      reply(200, {
        id: 'model-9',
        model_id: 'gpt-4o',
        display_name: '改名',
        protocol: 'openai_chat_completions',
        base_url: 'https://api.example.com/v1',
        api_key_configured: true,
        advanced_config: {
          context_window_tokens: 128_000,
          max_output_tokens: 4096,
          supports_vision: false,
          supports_reasoning: enabled,
          ...(enabled && { reasoning }),
        },
        user: { id: USER, name: 'Me' },
      }),
    );

    await updateUserModel(source, 'model-9', { ...DRAFT, apiKey: '' });
    expect(fetch.mock.calls.map(([, init]) => init?.method ?? 'GET')).toEqual(['GET', 'PUT']);
    const [url, init] = fetch.mock.calls[1];
    expect(String(url)).toBe(`${SERVER}/api/v1/models/model-9`);
    expect(init?.method).toBe('PUT');
    expect(JSON.parse(String(init?.body))).not.toHaveProperty('api_key');
    expect(JSON.parse(String(init?.body)).advanced_config).toMatchObject({ supports_reasoning: enabled });
    expect(JSON.parse(String(init?.body)).advanced_config).not.toHaveProperty('reasoning');
  });

  it('普通编辑读取详情失败时不会提交 PUT', async () => {
    const fetch = mockFetch();
    fetch.mockReturnValueOnce(reply(403, { error: 'forbidden' }));
    await expect(updateUserModel(source, MY_MODEL.id, DRAFT)).rejects.toThrow();
    expect(fetch.mock.calls.map(([, init]) => init?.method ?? 'GET')).toEqual(['GET']);
  });

  it('删除走 DELETE', async () => {
    const fetch = mockFetch();
    fetch.mockReturnValue(reply(204, undefined));
    await deleteUserModel(source, 'model-9');
    expect(fetch.mock.calls[0][1]?.method).toBe('DELETE');
  });

  it('读取详情走 GET，回填上游型号', async () => {
    const fetch = mockFetch();
    fetch.mockReturnValue(
      reply(200, {
        id: 'model-9',
        model_id: 'gpt-4o',
        display_name: '我的模型',
        protocol: 'openai_chat_completions',
        base_url: 'https://api.example.com/v1',
        advanced_config: {
          context_window_tokens: 128_000,
          max_output_tokens: 4096,
          supports_vision: false,
        },
        user: { id: USER, name: 'Me' },
      }),
    );
    const model = await fetchUserModel(source, 'model-9');
    expect(model.modelId).toBe('gpt-4o');
    expect(fetch.mock.calls[0][1]?.method ?? 'GET').toBe('GET');
  });
});

describe('validateModelDraft', () => {
  it.each([0, 1])('输出占满或超过上下文时提示保留输入空间（差 %i Token）', async delta => {
    const fetch = mockFetch();
    const draft = { ...DRAFT, maxOutputTokens: DRAFT.contextWindow + delta };
    expect(validateModelDraft(draft, { creating: true })).toBe('最大输出必须小于上下文长度，给输入留出空间。');
    await expect(createUserModel(source, draft)).rejects.toThrow('最大输出必须小于上下文长度');
    expect(fetch).not.toHaveBeenCalled();
    expect(validateModelDraft({ ...draft, maxOutputTokens: draft.contextWindow - 1 }, { creating: true })).toBeNull();
  });

  it.each(['https:///api.example.com/v1', 'https://api.example.com:noport/v1'])('预览、表单与写入均拒绝错误地址 %s', async baseUrl => {
    const fetch = mockFetch();
    const draft = { ...DRAFT, baseUrl };
    expect(resolveEndpoint(draft.baseUrl, draft.protocol)).toHaveProperty('error');
    expect(validateModelDraft(draft, { creating: true })).toBe('上游地址格式不正确');
    await expect(createUserModel(source, draft)).rejects.toThrow('上游地址格式不正确');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('必填项齐全时通过', () => {
    expect(validateModelDraft(DRAFT, { creating: true })).toBeNull();
  });

  it('创建时密钥必填，修改时可留空', () => {
    expect(
      validateModelDraft({ ...DRAFT, apiKey: '' }, { creating: true }),
    ).toBe('请填写上游密钥');
    expect(
      validateModelDraft({ ...DRAFT, apiKey: '' }, { creating: false }),
    ).toBeNull();
  });

  it('拒绝非法地址与空上下文', () => {
    expect(
      validateModelDraft({ ...DRAFT, baseUrl: 'ftp://x' }, { creating: true }),
    ).toBe('上游地址必须是 http(s)');
    expect(
      validateModelDraft(
        { ...DRAFT, baseUrl: 'https://a:b@example.com' },
        { creating: true },
      ),
    ).toBe('上游地址不能带用户名密码');
    expect(
      validateModelDraft({ ...DRAFT, baseUrl: 'nope' }, { creating: true }),
    ).toBe('上游地址格式不正确');
    expect(
      validateModelDraft({ ...DRAFT, contextWindow: 0 }, { creating: true }),
    ).toBe('上下文窗口必须大于 0');
  });
});

describe('上下文与输出的展示换算', () => {
  it('token → K 按 1024 折算（T32）：整 K 不带小数，非整 K 保留一位', () => {
    expect(TOKEN_UNIT).toBe(1024);
    // 上游写的 128K 就是 131072，必须显示成 128 而不是 131
    expect(tokensToK(131_072)).toBe('128');
    expect(tokensToK(204_800)).toBe('200');
    expect(tokensToK(192_000)).toBe('187.5');
    // 1M tokens 的二进制写法
    expect(tokensToK(1_048_576)).toBe('1024');
    // 小于 1K 时是小数，界面照实显示
    expect(tokensToK(500)).toBe('0.5');
    expect(tokensToK(0)).toBe('');
    expect(tokensToK(Number.NaN)).toBe('');
  });

  it('K → token：按 1024 折算并四舍五入，非法值给 0', () => {
    expect(kToTokens('200')).toBe(204_800);
    expect(kToTokens('128')).toBe(131_072);
    expect(kToTokens('128.5')).toBe(131_584);
    expect(kToTokens('0')).toBe(0);
    expect(kToTokens('')).toBe(0);
    expect(kToTokens('abc')).toBe(0);
  });

  it('来回换算不丢精度', () => {
    for (const tokens of [8_192, 32_768, 131_072, 204_800]) {
      expect(kToTokens(tokensToK(tokens))).toBe(tokens);
    }
  });

  it('输出档位从小到大，且都是整 K', () => {
    // 档位是界面约定：最小 4K，最大 384K，按确认的档位提供选择
    expect(OUTPUT_PRESETS).toEqual([4, 8, 16, 32, 64, 128, 256, 384]);
    for (const k of OUTPUT_PRESETS) expect(k * TOKEN_UNIT).toBeGreaterThan(0);
    // 顺序必须严格递增，否则下拉里会出现「先大后小」
    for (let i = 1; i < OUTPUT_PRESETS.length; i += 1) {
      expect(OUTPUT_PRESETS[i]).toBeGreaterThan(OUTPUT_PRESETS[i - 1]);
    }
  });

  it('1024K 就是 1M，显示时不带小数点', () => {
    expect(kToTokens('1024')).toBe(1_048_576);
    expect(tokensToK(1_048_576)).toBe('1024');
  });
});
