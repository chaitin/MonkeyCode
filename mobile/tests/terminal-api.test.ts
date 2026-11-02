/**
 * [INPUT]: 依赖 api/terminal 的四个方法与校验，用桩客户端代替设备。
 * [OUTPUT]: 覆盖请求参数形状、响应校验、坏条目跳过、能力声明与错误文案。
 * [POS]: 终端 ACP 协议的回归；样本形状取自 desktop packages/protocol/src/terminal.ts。
 * [PROTOCOL]: get 不创建进程；open 必须带 terminalId 与 expectedRevision；close 只认三段身份。
 */

import { ApiError } from '../src/api/http';
import type { TerminalClient } from '../src/api/terminal';
import {
  TERMINAL_PROFILE,
  closeTerminal,
  describeTerminalError,
  getTerminal,
  hasTerminal,
  listTerminals,
  openTerminal,
  parseTerminalCapabilities,
  parseTerminalState,
  terminalCapability,
} from '../src/api/terminal';

const RUNTIME = '82bd4951-1fee-4689-aed4-6e57de26567a';
const SESSION = '8536ba0b-9f69-424d-a62f-0289b1ae4bf7';
const TERMINAL = '0d4c7b8e-2f3a-4b5c-8d9e-1a2b3c4d5e6f';
const OTHER_TERMINAL = '1e5d8c9f-3a4b-4c5d-9e6f-2b3c4d5e6f70';
const ATTACHMENT = '2f6e9d0a-4b5c-4d6e-8f70-3c4d5e6f7081';

function state(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    runtimeInstanceId: RUNTIME,
    sessionId: SESSION,
    slotRevision: 0,
    state: 'running',
    deleting: false,
    terminalId: TERMINAL,
    cols: 80,
    rows: 24,
    initialSize: { cols: 80, rows: 24 },
    firstSeq: 1,
    lastSeq: 0,
    controlGeneration: 0,
    ...overrides,
  };
}

function emptyState(): Record<string, unknown> {
  return {
    runtimeInstanceId: RUNTIME,
    sessionId: SESSION,
    slotRevision: 0,
    state: 'empty',
    deleting: false,
    firstSeq: 1,
    lastSeq: 0,
    controlGeneration: 0,
  };
}

function capabilities(): Record<string, unknown> {
  return {
    version: 1,
    profile: TERMINAL_PROFILE,
    runtimeInstanceId: RUNTIME,
    maxTerminals: 4,
    maxAttachmentsPerTerminal: 2,
    maxInputBytes: 16 * 1024,
  };
}

function fake(result: unknown): {
  client: TerminalClient;
  request: jest.Mock;
} {
  const request = jest.fn(async () => result);
  return { client: { request } as unknown as TerminalClient, request };
}

describe('listTerminals', () => {
  it('请求 body 为空对象，解析 activeCount 与 items', async () => {
    const { client, request } = fake({
      runtimeInstanceId: RUNTIME,
      activeCount: 2,
      maxTerminals: 4,
      items: [
        state(),
        state({ terminalId: OTHER_TERMINAL, state: 'starting' }),
      ],
    });

    const list = await listTerminals(client);
    expect(request).toHaveBeenCalledWith('_monkeyai/terminal/list', {});
    expect(list.runtimeInstanceId).toBe(RUNTIME);
    expect(list.activeCount).toBe(2);
    expect(list.maxTerminals).toBe(4);
    expect(list.items.map(item => item.terminalId)).toEqual([
      TERMINAL,
      OTHER_TERMINAL,
    ]);
  });

  it('坏条目跳过，不影响其他终端', async () => {
    const { client } = fake({
      runtimeInstanceId: RUNTIME,
      activeCount: 3,
      maxTerminals: 4,
      items: [state(), { terminalId: 'not-a-uuid' }, null, state({ state: 'unknown' })],
    });

    const list = await listTerminals(client);
    expect(list.items).toHaveLength(1);
    expect(list.items[0].terminalId).toBe(TERMINAL);
  });

  it('头部字段缺失抛 invalid_response', async () => {
    const { client } = fake({ items: [] });
    await expect(listTerminals(client)).rejects.toMatchObject({
      code: 'invalid_response',
    });
  });
});

describe('getTerminal', () => {
  it('请求只带 sessionId；空槽位保留 slotRevision 供 open 使用', async () => {
    const { client, request } = fake(emptyState());
    const terminal = await getTerminal(client, { sessionId: SESSION });
    expect(terminal).toMatchObject({ state: 'empty', slotRevision: 0 });
    expect(request).toHaveBeenCalledWith('_monkeyai/terminal/get', {
      sessionId: SESSION,
    });
  });

  it('服务端返回 null 时也是 null', async () => {
    const { client } = fake(null);
    await expect(getTerminal(client, { sessionId: SESSION })).resolves.toBeNull();
  });

  it('返回完整状态时逐字段解出终端', async () => {
    const { client } = fake(state({ shell: '/bin/zsh', exitCode: 0 }));
    const terminal = await getTerminal(client, { sessionId: SESSION });
    expect(terminal).toMatchObject({
      terminalId: TERMINAL,
      state: 'running',
      cols: 80,
      rows: 24,
      shell: '/bin/zsh',
    });
  });

  it('缺少 sessionId 不发请求', async () => {
    const { client, request } = fake(state());
    await expect(getTerminal(client, { sessionId: '' })).rejects.toMatchObject({
      code: 'invalid_request',
    });
    expect(request).not.toHaveBeenCalled();
  });

  it('sessionId 不匹配或形状不对抛 invalid_response', async () => {
    const { client } = fake(state({ sessionId: 'another-session' }));
    await expect(
      getTerminal(client, { sessionId: SESSION }),
    ).rejects.toBeInstanceOf(ApiError);
  });
});

