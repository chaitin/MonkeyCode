/**
 * [INPUT]: 依赖合成账号、设备票据、ACP 与 HTTP 请求替身。
 * [OUTPUT]: 验证成员策略、草稿和历史查询的账号隔离、旧接口回退、默认资源提交和用量展示。
 * [POS]: 手机端设置接口的契约回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
jest.mock('../src/auth/session', () => ({
  auth: {
    current: () => mockSession,
    accessToken: async () => 'account-token',
  },
}));
jest.mock('../src/store/ui', () => ({
  uiSnapshot: () => ({ activeMachineId: mockTarget }),
}));
jest.mock('../src/store/devices', () => ({
  deviceService: {
    ticket: async () => ({
      httpBase: 'https://runtime.example/proxy/',
      ticket: 'ticket',
    }),
  },
}));
jest.mock('../src/store/sessions', () => ({
  acquireRuntime: () => ({ client: mockClient }),
  ensureConnected: async () => undefined,
  releaseRuntime: jest.fn(),
}));
jest.mock('../src/lib/id', () => ({
  uuidV4: () => '6abbc632-1ae8-4221-adfa-c721b66398dd',
}));
jest.mock('../src/api/http', () => ({
  ...jest.requireActual('../src/api/http'),
  requestJson: jest.fn(),
}));
import { ApiError, requestJson } from '../src/api/http';
import { readEditableDraft, saveEditableDraft, readPersonalInventory, readReviews } from '../src/api/resource-reviews';
import { auth } from '../src/auth/session';
import {
  fetchCreditAccount,
  fetchTodayConsumption,
  requestSettings,
  accountIdentity, readMemberResourcePolicy,
  setResourceDefault,
  formatCredit,
} from '../src/api/settings';
const mockRequest = requestJson as jest.Mock;
let mockSession = { serverUrl: 'https://server.example', userId: 'me' };
let mockTarget = 'machine';
const mockClient = {
  phase: () => 'ready',
  capabilities: () => ({
    configReads: { version: 1 },
    resourceWrites: { version: 1 },
  }),
  request: jest.fn(),
};
const config = {
  defaultResourceChanges: true,
  viewRevision: 1,
  display: { tool_summaries: true },
  server: {
    rules: [{ id: 'required', required: true }],
    skills: [],
    experts: [],
    connectors: [],
  },
  resourcePreferences: {
    enabled: { other: true },
    tool_states: { retained: { read: true } },
    builtin_tools: { blacklist: ['tool'] },
    connector_bindings: { c: 'credential' },
  },
};
const envelope = (result: unknown, target = 'machine') => ({
  target: { machineId: target, userId: 'me' },
  result,
});
beforeEach(() => {
  jest.clearAllMocks();
  mockTarget = 'machine';
  mockSession = { serverUrl: 'https://server.example', userId: 'me' };
});

test('六类草稿按原资源 ID 更新，只发改动字段，审核单失效时不写入', async () => {
  for (const kind of ['model', 'rule', 'skill', 'expert', 'kb', 'connector'] as const) {
    const ref = { kind, id: 'resource', approvalId: 'approval' };
    const row = { id: ref.id, approval_id: 'approval', review_status: 'rejected', ownership_type: 'user', has_effective_content: kind === 'kb', revision: 7,
      name: '正式名称', draft: { name: '草稿名称', display_name: '草稿名称', description: '', content: '完整正文', prompt: '指令',
        base_url_redacted: true, url_redacted: true, api_key_configured: true } };
    const writes: unknown[] = [];
    mockRequest.mockImplementation(async (_url, options) => {
      if (options.method !== 'PUT') {
        options.onResponseHeaders({ get: () => kind === 'kb' ? '"7"' : null });
        return row;
      }
      writes.push({ body: options.body, headers: options.headers });
      return { id: ref.id, resource_id: ref.id, approval_id: 'next' };
    });
    const account = accountIdentity(), draft = await readEditableDraft(account, ref);
    const key = kind === 'model' ? 'display_name' : 'name';
    expect(draft.fields.find(f => f.key === key)?.value).toBe('草稿名称');
    await saveEditableDraft(account, ref, draft, { [key]: '改名' });
    expect(writes).toEqual([{ body: { [key]: '改名' }, headers: kind === 'kb' ? { 'If-Match': '"7"' } : {} }]);
    row.approval_id = 'superseded';
    await expect(saveEditableDraft(account, ref, draft, { [key]: '旧表单' })).rejects.toThrow('resource_draft_changed');
    expect(writes).toHaveLength(1);
  }
  mockRequest.mockReset();
});
test('个人草稿按资源类型读取，审核记录独立分页并识别旧服务端', async () => {
  const signal = new AbortController().signal;
  mockRequest.mockResolvedValueOnce({ items: [{ id: 'book', name: '文档库', review_status: 'rejected',
    has_effective_content: false, approval_id: 'request', reason: '补充说明' }], total: 1 });
  await expect(readPersonalInventory(accountIdentity(), 'kb', signal)).resolves.toEqual([
    { id: 'book', name: '文档库', status: 'rejected', effective: false, approvalId: 'request', reason: '补充说明' },
  ]);
  expect(mockRequest.mock.calls[0]).toEqual(['https://server.example/api/v1/resources/mine?resource_type=kb&page_size=100&page=1',
    { token: 'account-token', signal, noRedirect: true }, 'resources/reviews']);
  mockRequest.mockResolvedValueOnce({ items: [], total: 20 });
  await expect(readReviews(accountIdentity(), 2, signal)).resolves.toEqual({ items: [], total: 20, unsupported: false });
  expect(mockRequest.mock.calls[1][0]).toBe('https://server.example/api/v1/approvals?page=2&page_size=20');
  mockRequest.mockRejectedValueOnce(new ApiError('old server', 404));
  await expect(readReviews(accountIdentity(), 1)).resolves.toMatchObject({ unsupported: true });
  mockRequest.mockRejectedValueOnce(new ApiError('forbidden', 403));
  await expect(readReviews(accountIdentity(), 1)).rejects.toThrow('forbidden');
});
test('分享审核拒绝其他申请人的记录，账号切换后丢弃在途响应', async () => {
  mockRequest.mockResolvedValueOnce({ total: 1, items: [{ requester_id: 'other', summary: {}, waiting_for_content: false }] });
  await expect(readReviews(accountIdentity(), 1)).rejects.toThrow('invalid_resource_review_response');
  mockRequest.mockImplementationOnce(async () => {
    mockSession = { ...mockSession, userId: 'other' };
    return { items: [], total: 0 };
  });
  await expect(readPersonalInventory(accountIdentity(), 'skill')).rejects.toThrow('账号已切换');
});
test('billing account rejects mismatched users rather than showing zero', async () => {
  mockRequest.mockResolvedValue({
    user_id: 'other',
    balance: '2580',
    quota: '10000',
    period_end_at: '2026-11-08T00:00:00+08:00',
  });
  await expect(fetchCreditAccount()).rejects.toThrow('积分数据格式');
  expect(formatCredit('-0.123400')).toBe('-0.12');
  expect(formatCredit('NaN')).toBe('—');
});
test.each([
  ['0', '0.00'],
  ['128', '128.00'],
  ['14985.419136', '14985.42'],
  ['15000', '15000.00'],
  ['1.005', '1.01'],
  ['9.999999', '10.00'],
  ['-1.005', '-1.01'],
  ['-0.000001', '0.00'],
  ['999999999999999999.995', '1000000000000000000.00'],
])('credit %s rounds to exactly two decimal places (%s)', (value, expected) => {
  expect(formatCredit(value)).toBe(expected);
});
test('today consumption includes every page and calculates decimal charges/refunds exactly', async () => {
  mockRequest
    .mockResolvedValueOnce({
      items: [{ credit_delta: '-0.1' }, { credit_delta: '-0.2' }],
      total: 3,
    })
    .mockResolvedValueOnce({ items: [{ credit_delta: '0.05' }], total: 3 });
  expect(
    await fetchTodayConsumption(undefined, new Date('2026-11-07T12:00:00Z')),
  ).toBe('0.25');
  expect(mockRequest).toHaveBeenCalledTimes(2);
  expect(mockRequest.mock.calls[1][0]).toContain('page=2');
});
test('today consumption rounds the final sum, rather than rounding each charge', async () => {
  mockRequest.mockResolvedValue({
    items: [{ credit_delta: '-0.004' }, { credit_delta: '-0.004' }],
    total: 2,
  });
  expect(
    await fetchTodayConsumption(undefined, new Date('2026-11-07T12:00:00Z')),
  ).toBe('0.01');
});
test('device config uses HTTP config read and rejects another target', async () => {
  mockRequest.mockResolvedValue(envelope(config, 'other'));
  await expect(
    requestSettings('machine', '_monkeyai/config/get'),
  ).rejects.toThrow('其他设备');
  expect(mockClient.request).not.toHaveBeenCalled();
});
test('defaults preserve unrelated preferences and mandatory rules cannot be disabled', async () => {
  mockRequest.mockResolvedValue(envelope(config));
  mockClient.request.mockResolvedValue({});
  await expect(
    setResourceDefault('machine', 'rule/server/required', false),
  ).rejects.toThrow('必选');
  expect(mockClient.request).not.toHaveBeenCalled();
  await setResourceDefault('machine', 'rule/server/optional', true);
  expect(mockClient.request).toHaveBeenCalledWith(
    '_monkeyai/resources/preferences/change',
    expect.objectContaining({
      change: { kind: 'resource', id: 'rule/server/optional', enabled: true },
    }),
  );
});
test('older devices can read defaults and receive no whole-configuration write', async () => {
  mockRequest.mockResolvedValue(envelope({ ...config, defaultResourceChanges: undefined }));
  await expect(setResourceDefault('machine', 'rule/server/optional', true)).rejects.toThrow();
  expect(mockClient.request).not.toHaveBeenCalled();
});
test('an in-flight response cannot populate another account', async () => {
  mockRequest.mockImplementationOnce(async () => {
    mockSession = { serverUrl: 'https://other.example', userId: 'other' };
    return envelope(config);
  });
  await expect(
    requestSettings('machine', '_monkeyai/config/get'),
  ).rejects.toThrow('账号已切换');
});
test('rule text uses the resource data channel and validates the confirmed receipt', async () => {
  const resourceId = '211fce86-8f85-4878-9c51-7c1d1b85d9ca';
  mockRequest.mockResolvedValue(
    envelope({
      version: 1,
      state: 'completed',
      result: { kind: 'rule', resourceId, etag: '"2"' },
    }),
  );
  await expect(
    requestSettings(
      'machine',
      '_monkeyai/resources/save',
      { kind: 'rule', input: { name: '规则', content: '正文' } },
      true,
    ),
  ).resolves.toMatchObject({ resourceId });
  expect(mockRequest.mock.calls[0][0]).toContain('/write/resource');
  expect(mockClient.request).not.toHaveBeenCalled();
});

test('按当前令牌查询操作策略，兼容缺少接口的服务端并丢弃换账号后的响应', async () => {
  const value = Object.fromEntries(['model', 'kb', 'skill', 'expert', 'connector', 'rule'].map(kind => [kind, { write: 'approval', share: 'deny' }]));
  const key = accountIdentity();
  mockRequest.mockResolvedValueOnce({ value });
  await expect(readMemberResourcePolicy(key)).resolves.toEqual(value);
  expect(mockRequest).toHaveBeenCalledWith('https://server.example/api/v1/settings/member_resource_policy',
    { token: 'account-token', signal: undefined, noRedirect: true }, 'settings/member-policy');
  for (const status of [404, 405]) {
    mockRequest.mockRejectedValueOnce(new ApiError('missing', status));
    await expect(readMemberResourcePolicy(key)).resolves.toBeNull();
  }
  mockRequest.mockRejectedValueOnce(new ApiError('forbidden', 403));
  await expect(readMemberResourcePolicy(key)).rejects.toThrow('forbidden');
  mockRequest.mockImplementationOnce(async () => { mockSession = { ...mockSession, userId: 'other' }; return { value }; });
  await expect(readMemberResourcePolicy(key)).rejects.toThrow();
});

test('等待令牌时退出设置页，取消的策略查询不发起 HTTP 请求', async () => {
  let resolveToken!: (value: string) => void;
  const token = jest.spyOn(auth, 'accessToken').mockImplementationOnce(
    () => new Promise<string>(resolve => { resolveToken = resolve; }),
  );
  const fetch = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected fetch'));
  try {
    mockRequest.mockImplementationOnce(jest.requireActual('../src/api/http').requestJson);
    const controller = new AbortController();
    const query = readMemberResourcePolicy(accountIdentity(), controller.signal);
    controller.abort();
    resolveToken('account-token');
    await expect(query).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    fetch.mockRestore();
    token.mockRestore();
  }
});
