/**
 * [INPUT]: 依赖 AsyncStorage 与 src/types 的会话/消息契约。
 * [OUTPUT]: 按「服务器 + 用户 + 设备」把会话列表与最近对话缓存到本机，
 *           供设备离线时只读查看。
 * [POS]: 离线可读的唯一数据来源；store/sessions 与 store/chat 只在这里落盘。
 * [PROTOCOL]: 缓存只读不写回服务端。所有键的第一个参数是 **scope**，
 *             由 devices.archiveScopeFor(machineId) 算出（`server#user#machine`）——
 *             三者缺一都会串数据，见该函数的注释。
 *             启动预取每个会话最近 30 条；手动加载的完整页保留在本地，不截断游标边界。
 *             同一作用域写入串行化；后台快照通过 savedAt 比较避免覆盖前台更新。
 *             对话正文连同两端游标一起落盘：打开会话时先铺这份内容，
 *             再用 newerCursor 只拉之后的新消息，不必重传首页。
 */

import AsyncStorage from '@react-native-async-storage/async-storage';

import { createLogger } from '../lib/log';
import { logEvent } from '../log';
import type { ChatMessage, SessionSummary, ToolCallDetail } from '../types';
import type { SessionDelivery } from '@monkeyai/protocol';

const log = createLogger('archive');

/** 缓存格式版本。格式变化时改它，旧缓存读不出来会被忽略并覆盖。 */
export const ARCHIVE_VERSION = 2;

const SESSIONS_PREFIX = 'archive.sessions.';
const CHAT_PREFIX = 'archive.chat.';
const INDEX_PREFIX = 'archive.index.';
const sizeKey = (key: string) => 'archive.size.' + key;

// 只扫描本次读写的原始字符串，不分配一份等大的 Uint8Array。长快照分段让出 JS 线程。
async function utf8Bytes(raw: string): Promise<number> {
  let bytes = 0;
  for (let i = 0; i < raw.length; ) {
    const end = Math.min(i + 65536, raw.length);
    while (i < end) {
      const cp = raw.codePointAt(i)!;
      bytes += cp < 128 ? 1 : cp < 2048 ? 2 : cp <= 65535 ? 3 : 4;
      i += cp > 65535 ? 2 : 1;
    }
    if (i < raw.length)
      await new Promise<void>(resolve => setTimeout(resolve, 0));
  }
  return bytes;
}

function measurement(
  raw: string | null | undefined,
): { bytes: number; savedAt: number } | null {
  if (!raw) return null;
  try {
    const m = JSON.parse(raw);
    return Number.isSafeInteger(m?.bytes) &&
      m.bytes >= 0 &&
      Number.isFinite(m.savedAt)
      ? m
      : null;
  } catch {
    return null;
  }
}

/** 会话列表的缓存键。scope 形如 `https://host#userId#machineId`。 */
export function sessionsKey(scope: string): string {
  return `${SESSIONS_PREFIX}${scope}`;
}

/** 对话正文的缓存键。 */
export function chatKey(scope: string, sessionId: string): string {
  return `${CHAT_PREFIX}${scope}.${sessionId}`;
}

/** 该作用域下已缓存对话的会话 id 顺序（最新在前）。 */
export function indexKey(scope: string): string {
  return `${INDEX_PREFIX}${scope}`;
}

interface Envelope<T> {
  version: number;
  savedAt: number;
  data: T;
}

interface ChatArchive {
  messages: ChatMessage[];
  toolCalls: Record<string, ToolCallDetail>;
  /** 交付事实；与实时通知同一份形状，重进会话后仍能显示回执卡片。 */
  deliveries?: SessionDelivery[];
  /** 缓存末尾在服务端的游标；下次打开从这里往后拉增量 */
  newerCursor: string | null;
  /** 更早一页的游标；预渲染后用户能立刻上翻，不必等网络 */
  olderCursor: string | null;
  /**
   * 最近一轮结束的时刻（毫秒）。
   *
   * 标题栏的「已完成于 X 分钟前」需要它。历史消息自带 endedAt 时优先用那个，
   * 这条只是旧记录（没有 endedAt）的兜底——不落盘的话，重进页面时间会重新算。
   */
  completedAt?: number;
}

