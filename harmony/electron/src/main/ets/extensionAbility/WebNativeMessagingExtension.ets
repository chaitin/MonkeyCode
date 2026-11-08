/**
 * [INPUT]: 依赖浏览器经 connectNative 传入的 pipe，以及主进程写在沙箱里的 bridge.json
 * [OUTPUT]: 把扩展帧转到主进程的 HarmonyBrowserBridge，并把回包写回浏览器
 * [POS]: 鸿蒙外部浏览器的接入点。浏览器不执行 BrowserHost，只拉起这个 Ability
 * [PROTOCOL]: 变更时更新此头部，然后检查 harmony/docs/guidelines.md
 */
import { WebNativeMessagingExtensionAbility, ConnectionInfo } from '@kit.ArkWeb';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { fileIo } from '@kit.CoreFileKit';
import { socket } from '@kit.NetworkKit';
import { util } from '@kit.ArkTS';

const TAG = 'MonkeyAINativeMsg';
const DOMAIN = 0x0000;
const FRAME_LIMIT = 256 * 1024;
const BRIDGE_FILE = '/data/storage/el2/base/files/browser-host/bridge.json';
const SOCKET_FILE = '/data/storage/el2/base/files/browser-host/control.sock';

interface BridgeInfo {
  socket: string;
  token: string;
  origin: string;
}

function leLength(value: Uint8Array): number {
  return value[0] | (value[1] << 8) | (value[2] << 16) | (value[3] << 24);
}

function leHeader(length: number): Uint8Array {
  return new Uint8Array([length & 0xff, (length >> 8) & 0xff, (length >> 16) & 0xff, (length >> 24) & 0xff]);
}

async function writeExact(fd: number, data: Uint8Array): Promise<void> {
  let offset = 0;
  while (offset < data.length) {
    const slice = data.subarray(offset);
    const written = await fileIo.write(fd, slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength));
    if (written <= 0) throw new Error('pipe_write_failed');
    offset += written;
  }
}

async function readExact(fd: number, length: number): Promise<Uint8Array | null> {
  const out = new Uint8Array(length);
  let offset = 0;
  while (offset < length) {
    const buf = new ArrayBuffer(length - offset);
    const n = await fileIo.read(fd, buf);
    if (n <= 0) return null;
    out.set(new Uint8Array(buf).subarray(0, n), offset);
    offset += n;
  }
  return out;
}

async function readFrame(fd: number): Promise<Uint8Array | null> {
  const header = await readExact(fd, 4);
  if (!header) return null;
  const length = leLength(header);
  if (length <= 0 || length > FRAME_LIMIT) throw new Error('invalid_bridge_message');
  const body = await readExact(fd, length);
  if (!body) return null;
  const frame = new Uint8Array(4 + length);
  frame.set(header, 0);
  frame.set(body, 4);
  return frame;
}

function readBridge(filesDir: string): BridgeInfo | null {
  const paths = [filesDir + '/browser-host/bridge.json', BRIDGE_FILE];
  for (let i = 0; i < paths.length; i++) {
    try {
      const parsed = JSON.parse(fileIo.readTextSync(paths[i])) as BridgeInfo;
      if (parsed.socket && parsed.token && parsed.origin) return parsed;
    } catch (_error) {
      hilog.info(DOMAIN, TAG, 'bridge.json not ready: %{public}s', paths[i]);
    }
  }
  return null;
}

class PipeSession {
  private closed = false;
  private client: socket.LocalSocket | null = null;
  private pending: Promise<void> = Promise.resolve();
  private inbound = new Uint8Array(0);
  private readonly ability: WebNativeMessagingExtension;
  private readonly info: ConnectionInfo;

  constructor(ability: WebNativeMessagingExtension, info: ConnectionInfo) {
    this.ability = ability;
    this.info = info;
  }

  async start(): Promise<void> {
    const bridge = await this.waitBridge();
    if (!bridge || this.info.extensionOrigin !== bridge.origin) {
      hilog.error(DOMAIN, TAG, 'reject origin %{public}s', this.info.extensionOrigin);
      await this.ability.drop(this.info.connectionId);
      return;
    }
    const client = socket.constructLocalSocketInstance();
    this.client = client;
    client.on('message', (value: socket.LocalSocketMessageInfo) => this.onSocket(value));
    client.on('close', () => { void this.ability.drop(this.info.connectionId); });
    try {
      const address = await this.connectSocket(client, bridge.socket);
      hilog.info(DOMAIN, TAG, 'socket connected: %{public}s', address);
      await this.send(this.hello(bridge));
      void this.pump();
    } catch (error) {
      hilog.error(DOMAIN, TAG, 'socket connect failed path=%{public}s error=%{public}s', bridge.socket, JSON.stringify(error));
      await this.ability.drop(this.info.connectionId);
    }
  }

