/**
 * [INPUT]: 依赖 WorkspaceScreen 的终端页签、store/sessions 的注入点与假 WebSocket。
 * [OUTPUT]: 覆盖终端页签渲染、能力缺失态、空态与「打开终端」请求形状。
 * [POS]: 终端界面的交互回归；不连真实设备、不打开真实 WebSocket。
 * [PROTOCOL]: 打开终端前先 terminal/get 读槽位版本，open 带 terminalId / expectedRevision。
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';

import type { AcpClient, SessionService } from '../src/services';
import WorkspaceScreen from '../src/screens/WorkspaceScreen';
import { ModelService } from '../src/session/models';
import { SessionWriter } from '../src/session/writer';
import {
  resetSessionsForTests,
  setSessionRuntimeDeps,
} from '../src/store/sessions';

// 工作区页自己算安全区（整屏页面没有 AppHeader）
jest.mock('react-native-safe-area-context', () =>
  require('react-native-safe-area-context/jest/mock').default,
);
jest.mock('../src/store/devices', () => ({
  deviceService: {
    list: jest.fn(async () => []),
    release: jest.fn(),
    ticket: jest.fn(async () => ({
      httpBase: 'https://relay.example.com/api/v1/endpoints/x/proxy/',
      ticket: 't'.repeat(32),
    })),
  },
}));

const MACHINE = '82bd4951-1fee-4689-aed4-6e57de26567a';
const SESSION = '8536ba0b-9f69-424d-a62f-0289b1ae4bf7';
const TERMINAL = '0d4c7b8e-2f3a-4b5c-8d9e-1a2b3c4d5e6f';
const CWD = '/data/dev/demo-app';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const CAPABILITIES = {
  version: 1,
  profile: 'xterm6-unicode15-v2',
  runtimeInstanceId: MACHINE,
  maxTerminals: 4,
  maxAttachmentsPerTerminal: 2,
  maxInputBytes: 16 * 1024,
};

function emptyState(): Record<string, unknown> {
  return {
    runtimeInstanceId: MACHINE,
    sessionId: SESSION,
    slotRevision: 3,
    state: 'empty',
    deleting: false,
    firstSeq: 1,
    lastSeq: 0,
    controlGeneration: 0,
  };
}

function runningState(): Record<string, unknown> {
  return {
    runtimeInstanceId: MACHINE,
    sessionId: SESSION,
    slotRevision: 4,
    state: 'running',
    deleting: false,
    terminalId: TERMINAL,
    title: '终端 1',
    shell: '/bin/zsh',
    cols: 80,
    rows: 24,
    initialSize: { cols: 80, rows: 24 },
    firstSeq: 1,
    lastSeq: 0,
    controlGeneration: 0,
  };
}

type Handler = (params: Record<string, unknown>) => unknown;

interface Fixture {
  terminal?: Record<string, unknown>;
  get?: unknown | Handler;
  open?: unknown | Handler;
  close?: unknown | Handler;
}

function resolve(source: unknown | Handler, params: Record<string, unknown>): unknown {
  const value = typeof source === 'function' ? (source as Handler)(params) : source;
  if (value instanceof Error) throw value;
  return value;
}

let client: AcpClient;

function fakeClient(fixture: Fixture): AcpClient {
  return {
    connect: jest.fn(async () => undefined),
    disconnect: jest.fn(async () => undefined),
    phase: () => 'ready',
    reason: () => undefined,
    state: () => ({ machineId: MACHINE, phase: 'ready' }),
    capabilities: () => (fixture.terminal ? { terminal: fixture.terminal } : {}),
    request: jest.fn(async (method: string, params: unknown) => {
      const args = (params ?? {}) as Record<string, unknown>;
      switch (method) {
        case '_monkeyai/workspace/list':
          return { path: '', entries: [], nextOffset: 0 };
        case '_monkeyai/workspace/changes':
          return { git: false, files: [] };
        case '_monkeyai/terminal/get':
          return resolve(fixture.get, args);
        case '_monkeyai/terminal/open':
          return resolve(fixture.open, args);
        case '_monkeyai/terminal/close':
          return resolve(fixture.close, args);
        default:
          throw new Error(`未预期的方法 ${method}`);
      }
    }) as unknown as AcpClient['request'],
    on: () => () => undefined,
    onServerRequest: () => () => undefined,
    respond: () => undefined,
    cancelServerRequest: () => undefined,
  };
}

function stubService(): SessionService {
  return {
    list: jest.fn(async () => []),
    load: jest.fn(async () => ({ currentModeId: 'auto', availableModes: [] })),
    setMode: jest.fn(async () => 'auto'),
    history: jest.fn(async () => ({
      messages: [],
      toolCalls: {},
      olderCursor: null,
      newerCursor: null,
      eventSeq: 0,
    })),
    older: jest.fn(async () => ({
      messages: [],
      toolCalls: {},
      olderCursor: null,
    })),
    newer: jest.fn(async () => ({
      messages: [],
      toolCalls: {},
      newerCursor: null,
    })),
  };
}

/** 终端页签一旦打开终端就会建 WebSocket；测试里只记录，不真的连网。 */
class FakeSocket {
  static created: FakeSocket[] = [];
  readyState = 0;
  readonly sent: string[] = [];
  constructor(
    readonly url: string,
    readonly protocols: string[],
  ) {
    FakeSocket.created.push(this);
  }
  addEventListener(): void {}
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.readyState = 3;
  }
}

