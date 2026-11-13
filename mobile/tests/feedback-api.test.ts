/**
 * [INPUT]: 依赖 src/api/feedback 与被 mock 的 auth / http。
 * [OUTPUT]: 校验反馈请求体的分类、平台、正文、满意度与幂等键。
 * [POS]: 反馈协议回归；重点锁住「platform 不能传系统名」这条服务端约束。
 */

// jest.mock 的工厂不能引用外部变量，用 mock 前缀的声明
const mockRequestJson = jest.fn();
jest.mock('../src/api/http', () => {
  const actual = jest.requireActual('../src/api/http');
  return {
    ...actual,
    requestJson: (...args: unknown[]) => mockRequestJson(...args),
  };
});
jest.mock('../src/auth/session', () => ({
  auth: {
    current: () => ({ serverUrl: 'https://h', userId: 'u1' }),
    accessToken: async () => 'token',
  },
}));
jest.mock('../src/api/settings', () => ({
  accountIdentity: () => 'https://h|u1',
}));

import { submitFeedback, FEEDBACK_CONTENT_MAX } from '../src/api/feedback';

beforeEach(() => mockRequestJson.mockReset().mockResolvedValue({ id: 'f1' }));

function bodyOf(): Record<string, string> {
  return mockRequestJson.mock.calls[0][1].multipart;
}

it('platform 固定为 mobile，不传系统名', async () => {
  await submitFeedback({ category: 'bug', content: '打不开任务' }, 'key-1');
  // 鸿蒙曾是 'harmony'，服务端回「反馈分类或平台无效」
  expect(bodyOf().platform).toBe('mobile');
  expect(bodyOf().category).toBe('bug');
  expect(bodyOf().client_version).toBeTruthy();
  expect(mockRequestJson.mock.calls[0][1].headers['Idempotency-Key']).toBe('key-1');
});

it('四类分类原样透传', async () => {
  for (const category of ['bug', 'feature', 'experience', 'other'] as const) {
    mockRequestJson.mockReset().mockResolvedValue({ id: 'f1' });
    await submitFeedback({ category, content: 'x' }, 'k');
    expect(bodyOf().category).toBe(category);
  }
});

it('满意度可选，未评分时不出现字段', async () => {
  await submitFeedback({ category: 'bug', content: 'x' }, 'k');
  expect(bodyOf().rating).toBeUndefined();

  mockRequestJson.mockReset().mockResolvedValue({ id: 'f1' });
  await submitFeedback({ category: 'bug', content: 'x', rating: 4 }, 'k');
  expect(bodyOf().rating).toBe('4');
});

it('越界或非整数的满意度被丢弃，而不是发出必然 400 的请求', async () => {
  for (const rating of [0, 6, 3.5]) {
    mockRequestJson.mockReset().mockResolvedValue({ id: 'f1' });
    await submitFeedback({ category: 'bug', content: 'x', rating }, 'k');
    expect(bodyOf().rating).toBeUndefined();
  }
});

it('正文为空且没有评分时本地就拒绝', async () => {
  await expect(submitFeedback({ category: 'bug', content: '   ' }, 'k')).rejects.toThrow(
    /问题描述或打分/,
  );
  expect(mockRequestJson).not.toHaveBeenCalled();
});

it('正文超过上限时本地拒绝', async () => {
  const long = 'a'.repeat(FEEDBACK_CONTENT_MAX + 1);
  await expect(submitFeedback({ category: 'bug', content: long }, 'k')).rejects.toThrow(
    /最多/,
  );
  expect(mockRequestJson).not.toHaveBeenCalled();
});
