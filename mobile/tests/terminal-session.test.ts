/**
 * [INPUT]: 依赖 terminal/session 的 TerminalSession、编解码与帧校验，用假 WebSocket 代替网络。
 * [OUTPUT]: 覆盖 attach → attached → output → exit、UTF-8 跨帧、stripAnsi、afterSeq 续传与输入。
 * [POS]: 终端数据面回归；不连真实设备、不依赖 xterm。
 * [PROTOCOL]: 输出与输入都是 base64 字节流；seq 必须连续，重连带 reattach=1。
 */

import {
  TERMINAL_SUBPROTOCOL,
  TERMINAL_TOKEN_SUBPROTOCOL_PREFIX,
  TerminalSession,
  buildTerminalUrl,
  decodeBase64,
  encodeBase64,
  encodeUtf8,
  terminalProtocols,
  type TerminalClientAttachFrame,
  type TerminalClientFrame,
  type TerminalClientInputFrame,
  type TerminalExitInfo,
} from '../src/terminal/session';
import {
  bufferText,
  createTerminalBuffer,
  pushTerminalOutput,
  stripAnsi,
} from '../src/terminal/ansi';

const RUNTIME = '82bd4951-1fee-4689-aed4-6e57de26567a';
const SESSION = '8536ba0b-9f69-424d-a62f-0289b1ae4bf7';
const TERMINAL = '0d4c7b8e-2f3a-4b5c-8d9e-1a2b3c4d5e6f';
const ATTACHMENT = '2f6e9d0a-4b5c-4d6e-8f70-3c4d5e6f7081';
const HTTP_BASE = 'https://relay.example.com/api/v1/endpoints/x/proxy/';
const TICKET = 't'.repeat(32);

type Listener = (event: unknown) => void;

/** 只实现 TerminalSession 用到的那部分 WebSocket。 */
class FakeSocket {
  static created: FakeSocket[] = [];

  readyState = 0;
  readonly sent: string[] = [];
  private readonly listeners = new Map<string, Listener[]>();

  constructor(
    readonly url: string,
    readonly protocols: string[],
  ) {
    FakeSocket.created.push(this);
  }

  addEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  send(data: string): void {
    if (this.readyState !== 1) throw new Error('socket not open');
    this.sent.push(data);
  }

  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.fire('close', { code: 1000 });
  }

  open(): void {
    this.readyState = 1;
    this.fire('open', {});
  }

  message(frame: unknown): void {
    this.fire('message', { data: JSON.stringify(frame) });
  }

  frames(): TerminalClientFrame[] {
    return this.sent.map(item => JSON.parse(item) as TerminalClientFrame);
  }

  private fire(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

function terminalState(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    runtimeInstanceId: RUNTIME,
    sessionId: SESSION,
    slotRevision: 1,
    state: 'running',
    deleting: false,
    terminalId: TERMINAL,
    cols: 100,
    rows: 30,
    initialSize: { cols: 80, rows: 24 },
    firstSeq: 1,
    lastSeq: 0,
    controlGeneration: 1,
    controller: { attachmentId: ATTACHMENT, name: '手机' },
    ...overrides,
  };
}

function attachedFrame(
  attach: TerminalClientAttachFrame,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    ...terminalState(),
    type: 'attached',
    attachmentId: ATTACHMENT,
    viewId: attach.viewId,
    viewGeneration: attach.viewGeneration,
    replayTo: 0,
    ...overrides,
  };
}

function makeSession(): {
  session: TerminalSession;
  outputs: string[];
  exits: TerminalExitInfo[];
} {
  const session = new TerminalSession({
    httpBase: HTTP_BASE,
    ticket: TICKET,
    sessionId: SESSION,
    runtimeInstanceId: RUNTIME,
    terminalId: TERMINAL,
    autoReconnect: false,
    createSocket: (url, protocols) => {
      return new FakeSocket(url, protocols) as unknown as WebSocket;
    },
  });
  const outputs: string[] = [];
  const exits: TerminalExitInfo[] = [];
  session.on('output', data => outputs.push(data));
  session.on('exit', payload => exits.push(payload));
  return { session, outputs, exits };
}

/** 走到 replay_end，返回第一条 attach 帧。 */
async function connect(
  session: TerminalSession,
): Promise<{ socket: FakeSocket; attach: TerminalClientAttachFrame }> {
  const promise = session.connect('control-if-free');
  const socket = FakeSocket.created[FakeSocket.created.length - 1];
  socket.open();
  const attach = socket.frames()[0] as TerminalClientAttachFrame;
  socket.message(attachedFrame(attach));
  socket.message({ type: 'replay_end', seq: 0 });
  await promise;
  return { socket, attach };
}