const originalWebSocket = (global as unknown as { WebSocket?: unknown }).WebSocket;

function install(fixture: Fixture): AcpClient {
  client = fakeClient(fixture);
  setSessionRuntimeDeps({
    createClient: () => client,
    createService: () => stubService(),
    createWriter: () => new SessionWriter({ client }),
    createModels: () => new ModelService({ client }),
  });
  return client;
}

let tree: ReactTestRenderer.ReactTestRenderer | null = null;

async function flush(): Promise<void> {
  for (let index = 0; index < 20; index += 1) await Promise.resolve();
}

async function render(): Promise<ReactTestRenderer.ReactTestRenderer> {
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <WorkspaceScreen
        machineId={MACHINE}
        sessionId={SESSION}
        cwd={CWD}
        onBack={jest.fn()}
      />,
    );
    await flush();
  });
  return tree as ReactTestRenderer.ReactTestRenderer;
}

function clickable(
  rendered: ReactTestRenderer.ReactTestRenderer,
  testID: string,
): ReactTestRenderer.ReactTestInstance {
  const node = rendered.root.findAll(
    candidate =>
      candidate.props.testID === testID &&
      typeof candidate.props.onPress === 'function',
  )[0];
  if (!node) throw new Error(`找不到可点击节点 ${testID}`);
  return node;
}

async function tap(
  rendered: ReactTestRenderer.ReactTestRenderer,
  testID: string,
): Promise<void> {
  await ReactTestRenderer.act(async () => {
    clickable(rendered, testID).props.onPress();
    await flush();
  });
}

function flatten(value: unknown, out: string[]): void {
  if (typeof value === 'string') {
    out.push(value);
    return;
  }
  if (typeof value === 'number') {
    out.push(String(value));
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) flatten(item, out);
  }
}

function texts(rendered: ReactTestRenderer.ReactTestRenderer): string[] {
  const out: string[] = [];
  for (const node of rendered.root.findAllByType('Text' as never)) {
    flatten(node.props.children, out);
  }
  return out;
}

function has(
  rendered: ReactTestRenderer.ReactTestRenderer,
  testID: string,
): boolean {
  return rendered.root.findAll(node => node.props.testID === testID).length > 0;
}

function calls(method: string): Array<Record<string, unknown>> {
  return (client.request as jest.Mock).mock.calls
    .filter(([name]) => name === method)
    .map(([, params]) => params as Record<string, unknown>);
}

beforeEach(() => {
  resetSessionsForTests();
  jest.clearAllMocks();
  FakeSocket.created = [];
  (global as unknown as { WebSocket?: unknown }).WebSocket = FakeSocket;
});

afterEach(() => {
  if (tree) {
    ReactTestRenderer.act(() => {
      tree?.unmount();
    });
    tree = null;
  }
  resetSessionsForTests();
  (global as unknown as { WebSocket?: unknown }).WebSocket = originalWebSocket;
});

describe('终端页签', () => {
  it('没有默认终端时显示空态与「打开终端」', async () => {
    install({ terminal: CAPABILITIES, get: emptyState() });
    const rendered = await render();
    await tap(rendered, 'workspace-tab-terminal');

    expect(has(rendered, 'workspace-terminal-idle')).toBe(true);
    expect(has(rendered, 'workspace-terminal-open')).toBe(true);
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['这个会话还没有终端']),
    );
    expect(calls('_monkeyai/terminal/get')).toEqual([{ sessionId: SESSION }]);
    // 打开页签不会自动建进程
    expect(calls('_monkeyai/terminal/open')).toHaveLength(0);
    expect(FakeSocket.created).toHaveLength(0);
  });

  it('能力缺失时明确说明，不请求终端状态', async () => {
    install({ get: emptyState() });
    const rendered = await render();
    await tap(rendered, 'workspace-tab-terminal');

    expect(has(rendered, 'workspace-terminal-unsupported')).toBe(true);
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['这台设备没有开启终端能力']),
    );
    expect(has(rendered, 'workspace-terminal-open')).toBe(false);
    expect(calls('_monkeyai/terminal/get')).toHaveLength(0);
  });

  it('点「打开终端」按协议提交尺寸、槽位版本与 UUID terminalId', async () => {
    install({
      terminal: CAPABILITIES,
      get: emptyState(),
      open: (params: Record<string, unknown>) => ({
        ...runningState(),
        sessionId: params.sessionId,
        runtimeInstanceId: params.runtimeInstanceId,
        terminalId: params.terminalId,
      }),
    });
    const rendered = await render();
    await tap(rendered, 'workspace-tab-terminal');
    await tap(rendered, 'workspace-terminal-open');

    const opened = calls('_monkeyai/terminal/open');
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({
      sessionId: SESSION,
      runtimeInstanceId: MACHINE,
      expectedRevision: 3,
      cols: 80,
      rows: 24,
    });
    expect(opened[0].terminalId).toMatch(UUID);

    // 拿到 open 结果后立刻进入终端界面（WS 在测试里停在 connecting）
    expect(has(rendered, 'workspace-terminal-body')).toBe(true);
    expect(FakeSocket.created).toHaveLength(1);
    expect(FakeSocket.created[0].url).toContain('/terminal');
  });
});
