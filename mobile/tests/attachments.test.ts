/**
 * [INPUT]: 依赖 src/upload/attachments、假的原生传输与假的 ACP 客户端。
 * [OUTPUT]: 验证附件大小上限、字节格式化，以及 create → 分块 → complete 的编排顺序。
 * [POS]: 上传编排的回归；原生模块与设备票据都替换成桩，不触发真实 IO。
 * [PROTOCOL]: 偏移以服务端回执为准；完成回执必须是 completed。
 */

jest.mock('../src/store/devices', () => ({
  deviceService: { ticket: jest.fn() },
}));

jest.mock('../src/native/file-transfer', () => ({
  MAX_UPLOAD_FILE_BYTES: 64 * 1024 * 1024,
  pickFile: jest.fn(),
  waitForAttachmentSheetDismissal: jest.fn(),
  pickImage: jest.fn(),
  digestFile: jest.fn(),
  uploadFile: jest.fn(),
}));

import { ApiError } from '../src/api/http';
import * as fileTransfer from '../src/native/file-transfer';
import type { AcpClient } from '../src/services';
import { deviceService } from '../src/store/devices';
import {
  MAX_ATTACHMENTS_PER_MESSAGE,
  chooseAttachment,
  formatBytes,
  uploadAttachment,
} from '../src/upload/attachments';

// jest.mock 的工厂在 import 之前执行，只能用 require 回来的引用再取方法
const mockTicket = deviceService.ticket as jest.Mock;
const mockDigestFile = fileTransfer.digestFile as jest.Mock;
const mockUploadFile = fileTransfer.uploadFile as jest.Mock;
const mockPickFile = fileTransfer.pickFile as jest.Mock;

interface Call {
  method: string;
  params: Record<string, unknown>;
}

function fakeClient(
  respond: (method: string, params: Record<string, unknown>) => unknown,
): { client: AcpClient; calls: Call[] } {
  const calls: Call[] = [];
  const client = {
    request: jest.fn(async (method: string, params?: unknown) => {
      const input = (params ?? {}) as Record<string, unknown>;
      calls.push({ method, params: input });
      return respond(method, input);
    }),
  } as unknown as AcpClient;
  return { client, calls };
}

function snapshotOf(
  params: Record<string, unknown>,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    uploadId: params.uploadId,
    sessionId: params.sessionId,
    name: params.name,
    size: params.size,
    sha256: params.sha256,
    offset: 0,
    state: 'uploading',
    ...overrides,
  };
}

beforeEach(() => {
  mockTicket.mockReset();
  mockDigestFile.mockReset();
  mockUploadFile.mockReset();
  mockPickFile.mockReset();
  mockTicket.mockResolvedValue({
    httpBase: 'https://relay.example/api/v1/endpoints/m/proxy/',
    ticket: 'ticket-value',
    scopes: ['session:read', 'files:write'],
  });
});

describe('formatBytes', () => {
  it('按 B / KB / MB 取整', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(860 * 1024)).toBe('860 KB');
    expect(formatBytes(12.3 * 1024 * 1024)).toBe('12 MB');
    expect(formatBytes(9.5 * 1024 * 1024)).toBe('9.5 MB');
    expect(formatBytes(-1)).toBe('');
  });
});