/** 落盘时一并记下的游标。缺省全为 null，兼容只想来存正文的调用方。 */
export interface ChatCursors {
  newerCursor: string | null;
  olderCursor: string | null;
  /** 交付回执；缺省不写，读回来是 undefined */
  deliveries?: SessionDelivery[];
  /** 最近一轮结束时刻；缺省不写，读回来是 undefined */
  completedAt?: number;
}

/** 读出来的对话正文，附带落盘时间：调用方据此判断增量还值不值得做。 */
export interface ChatArchiveView extends ChatArchive {
  savedAt: number;
}

/** 把会话 id 提到索引最前；每个会话都应有可离线读取的缓存。 */
export function touchIndex(index: string[], sessionId: string): string[] {
  const next = [sessionId, ...index.filter(id => id !== sessionId)];
  return next;
}

const writes = new Map<string, Promise<void>>();
const changeListeners = new Set<(scope: string) => void>();
export function subscribeArchiveChanges(
  listener: (scope: string) => void,
): () => void {
  changeListeners.add(listener);
  return () => {
    changeListeners.delete(listener);
  };
}
function notifyArchiveChange(scope: string) {
  changeListeners.forEach(listener => listener(scope));
}
function enqueue<T>(scope: string, operation: () => Promise<T>): Promise<T> {
  // 账号级清理/手动盘点与设备写入互斥；盘点每读一条即释放队列。
  const lane = scope.slice(0, scope.lastIndexOf('#') + 1) || scope;
  const pending = (writes.get(lane) ?? Promise.resolve())
    .catch(() => undefined)
    .then(operation);
  const tail = pending.then(
    () => {},
    () => {},
  );
  writes.set(lane, tail);
  return pending.finally(() => {
    if (writes.get(lane) === tail) writes.delete(lane);
  });
}

function serialize(scope: string, operation: () => Promise<void>) {
  return enqueue(scope, operation).then(() => notifyArchiveChange(scope));
}

// 先向调用方交付已解析的快照；旧数据的补记留在同一作用域队列内，不能覆盖后来的写入。
function readSnapshot<T>(
  scope: string,
  key: string,
): Promise<Envelope<T> | null> {
  return new Promise((resolve, reject) => {
    enqueue(scope, async () => {
      const sizes = sizeKey(key);
      const values = await AsyncStorage.getMany([key, sizes]);
      const raw = values[key];
      const snapshot = parseEnvelope<T>(raw);
      resolve(snapshot);
      if (
        !raw ||
        !snapshot ||
        measurement(values[sizes])?.savedAt === snapshot.savedAt
      )
        return;
      const bytes = await utf8Bytes(raw);
      await AsyncStorage.setItem(
        sizes,
        JSON.stringify({ bytes, savedAt: snapshot.savedAt }),
      );
      notifyArchiveChange(scope);
    }).catch(reject);
  });
}

function parse<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Envelope<T>;
    if (!parsed || parsed.version !== ARCHIVE_VERSION) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

/** 连信封一起解析；对话正文要用 savedAt 判断缓存新旧。 */
function parseEnvelope<T>(raw: string | null): Envelope<T> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Envelope<T>;
    if (!parsed || parsed.version !== ARCHIVE_VERSION) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function write<T>(
  key: string,
  data: T,
  savedAt = Date.now(),
): Promise<void> {
  const envelope: Envelope<T> = {
    version: ARCHIVE_VERSION,
    savedAt,
    data,
  };
  try {
    const raw = JSON.stringify(envelope);
    const bytes = await utf8Bytes(raw);
    await AsyncStorage.setMany({
      [key]: raw,
      [sizeKey(key)]: JSON.stringify({ bytes, savedAt }),
    });
  } catch (error) {
    // 缓存写失败不影响任何功能，只记一笔：下次还能再写
    log.info('写入缓存失败', { key, error: String(error) });
    logEvent('cache.write.fail', 'warn', {
      scope: 'archive',
      // key 里带账号与设备标识，只留种类
      key_kind: key.split(':')[0],
      error,
    });
  }
}

