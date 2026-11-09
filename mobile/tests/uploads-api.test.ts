/**
 * [INPUT]: 依赖 src/api/uploads 与假的 AcpClient。
 * [OUTPUT]: 验证上传控制面的方法名、参数形状、完成信封与回执校验。
 * [POS]: 上传协议的控制面回归；只跑内存，不碰设备与网络。
 * [PROTOCOL]: 见 docs/REMOTE-DEVICE-CONNECT-RESEARCH.md §8.8.2。
 */

import {
  cancelUpload,
  completeUpload,
  createUpload,
  uploadStatus,
  type CreateUploadParams,
} from '../src/api/uploads';
import { ApiError } from '../src/api/http';
import type { AcpClient } from '../src/services';

interface Call {
  method: string;
  params: Record<string, unknown>;
}

const PARAMS: CreateUploadParams = {
  sessionId: 's-1',
  uploadId: '4b6b4c4c-2b7f-4d4b-9c1a-1f0a2b3c4d5e',
  name: '报告.pdf',
  size: 2048,
  sha256: 'a'.repeat(64),
};

function snapshot(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...PARAMS,
    offset: 0,
    state: 'uploading',
    expiresAt: '2026-10-30T00:00:00Z',
    ...overrides,
  };
}

function fakeClient(
  response: unknown,
  failure?: Error,
): { client: AcpClient; calls: Call[] } {
  const calls: Call[] = [];
  const client = {
    request: jest.fn(async (method: string, params?: unknown) => {
      calls.push({ method, params: (params ?? {}) as Record<string, unknown> });
      if (failure) throw failure;
      return response;
    }),
  } as unknown as AcpClient;
  return { client, calls };
}

describe('uploads 控制面', () => {
  it('create 把会话、槽位、名字、大小与摘要原样发出去', async () => {
    const { client, calls } = fakeClient(snapshot());

    const result = await createUpload(client, PARAMS);

    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('_monkeyai/uploads/create');
    expect(calls[0].params).toEqual(PARAMS);
    expect(result.offset).toBe(0);
    expect(result.state).toBe('uploading');
  });

  it('status 只带会话与槽位', async () => {
    const { client, calls } = fakeClient(snapshot({ offset: 1024 }));

    const result = await uploadStatus(client, PARAMS);

    expect(calls[0].method).toBe('_monkeyai/uploads/status');
    expect(calls[0].params).toEqual({
      sessionId: PARAMS.sessionId,
      uploadId: PARAMS.uploadId,
    });
    expect(result.offset).toBe(1024);
  });

  it('complete 必须带 _meta.operationId', async () => {
    const { client, calls } = fakeClient(
      snapshot({ offset: PARAMS.size, state: 'completed' }),
    );

    const result = await completeUpload(client, PARAMS);

    expect(calls[0].method).toBe('_monkeyai/uploads/complete');
    const meta = calls[0].params._meta as { operationId?: string };
    expect(typeof meta.operationId).toBe('string');
    expect(meta.operationId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(result.state).toBe('completed');
  });

  it('回执串了槽位就拒绝，不能把文件算到别的上传上', async () => {
    const { client } = fakeClient(snapshot({ uploadId: 'another-id' }));

    await expect(createUpload(client, PARAMS)).rejects.toMatchObject({
      code: 'invalid_upload_response',
    });
  });

  it('回执偏移越界也拒绝', async () => {
    const { client } = fakeClient(snapshot({ offset: PARAMS.size + 1 }));

    await expect(createUpload(client, PARAMS)).rejects.toBeInstanceOf(ApiError);
  });

  it('ACP 错误码透传给界面', async () => {
    const { client } = fakeClient(undefined, Object.assign(new Error('busy'), {
      code: 'upload_busy',
    }));

    await expect(createUpload(client, PARAMS)).rejects.toMatchObject({
      code: 'upload_busy',
    });
  });

  it('cancel 用 best-effort 的简单参数', async () => {
    const { client, calls } = fakeClient({});

    await cancelUpload(client, PARAMS.sessionId, PARAMS.uploadId);

    expect(calls[0].method).toBe('_monkeyai/uploads/cancel');
    expect(calls[0].params).toEqual({
      sessionId: PARAMS.sessionId,
      uploadId: PARAMS.uploadId,
    });
  });
});
