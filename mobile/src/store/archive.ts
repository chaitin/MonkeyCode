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
import { utf8 } from '../lib/encoding';
import type { ChatMessage, SessionSummary, ToolCallDetail } from '../types';

const log = createLogger('archive');

/** 缓存格式版本。格式变化时改它，旧缓存读不出来会被忽略并覆盖。 */
export const ARCHIVE_VERSION = 2;

const SESSIONS_PREFIX = 'archive.sessions.';
const CHAT_PREFIX = 'archive.chat.';
const INDEX_PREFIX = 'archive.index.';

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
function serialize(
  scope: string,
  operation: () => Promise<void>,
): Promise<void> {
  const pending = (writes.get(scope) ?? Promise.resolve())
    .catch(() => undefined)
    .then(operation)
    .then(() => notifyArchiveChange(scope));
  writes.set(scope, pending);
  return pending.finally(() => {
    if (writes.get(scope) === pending) writes.delete(scope);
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
    await AsyncStorage.setItem(key, JSON.stringify(envelope));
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
    const data = parse<SessionSummary[]>(
      await AsyncStorage.getItem(sessionsKey(scope)),
    );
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
  return write(sessionsKey(scope), sessions).then(() =>
    notifyArchiveChange(scope),
  );
}

/** 读回某个会话的对话正文；没有时返回 null。 */
export async function loadChat(
  scope: string | null,
  sessionId: string,
): Promise<ChatArchiveView | null> {
  if (!scope || !sessionId) return null;
  try {
    const envelope = parseEnvelope<ChatArchive>(
      await AsyncStorage.getItem(chatKey(scope, sessionId)),
    );
    if (!envelope || !Array.isArray(envelope.data?.messages)) return null;
    const data = envelope.data;
    return {
      messages: data.messages,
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
  return serialize(scope, async () => {
    if (options && !options.canWrite()) return;
    const previous = await loadChat(scope, sessionId);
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
        toolCalls,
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
      await AsyncStorage.removeMany([
        sessionsKey(scope),
        indexKey(scope),
        ...ids.map(id => chatKey(scope, id)),
      ]);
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
  const keys = await accountArchiveKeys(serverUrl, userId);
  if (!keys.length) return 0;
  const values = await AsyncStorage.getMany(keys);
  return Object.values(values).reduce(
    (n, value) => n + (value ? utf8(value).byteLength : 0),
    0,
  );
}
export async function clearAccountArchives(
  serverUrl: string,
  userId: string,
): Promise<void> {
  const prefix = `${serverUrl}#${userId}#`;
  await Promise.all(
    [...writes]
      .filter(([scope]) => scope.startsWith(prefix))
      .map(([, pending]) => pending.catch(() => undefined)),
  );
  const keys = await accountArchiveKeys(serverUrl, userId);
  if (keys.length) await AsyncStorage.removeMany(keys);
  notifyArchiveChange(prefix);
}