/** 读回缓存的会话列表；没有或格式不对时返回 null。 */
export async function loadSessions(
  scope: string | null,
): Promise<SessionSummary[] | null> {
  if (!scope) return null;
  try {
    const data = (
      await readSnapshot<SessionSummary[]>(scope, sessionsKey(scope))
    )?.data;
    if (!Array.isArray(data)) return null;
    // 只保留形状完整的条目：旧版本写下的脏数据不该让列表页崩掉
    return data.filter(
      item =>
        item &&
        typeof item.sessionId === 'string' &&
        typeof item.cwd === 'string' &&
        typeof item.updatedAt === 'string',
    );
  } catch {
    return null;
  }
}

/** 存一份会话列表。调用方在拉取成功后 fire-and-forget 即可。 */
export function saveSessions(
  scope: string | null,
  sessions: SessionSummary[],
): Promise<void> {
  if (!scope) return Promise.resolve();
  return serialize(scope, () => write(sessionsKey(scope), sessions));
}

/** 读回某个会话的对话正文；没有时返回 null。 */
export async function loadChat(
  scope: string | null,
  sessionId: string,
): Promise<ChatArchiveView | null> {
  if (!scope || !sessionId) return null;
  try {
    const envelope = await readSnapshot<ChatArchive>(
      scope,
      chatKey(scope, sessionId),
    );
    if (!envelope || !Array.isArray(envelope.data?.messages)) return null;
    const data = envelope.data;
    return {
      messages: data.messages,
      ...(Array.isArray(data.deliveries) ? { deliveries: data.deliveries } : {}),
      toolCalls:
        data.toolCalls && typeof data.toolCalls === 'object'
          ? data.toolCalls
          : {},
      newerCursor:
        typeof data.newerCursor === 'string' ? data.newerCursor : null,
      olderCursor:
        typeof data.olderCursor === 'string' ? data.olderCursor : null,
      completedAt:
        typeof data.completedAt === 'number' && data.completedAt > 0
          ? data.completedAt
          : undefined,
      savedAt: typeof envelope.savedAt === 'number' ? envelope.savedAt : 0,
    };
  } catch {
    return null;
  }
}

/**
 * 存一份对话正文，并维护该设备的会话索引。
 *
 * 游标一起落盘：下次打开先用这里的内容铺屏，再从这个位置往后拉增量。
 * 必须保留完整页，裁掉消息却保留原 olderCursor 会跳过未显示的历史。
 */
export async function saveChat(
  scope: string | null,
  sessionId: string,
  messages: ChatMessage[],
  toolCalls: Record<string, ToolCallDetail>,
  cursors: ChatCursors = { newerCursor: null, olderCursor: null },
  options?: { expectedSavedAt: number | null; canWrite(): boolean },
): Promise<void> {
  if (!scope || !sessionId) return;
  const deliveries = cursors.deliveries;
  return serialize(scope, async () => {
    if (options && !options.canWrite()) return;
    const key = chatKey(scope, sessionId);
    // 新格式不用把旧正文再搬回 JS，仅旧记录需读原始时间戳。
    const previous =
      measurement(await AsyncStorage.getItem(sizeKey(key))) ??
      parseEnvelope<ChatArchive>(await AsyncStorage.getItem(key));
    if (
      options &&
      ((previous?.savedAt ?? null) !== options.expectedSavedAt ||
        !options.canWrite())
    )
      return;
    await write(
      chatKey(scope, sessionId),
      {
        messages,
        toolCalls: Object.fromEntries(Object.entries(toolCalls).map(([id, call]) => {
          const {input, output, ...summary} = call;
          return [id, input !== undefined || output !== undefined ? {...summary, deferredDetail: true} : summary];
        })),
        ...(deliveries !== undefined ? { deliveries } : {}),
        newerCursor: cursors.newerCursor,
        olderCursor: cursors.olderCursor,
        ...(cursors.completedAt ? { completedAt: cursors.completedAt } : {}),
      } satisfies ChatArchive,
      Math.max(Date.now(), (previous?.savedAt ?? 0) + 1),
    );

    let index: string[] = [];
    try {
      const raw = parse<string[]>(await AsyncStorage.getItem(indexKey(scope)));
      if (Array.isArray(raw)) index = raw.filter(id => typeof id === 'string');
    } catch {
      index = [];
    }

    const next = touchIndex(index, sessionId);
    await write(indexKey(scope), next);
  });
}