beforeEach(() => {
  FakeSocket.created = [];
});

describe('地址与子协议', () => {
  it('保留路径前缀，按 reattach 加查询串', () => {
    expect(buildTerminalUrl(HTTP_BASE)).toBe(
      'wss://relay.example.com/api/v1/endpoints/x/proxy/terminal',
    );
    expect(buildTerminalUrl(HTTP_BASE, true)).toBe(
      'wss://relay.example.com/api/v1/endpoints/x/proxy/terminal?reattach=1',
    );
    expect(buildTerminalUrl('http://127.0.0.1:8080/')).toBe(
      'ws://127.0.0.1:8080/terminal',
    );
  });

  it('票据只通过子协议传递', () => {
    expect(terminalProtocols(TICKET)).toEqual([
      TERMINAL_SUBPROTOCOL,
      `${TERMINAL_TOKEN_SUBPROTOCOL_PREFIX}${TICKET}`,
    ]);
  });
});

describe('attach 与帧推进', () => {
  it('attach 带身份、viewId 与 afterSeq=0，attached + replay_end 后进入 ready', async () => {
    const { session } = makeSession();
    const { socket, attach } = await connect(session);

    expect(socket.url).toBe(
      'wss://relay.example.com/api/v1/endpoints/x/proxy/terminal',
    );
    expect(socket.protocols).toEqual(terminalProtocols(TICKET));
    expect(attach).toMatchObject({
      type: 'attach',
      sessionId: SESSION,
      runtimeInstanceId: RUNTIME,
      terminalId: TERMINAL,
      afterSeq: 0,
      viewGeneration: 1,
      mode: 'control-if-free',
    });
    expect(attach.viewId).toMatch(/^[0-9a-f-]{36}$/);
    expect(session.snapshot.phase).toBe('ready');
    expect(session.snapshot.cols).toBe(100);
    expect(session.snapshot.rows).toBe(30);
    expect(session.canInput).toBe(true);
  });

  it('output 解码后按顺序发出，并逐帧 ack', async () => {
    const { session, outputs } = makeSession();
    const { socket } = await connect(session);

    socket.message({
      type: 'output',
      seq: 1,
      data: encodeBase64(encodeUtf8('hello\r\n')),
    });
    expect(outputs).toEqual(['hello\r\n']);
    expect(socket.frames().filter(frame => frame.type === 'ack')).toEqual([
      { type: 'ack', seq: 0 },
      { type: 'ack', seq: 1 },
    ]);

    socket.message({
      type: 'output',
      seq: 2,
      data: encodeBase64(encodeUtf8('world\n')),
    });
    expect(outputs.join('')).toBe('hello\r\nworld\n');
    expect(socket.frames().filter(frame => frame.type === 'ack')).toEqual([
      { type: 'ack', seq: 0 },
      { type: 'ack', seq: 1 },
      { type: 'ack', seq: 2 },
    ]);
  });

  it('UTF-8 字符跨帧拆分时不会出现替换字符', async () => {
    const { session, outputs } = makeSession();
    const { socket } = await connect(session);
    const bytes = encodeUtf8('中文🙂');
    // 「中」占 3 字节，从中间切开；emoji 也拆成两帧
    socket.message({
      type: 'output',
      seq: 1,
      data: encodeBase64(bytes.slice(0, 2)),
    });
    socket.message({
      type: 'output',
      seq: 2,
      data: encodeBase64(bytes.slice(2, 5)),
    });
    socket.message({
      type: 'output',
      seq: 3,
      data: encodeBase64(bytes.slice(5)),
    });
    expect(outputs.join('')).toBe('中文🙂');
  });

  it('exit 帧给出退出码并禁止继续输入', async () => {
    const { session, exits } = makeSession();
    const { socket } = await connect(session);

    socket.message({ type: 'exit', seq: 1, exitCode: 0 });
    expect(exits).toEqual([
      { exitCode: 0, reason: undefined, outputTruncated: false },
    ]);
    expect(session.canInput).toBe(false);
    expect(() => session.send('ls\n')).toThrow('terminal_control_changed');
  });

  it('seq 跳号时断开并且不再重连', async () => {
    const { session } = makeSession();
    const { socket } = await connect(session);

    socket.message({
      type: 'output',
      seq: 5,
      data: encodeBase64(encodeUtf8('x')),
    });
    expect(session.snapshot.phase).toBe('offline');
    expect(session.snapshot.lastError).toBe('terminal_invalid_sequence');
    expect(FakeSocket.created).toHaveLength(1);
  });

  it('心跳原样回 nonce', async () => {
    const { session } = makeSession();
    const { socket } = await connect(session);
    const nonce = '3a7f0b1c-5d6e-4f70-8a91-4d5e6f708192';

    socket.message({ type: 'heartbeat', nonce });
    expect(socket.frames()).toContainEqual({ type: 'heartbeat', nonce });
  });
});

