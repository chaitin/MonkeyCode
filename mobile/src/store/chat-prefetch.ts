/**
 * [INPUT]: Account-scoped devices, read-only runtime sessions and local archives.
 * [OUTPUT]: Startup/login prefetch of each conversation's latest 30 messages.
 * [POS]: Background cache warming; never binds the foreground session or loads/prompts a task.
 * [PROTOCOL]: At most two devices in flight; account changes discard pending results.
 */
import { useEffect, useMemo } from 'react';
import { WebSocketAcpClient } from '../acp/client';
import { AcpSessionService, DEFAULT_HISTORY_LIMIT } from '../session/service';
import type { SessionService } from '../services';
import { createLogger } from '../lib/log';
import { archiveScopeFor, deviceService } from './devices';
import { loadChat, saveChat, saveSessions } from './archive';

const log = createLogger('chat-prefetch');
export const PREFETCH_CONCURRENCY = 2;

export interface PrefetchReader {
  service: Pick<SessionService, 'list' | 'history'>;
  connect(): Promise<void>;
  close(): Promise<void>;
}
interface PrefetchDeps {
  scopeFor(machineId: string): string | null;
  createReader(machineId: string, isCurrent: () => boolean): PrefetchReader;
}
const defaults: PrefetchDeps = {
  scopeFor: archiveScopeFor,
  createReader(machineId, isCurrent) {
    const getTicket = () => {
      if (!isCurrent()) return Promise.reject(new Error('prefetch_cancelled'));
      return deviceService.ticket(machineId);
    };
    const client = new WebSocketAcpClient({ ticketProvider: getTicket });
    return {
      service: new AcpSessionService({ client, getTicket }),
      connect: () => client.connect(machineId),
      close: () => client.disconnect(),
    };
  },
};

export class ChatHistoryPrefetcher {
  private disposed = false;
  private queue: string[] = [];
  private scheduled = new Set<string>();
  private completed = new Set<string>();
  private readers = new Set<PrefetchReader>();
  private running = 0;
  private waiters: (() => void)[] = [];

  constructor(private readonly deps: PrefetchDeps = defaults) {}

  enqueue(machineIds: readonly string[]): void {
    if (this.disposed) return;
    for (const id of machineIds) {
      if (!id || this.scheduled.has(id)) continue;
      this.scheduled.add(id);
      this.queue.push(id);
    }
    this.drain();
  }

  /** Useful for callers that need to wait for one cache-warming batch. */
  idle(): Promise<void> {
    if (!this.running && !this.queue.length) return Promise.resolve();
    return new Promise(resolve => this.waiters.push(resolve));
  }

  dispose(): void {
    this.disposed = true;
    this.queue = [];
    for (const reader of this.readers) reader.close().catch(() => undefined);
    this.readers.clear();
    this.drain();
  }

  private drain(): void {
    while (
      !this.disposed &&
      this.running < PREFETCH_CONCURRENCY &&
      this.queue.length
    ) {
      const id = this.queue.shift()!;
      this.running += 1;
      this.prefetchDevice(id)
        .catch(error => {
          this.scheduled.delete(id);
          if (!this.disposed)
            log.info('设备预取稍后重试', {
              machineId: id,
              error: String(error),
            });
        })
        .finally(() => {
          this.running -= 1;
          this.drain();
        });
    }
    if (!this.running && !this.queue.length) {
      const waiters = this.waiters;
      this.waiters = [];
      waiters.forEach(resolve => resolve());
    }
  }

  private async prefetchDevice(machineId: string): Promise<void> {
    const scope = this.deps.scopeFor(machineId);
    if (!scope) {
      this.scheduled.delete(machineId);
      return;
    }
    const isCurrent = () =>
      !this.disposed && this.deps.scopeFor(machineId) === scope;
    const reader = this.deps.createReader(machineId, isCurrent);
    this.readers.add(reader);
    let complete = true;
    try {
      await reader.connect();
      if (!isCurrent()) return;
      const sessions = await reader.service.list();
      if (!isCurrent()) return;
      await saveSessions(scope, sessions);
      for (const session of sessions) {
        if (!isCurrent()) return;
        const key = `${scope}\0${session.sessionId}`;
        if (this.completed.has(key)) continue;
        try {
          const previous = await loadChat(scope, session.sessionId);
          if (!isCurrent()) return;
          const page = await reader.service.history(
            session.sessionId,
            DEFAULT_HISTORY_LIMIT,
            'body',
          );
          if (!isCurrent()) return;
          // 摘录没有权威游标，不覆盖前台已经缓存的步骤历史。
          if (!previous || (!previous.olderCursor && !previous.newerCursor && !Object.keys(previous.toolCalls).length)) await saveChat(
            scope,
            session.sessionId,
            page.messages,
            page.toolCalls,
            {
              deliveries: page.deliveries,
              olderCursor: page.olderCursor,
              newerCursor: page.newerCursor,
            },
            { expectedSavedAt: previous?.savedAt ?? null, canWrite: isCurrent },
          );
          this.completed.add(key);
        } catch (error) {
          complete = false;
          if (!isCurrent()) return;
          log.info('会话预取稍后重试', {
            sessionId: session.sessionId,
            error: String(error),
          });
          // Do not spend one network timeout on every remaining conversation of an offline device.
          if (
            error &&
            typeof error === 'object' &&
            'code' in error &&
            [
              'device_offline',
              'network_error',
              'request_timeout',
              'remote_access_disabled',
              'acp_not_connected',
            ].includes(String(error.code))
          )
            break;
        }
      }
    } finally {
      if (!complete) this.scheduled.delete(machineId);
      if (this.readers.delete(reader))
        await reader.close().catch(() => undefined);
    }
  }
}

/** One coordinator per login/app lifetime; directory refreshes retry failed/offline devices. */
export function useChatHistoryPrefetch(
  accountKey: string | null,
  machineIds: readonly string[],
): void {
  const prefetcher = useMemo(
    () => (accountKey ? new ChatHistoryPrefetcher() : null),
    [accountKey],
  );
  useEffect(() => () => prefetcher?.dispose(), [prefetcher]);
  useEffect(() => prefetcher?.enqueue(machineIds), [prefetcher, machineIds]);
}
