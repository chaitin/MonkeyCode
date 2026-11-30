/**
 * [INPUT]: 依赖构建内嵌 APP_RELEASE_URL、当前登录服务器与共享更新源协议。
 * [OUTPUT]: 按登录服务器解析手机更新根；登录切换丢弃迟到响应，离线缺组件回退 /client-dl/mobile/。
 * [POS]: 手机更新源发现与缓存边界；不直接读账号存储，由 App 在登录态变化时写入服务器地址。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { clientFeed, oemOfflineFeed, type ClientUpdateMode } from '@monkeyai/protocol/client-updates';
import { OEM } from '../oem';
import { APP_RELEASE_URL } from '../build';
import { readClientUpdates, type ClientUpdatesReading } from '../api/client-updates';

const CACHE_MS = 60_000;
let serverUrl: string | null = null;
const custom = Boolean(OEM && OEM.id !== 'default');
export function canDiscoverOfflineFeed(): boolean { return custom && serverUrl !== null; }
let generation = 0;
let cached: { server: string; at: number; value: ClientUpdatesReading } | null = null;

export class UpdateSourceChangedError extends Error {
  constructor() {
    super('update_source_changed');
    this.name = 'UpdateSourceChangedError';
  }
}

/** 由 App 在 restore/onChange 时写入；同一地址重复通知不使缓存失效。 */
export function setUpdateServer(url: string | null): void {
  const next = url?.replace(/\/+$/, '') || null;
  if (next === serverUrl) return;
  serverUrl = next;
  generation++;
  cached = null;
}

async function discover(server: string): Promise<ClientUpdatesReading> {
  if (cached && cached.server === server && Date.now() - cached.at < CACHE_MS) return cached.value;
  const value = await readClientUpdates(server);
  if (value.state !== 'unavailable') cached = { server, at: Date.now(), value };
  return value;
}

export interface ResolvedUpdateSource {
  base: string | null;
  mode: ClientUpdateMode | null;
}

/** 登录服务器存在时以其 branding 为准；没有登录态才使用构建内嵌目录。 */
export async function resolveUpdateSource(): Promise<ResolvedUpdateSource> {
  const server = serverUrl;
  if (!server) return { base: custom ? null : APP_RELEASE_URL || null, mode: null };
  const token = generation;
  const value = custom ? await readClientUpdates(server) : await discover(server);
  if (token !== generation) throw new UpdateSourceChangedError();
  if (custom) return { base: oemOfflineFeed(value, 'mobile', server), mode: value.state === 'valid' ? value.value.mode : null };
  if (value.state === 'invalid') throw new Error(value.message);
  if (value.state === 'valid') {
    return { base: clientFeed(value.value, 'mobile', server), mode: value.value.mode };
  }
  return { base: APP_RELEASE_URL || null, mode: null };
}