describe('断线续传', () => {
  it('重连带 reattach=1，afterSeq 用最后收到的 seq，viewGeneration 递增', async () => {
    const { session, outputs } = makeSession();
    const first = await connect(session);
    first.socket.message({
      type: 'output',
      seq: 1,
      data: encodeBase64(encodeUtf8('before\n')),
    });
    expect(outputs.join('')).toBe('before\n');

    first.socket.close();
    expect(session.snapshot.phase).toBe('offline');

    const promise = session.connect('control-if-free');
    const second = FakeSocket.created[1];
    expect(second.url).toBe(
      'wss://relay.example.com/api/v1/endpoints/x/proxy/terminal?reattach=1',
    );
    second.open();
    const attach = second.frames()[0] as TerminalClientAttachFrame;
    expect(attach.afterSeq).toBe(1);
    expect(attach.viewId).toBe(first.attach.viewId);
    expect(attach.viewGeneration).toBe(2);

    second.message(
      attachedFrame(attach, { lastSeq: 1, replayTo: 1 }),
    );
    second.message({ type: 'replay_end', seq: 1 });
    await promise;
    expect(session.snapshot.phase).toBe('ready');
  });
});

describe('输入', () => {
  it('send 把文本编码成 base64，换行原样提交', async () => {
    const { session } = makeSession();
    const { socket } = await connect(session);

    session.send('ls -la\n');
    const input = socket
      .frames()
      .find(frame => frame.type === 'input') as TerminalClientInputFrame;
    expect(input.type).toBe('input');
    expect(input.inputSeq).toBe(1);
    expect(input.controlGeneration).toBe(1);
    expect(decodeBase64(input.data)).toEqual(encodeUtf8('ls -la\n'));

    // 未收到 input_ack 前不会再发下一块
    session.send('pwd\n');
    expect(
      socket.frames().filter(frame => frame.type === 'input'),
    ).toHaveLength(1);

    socket.message({ type: 'input_ack', inputSeq: 1, writtenBytes: 7 });
    const inputs = socket.frames().filter(
      frame => frame.type === 'input',
    ) as TerminalClientInputFrame[];
    expect(inputs).toHaveLength(2);
    expect(inputs[1].inputSeq).toBe(2);
  });

  it('resize 越界抛错；合法尺寸随 controlGeneration 发出', async () => {
    const { session } = makeSession();
    const { socket } = await connect(session);

    expect(() => session.resize(1, 24)).toThrow('终端尺寸不合法');
    session.resize(120, 40);
    expect(socket.frames()).toContainEqual({
      type: 'resize',
      controlGeneration: 1,
      cols: 120,
      rows: 40,
    });
    expect(session.snapshot.cols).toBe(120);
    expect(session.snapshot.rows).toBe(40);
  });
});

describe('stripAnsi 与回滚缓冲', () => {
  it('剥离颜色、光标、OSC 标题与控制字符', () => {
    expect(stripAnsi('\x1b[31mred\x1b[0m plain')).toBe('red plain');
    expect(stripAnsi('\x1b[2K\x1b[1;1H> ')).toBe('> ');
    expect(stripAnsi('\x1b]0;标题\x07输出')).toBe('输出');
    expect(stripAnsi('a\x08b')).toBe('ab');
    expect(stripAnsi('保留\t制表')).toBe('保留\t制表');
  });

  it('保留半行，回车覆盖只留最后一次，并按上限回滚', () => {
    let buffer = createTerminalBuffer();
    buffer = pushTerminalOutput(buffer, 'progress 10%\rprogress 20%', 10);
    expect(buffer.lines).toEqual([]);
    expect(bufferText(buffer)).toBe('progress 20%');

    buffer = pushTerminalOutput(buffer, '\n', 10);
    expect(buffer.lines).toEqual(['progress 20%']);

    buffer = pushTerminalOutput(buffer, 'a\nb\nc\n', 2);
    expect(buffer.lines).toEqual(['b', 'c']);
    expect(bufferText(buffer)).toBe('b\nc');
  });

  it('PTY 的 CRLF 换行不能把整行内容吞掉', () => {
    let buffer = createTerminalBuffer();
    buffer = pushTerminalOutput(buffer, '$ ls\r\nfile.txt\r\n$ ', 10);
    expect(buffer.lines).toEqual(['$ ls', 'file.txt']);
    expect(bufferText(buffer)).toBe('$ ls\nfile.txt\n$ ');
  });
});