/** 清掉某个作用域的全部缓存（退出登录、账号切换时用）。 */
export async function clearScope(scope: string | null): Promise<void> {
  if (!scope) return;
  return serialize(scope, async () => {
    try {
      const raw = parse<string[]>(await AsyncStorage.getItem(indexKey(scope)));
      const ids = Array.isArray(raw) ? raw : [];
      const keys = [
        sessionsKey(scope),
        indexKey(scope),
        ...ids.map(id => chatKey(scope, id)),
      ];
      await AsyncStorage.removeMany(keys.flatMap(key => [key, sizeKey(key)]));
    } catch {
      // 清缓存失败无害：键里带 server#user#machine，换哪个都不会读到
    }
  });
}

/** 测试用：清掉某个作用域的缓存并忽略错误。 */
export async function resetArchiveForTests(scope: string): Promise<void> {
  await clearScope(scope);
}

/** Only conversation archives belonging to this account; never clear credentials or UI preferences. */
export async function accountArchiveKeys(
  serverUrl: string,
  userId: string,
): Promise<string[]> {
  const prefixes = [SESSIONS_PREFIX, CHAT_PREFIX, INDEX_PREFIX].map(
    p => `${p}${serverUrl}#${userId}#`,
  );
  return (await AsyncStorage.getAllKeys()).filter(k =>
    prefixes.some(p => k.startsWith(p)),
  );
}
export async function accountArchiveBytes(
  serverUrl: string,
  userId: string,
): Promise<number> {
  return (await accountArchiveUsage(serverUrl, userId)).bytes;
}

export async function accountArchiveUsage(serverUrl: string, userId: string) {
  const keys = await accountArchiveKeys(serverUrl, userId);
  let bytes = 0,
    partial = false;
  for (let i = 0; i < keys.length; i += 256) {
    const batch = keys.slice(i, i + 256).map(sizeKey);
    const values = await AsyncStorage.getMany(batch);
    for (const key of batch) {
      const m = measurement(values[key]);
      if (m) bytes += m.bytes;
      else partial = true;
    }
  }
  return { bytes, partial };
}
/** 只有用户明确点击计算时才遍历正文。逐条计量，避免一次传回整个账号的归档。 */
export async function recalculateAccountArchiveSize(
  serverUrl: string,
  userId: string,
) {
  const scope = serverUrl + '#' + userId + '#';
  const keys = await accountArchiveKeys(serverUrl, userId);
  for (const key of keys) {
    await enqueue(scope, async () => {
      const raw = await AsyncStorage.getItem(key);
      if (raw === null) return;
      const bytes = await utf8Bytes(raw);
      const savedAt = parseEnvelope<unknown>(raw)?.savedAt ?? 0;
      await AsyncStorage.setItem(
        sizeKey(key),
        JSON.stringify({ bytes, savedAt }),
      );
    });
  }
  notifyArchiveChange(scope);
}

export async function clearAccountArchives(
  serverUrl: string,
  userId: string,
): Promise<void> {
  const prefix = `${serverUrl}#${userId}#`;
  await serialize(prefix, async () => {
    const keys = await accountArchiveKeys(serverUrl, userId);
    if (keys.length)
      await AsyncStorage.removeMany(keys.flatMap(key => [key, sizeKey(key)]));
  });
}