describe('openTerminal', () => {
  const params = {
    sessionId: SESSION,
    runtimeInstanceId: RUNTIME,
    terminalId: TERMINAL,
    expectedRevision: 3,
    cols: 120,
    rows: 40,
  };

  it('请求带齐六个字段，响应解出终端状态', async () => {
    const { client, request } = fake(state({ slotRevision: 4 }));
    const terminal = await openTerminal(client, params);
    expect(request).toHaveBeenCalledWith('_monkeyai/terminal/open', params);
    expect(terminal.slotRevision).toBe(4);
    expect(terminal.terminalId).toBe(TERMINAL);
  });

  it('尺寸越界属于本端参数错误，不发请求', async () => {
    const { client, request } = fake(state());
    await expect(
      openTerminal(client, { ...params, cols: 501 }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(
      openTerminal(client, { ...params, rows: 0 }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
    expect(request).not.toHaveBeenCalled();
  });

  it('terminalId 不是 UUID 时拒绝', async () => {
    const { client } = fake(state());
    await expect(
      openTerminal(client, { ...params, terminalId: 'abc' }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
  });

  it('响应里的 terminalId 不一致抛 invalid_response', async () => {
    const { client } = fake(state({ terminalId: OTHER_TERMINAL }));
    await expect(openTerminal(client, params)).rejects.toMatchObject({
      code: 'invalid_response',
    });
  });
});

describe('closeTerminal', () => {
  it('只提交三段身份，不夹带尺寸', async () => {
    const { client, request } = fake(state({ state: 'closing' }));
    const terminal = await closeTerminal(client, {
      sessionId: SESSION,
      runtimeInstanceId: RUNTIME,
      terminalId: TERMINAL,
    });
    expect(request).toHaveBeenCalledWith('_monkeyai/terminal/close', {
      sessionId: SESSION,
      runtimeInstanceId: RUNTIME,
      terminalId: TERMINAL,
    });
    expect(terminal.state).toBe('closing');
  });

  it('runtime 不是 UUID 时拒绝', async () => {
    const { client } = fake(state());
    await expect(
      closeTerminal(client, {
        sessionId: SESSION,
        runtimeInstanceId: 'runtime',
        terminalId: TERMINAL,
      }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
  });
});

describe('能力与状态校验', () => {
  it('合法能力声明通过', () => {
    expect(parseTerminalCapabilities(capabilities())).toEqual({
      version: 1,
      profile: TERMINAL_PROFILE,
      runtimeInstanceId: RUNTIME,
      maxTerminals: 4,
      maxAttachmentsPerTerminal: 2,
      maxInputBytes: 16 * 1024,
    });
  });

  it('字段缺失 / 版本不对 / 上限越界都返回 null', () => {
    expect(parseTerminalCapabilities(undefined)).toBeNull();
    expect(parseTerminalCapabilities({})).toBeNull();
    expect(
      parseTerminalCapabilities({ ...capabilities(), version: 2 }),
    ).toBeNull();
    expect(
      parseTerminalCapabilities({ ...capabilities(), profile: 'xterm' }),
    ).toBeNull();
    expect(
      parseTerminalCapabilities({ ...capabilities(), maxTerminals: 9 }),
    ).toBeNull();
    expect(
      parseTerminalCapabilities({ ...capabilities(), maxInputBytes: 0 }),
    ).toBeNull();
  });

  it('从 initialize 的 _meta 中取终端能力', () => {
    expect(terminalCapability({ terminal: capabilities() })).not.toBeNull();
    expect(terminalCapability({})).toBeNull();
    expect(terminalCapability(null)).toBeNull();
  });

  it('empty 状态允许没有 terminalId，其他状态不允许', () => {
    expect(parseTerminalState(emptyState())).toMatchObject({ state: 'empty' });
    expect(parseTerminalState(state({ terminalId: undefined }))).toBeNull();
    expect(parseTerminalState(state({ cols: 1 }))).toBeNull();
    expect(
      parseTerminalState(state({ firstSeq: 5, lastSeq: 1 })),
    ).toBeNull();
  });

  it('hasTerminal 不把 empty 当成正在运行的终端', () => {
    const empty = parseTerminalState(emptyState());
    const running = parseTerminalState(state());
    expect(hasTerminal(empty)).toBe(false);
    expect(hasTerminal(null)).toBe(false);
    expect(hasTerminal(running)).toBe(true);
  });

  it('controller 结构不对时整条状态失效', () => {
    expect(
      parseTerminalState(
        state({ controller: { attachmentId: ATTACHMENT, name: '手机' } }),
      ),
    ).toMatchObject({
      controller: { attachmentId: ATTACHMENT, name: '手机' },
    });
    expect(
      parseTerminalState(state({ controller: { attachmentId: 'x', name: '手机' } })),
    ).toBeNull();
  });
});

describe('describeTerminalError', () => {
  it('已知错误码给中文，未知错误保留原文', () => {
    expect(
      describeTerminalError(new ApiError('terminal_limit_reached', 0, 'x')),
    ).toContain('上限');
    expect(describeTerminalError(new Error('自定义失败'))).toBe('自定义失败');
    expect(describeTerminalError(null)).toBe('终端操作失败');
  });

  it('ACP 错误按 error.data.reason 映射，而不是显示 Invalid params', () => {
    const rpc = Object.assign(new Error('Invalid params'), {
      code: -32602,
      data: { reason: 'terminal_stale_instance' },
    });
    expect(describeTerminalError(rpc)).toContain('重新打开终端');
  });
});