  private async connectSocket(client: socket.LocalSocket, recorded: string): Promise<string> {
    const candidates: string[] = recorded === SOCKET_FILE ? [SOCKET_FILE] : [recorded, SOCKET_FILE];
    for (let i = 0; i < candidates.length; i++) {
      try {
        await client.connect({ address: { address: candidates[i] }, timeout: 5000 });
        return candidates[i];
      } catch (error) {
        hilog.error(DOMAIN, TAG, 'socket candidate failed: %{public}s %{public}s', candidates[i], JSON.stringify(error));
      }
    }
    throw new Error('socket_missing');
  }

  private async waitBridge(): Promise<BridgeInfo | null> {
    for (let i = 0; i < 40; i++) {
      const found = readBridge(this.ability.context.filesDir);
      if (found) return found;
      await new Promise<void>(resolve => setTimeout(resolve, 200));
    }
    return null;
  }

  private hello(bridge: BridgeInfo): Uint8Array {
    const text = JSON.stringify({ type: 'hello', token: bridge.token, origin: bridge.origin });
    const bytes = new util.TextEncoder('utf-8').encodeInto(text);
    const frame = new Uint8Array(4 + bytes.length);
    frame.set(leHeader(bytes.length), 0);
    frame.set(bytes, 4);
    return frame;
  }

  private send(frame: Uint8Array): Promise<void> {
    const client = this.client;
    if (!client || this.closed) return Promise.resolve();
    const next = this.pending.then(() => client.send({ data: frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.byteLength) }))
      .then(() => {})
      .catch(() => { void this.ability.drop(this.info.connectionId); });
    this.pending = next;
    return next;
  }

  private onSocket(value: socket.LocalSocketMessageInfo): void {
    const chunk = new Uint8Array(value.message).subarray(0, value.size);
    const merged = new Uint8Array(this.inbound.length + chunk.length);
    merged.set(this.inbound, 0);
    merged.set(chunk, this.inbound.length);
    this.inbound = merged;
    while (this.inbound.length >= 4) {
      const length = leLength(this.inbound);
      if (length <= 0 || length > FRAME_LIMIT) {
        void this.ability.drop(this.info.connectionId);
        return;
      }
      if (this.inbound.length < length + 4) return;
      const frame = this.inbound.subarray(0, length + 4);
      this.inbound = this.inbound.subarray(length + 4);
      void writeExact(this.info.fdWrite, frame).catch(() => {
        void this.ability.drop(this.info.connectionId);
      });
    }
  }

  private async pump(): Promise<void> {
    try {
      while (!this.closed) {
        const frame = await readFrame(this.info.fdRead);
        if (!frame) break;
        await this.send(frame);
      }
    } catch (error) {
      hilog.error(DOMAIN, TAG, 'pipe read failed: %{public}s', JSON.stringify(error));
    }
    await this.ability.drop(this.info.connectionId);
  }

  close(): void {
    this.closed = true;
    try { this.client?.off('message'); this.client?.off('close'); void this.client?.close(); } catch (_error) { /* 已关闭 */ }
    this.client = null;
  }
}

export default class WebNativeMessagingExtension extends WebNativeMessagingExtensionAbility {
  private sessions = new Map<number, PipeSession>();

  onConnectNative(info: ConnectionInfo): void {
    hilog.info(DOMAIN, TAG, 'onConnectNative id=%{public}d caller=%{public}s origin=%{public}s', info.connectionId, info.bundleName, info.extensionOrigin);
    const session = new PipeSession(this, info);
    this.sessions.set(info.connectionId, session);
    void session.start();
  }

  onDisconnectNative(info: ConnectionInfo): void {
    hilog.info(DOMAIN, TAG, 'onDisconnectNative id=%{public}d', info.connectionId);
    this.sessions.get(info.connectionId)?.close();
    this.sessions.delete(info.connectionId);
  }

  onDestroy(): void {
    this.sessions.forEach(session => session.close());
    this.sessions.clear();
  }

  async drop(connectionId: number): Promise<void> {
    const session = this.sessions.get(connectionId);
    if (!session) return;
    this.sessions.delete(connectionId);
    session.close();
    try { await this.context.stopNativeConnection(connectionId); } catch (_error) { /* 浏览器已经断开 */ }
  }
}