describe('chooseAttachment', () => {
  it('从相册选择图片不调用文件选择器，取消不生成附件', async () => {
    jest.mocked(fileTransfer.pickImage).mockResolvedValue(null);
    await expect(chooseAttachment('image')).resolves.toBeNull();
    expect(fileTransfer.pickImage).toHaveBeenCalledTimes(1);
    expect(mockPickFile).not.toHaveBeenCalled();
  });
  it('取消选择返回 null', async () => {
    mockPickFile.mockResolvedValue(null);
    await expect(chooseAttachment()).resolves.toBeNull();
  });

  it('超过 64 MB 直接拒绝，不上传', async () => {
    mockPickFile.mockResolvedValue({
      uri: 'content://doc/1',
      name: 'huge.bin',
      size: 64 * 1024 * 1024 + 1,
    });
    await expect(chooseAttachment()).rejects.toMatchObject({ code: 'upload_too_large' });
  });

  it('正常选择给出一条 ready 附件', async () => {
    mockPickFile.mockResolvedValue({ uri: 'content://doc/2', name: 'a.txt', size: 3 });
    const item = await chooseAttachment();
    expect(item).toMatchObject({ name: 'a.txt', size: 3, state: 'ready', progress: 0 });
    expect(item?.key).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('一次消息的附件上限是 8', () => {
    expect(MAX_ATTACHMENTS_PER_MESSAGE).toBe(8);
  });
});

describe('uploadAttachment', () => {
  it('先摘要再建槽，然后从服务端偏移开始传，最后提交完成', async () => {
    mockDigestFile.mockResolvedValue('b'.repeat(64));
    mockUploadFile.mockImplementation(async (options: { uploadId: string }, onProgress) => {
      onProgress({ uploadId: options.uploadId, sent: 1024, total: 2048 });
      return { offset: 2048, total: 2048 };
    });
    let created: Record<string, unknown> = {};
    const { client, calls } = fakeClient((method, params) => {
      if (method === '_monkeyai/uploads/create') {
        created = params;
        return snapshotOf(params);
      }
      if (method === '_monkeyai/uploads/complete') {
        return snapshotOf(created, { offset: 2048, state: 'completed' });
      }
      throw new Error(`unexpected ${method}`);
    });
    const progress: number[] = [];

    const result = await uploadAttachment(
      'machine-1',
      client,
      's-1',
      { uri: 'content://doc/1', name: 'a.txt', size: 2048 },
      value => progress.push(value),
    );

    expect(result).toEqual({ uploadId: expect.any(String), name: 'a.txt' });
    expect(calls.map(call => call.method)).toEqual([
      '_monkeyai/uploads/create',
      '_monkeyai/uploads/complete',
    ]);
    expect(calls[0].params).toMatchObject({
      sessionId: 's-1',
      name: 'a.txt',
      size: 2048,
      sha256: 'b'.repeat(64),
    });
    expect(mockUploadFile).toHaveBeenCalledWith(
      expect.objectContaining({
        uri: 'content://doc/1',
        size: 2048,
        offset: 0,
        sessionId: 's-1',
        ticket: 'ticket-value',
        url: expect.stringContaining('/uploads/'),
      }),
      expect.any(Function),
    );
    expect(progress).toEqual([0.5, 1]);
  });

  it('偏移不一致时查一次状态再从新偏移续传', async () => {
    mockDigestFile.mockResolvedValue('c'.repeat(64));
    mockUploadFile
      .mockRejectedValueOnce(new ApiError('upload_offset_mismatch', 409))
      .mockImplementationOnce(async (options: { size: number }) => ({
        offset: options.size,
        total: options.size,
      }));
    let created: Record<string, unknown> = {};
    const { client, calls } = fakeClient((method, params) => {
      if (method === '_monkeyai/uploads/create') {
        created = params;
        return snapshotOf(params);
      }
      // status 只带会话与槽位，回执里的名字/大小/摘要要对着 create 校验
      if (method === '_monkeyai/uploads/status') {
        return snapshotOf(created, { offset: 1024 });
      }
      if (method === '_monkeyai/uploads/complete') {
        return snapshotOf(created, { offset: 2048, state: 'completed' });
      }
      throw new Error(`unexpected ${method}`);
    });

    await uploadAttachment('machine-1', client, 's-1', {
      uri: 'content://doc/2',
      name: 'b.txt',
      size: 2048,
    });

    expect(calls.map(call => call.method)).toEqual([
      '_monkeyai/uploads/create',
      '_monkeyai/uploads/status',
      '_monkeyai/uploads/complete',
    ]);
    expect(mockUploadFile).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ offset: 1024 }),
      expect.any(Function),
    );
  });

  it('没有 files:write 权限时给出上传通道不可用', async () => {
    mockDigestFile.mockResolvedValue('d'.repeat(64));
    mockTicket.mockResolvedValue({
      httpBase: 'https://relay.example/api/v1/endpoints/m/proxy/',
      ticket: 'ticket-value',
      scopes: ['session:read'],
    });
    const { client } = fakeClient((method, params) => snapshotOf(params));

    await expect(
      uploadAttachment('machine-1', client, 's-1', {
        uri: 'content://doc/3',
        name: 'c.txt',
        size: 10,
      }),
    ).rejects.toMatchObject({ code: 'uploads_unavailable' });
    expect(mockUploadFile).not.toHaveBeenCalled();
  });
});
