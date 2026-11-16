/** Persistent account/device-scoped resource snapshots and successful-refresh throttles. */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { t } from '../i18n';

export const RESOURCE_AUTO_REFRESH_MS = 60 * 60 * 1000;
export const RESOURCE_MANUAL_REFRESH_MS = 30 * 1000;
export const RESOURCE_RECENT_MESSAGE = t('c7.recentlyUpdated');
export type RefreshMode = 'auto' | 'manual' | 'force';
interface Snapshot<T> {
  value: T | null;
  loading: boolean;
  silent: boolean;
  hydrated: boolean;
  updatedAt: number;
  error: Error | null;
}
interface Entry<T> extends Snapshot<T> {
  listeners: Set<() => void>;
  hydration?: Promise<void>;
  pending?: Promise<void>;
  generation: number;
}

export class ResourceCache<T> {
  private entries = new Map<string, Entry<T>>();
  constructor(
    private readonly namespace: string,
    private readonly validate: (value: unknown) => value is T,
  ) {}
  private entry(key: string): Entry<T> {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = {
        value: null,
        loading: false,
        silent: false,
        hydrated: false,
        updatedAt: 0,
        error: null,
        listeners: new Set(),
        generation: 0,
      };
      this.entries.set(key, entry);
    }
    return entry;
  }
  snapshot(key: string): Snapshot<T> {
    return this.entry(key);
  }
  subscribe(key: string, listener: () => void): () => void {
    const entry = this.entry(key);
    entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
    };
  }
  private emit(entry: Entry<T>) {
    entry.listeners.forEach(listener => listener());
  }
  private storageKey(key: string) {
    return `ai-resources.v1.${this.namespace}.${encodeURIComponent(key)}`;
  }
  async hydrate(key: string): Promise<void> {
    const entry = this.entry(key);
    if (entry.hydrated) return;
    if (entry.hydration) return entry.hydration;
    entry.hydration = (async () => {
      try {
        const raw = await AsyncStorage.getItem(this.storageKey(key));
        if (raw && this.entries.get(key) === entry) {
          const stored = JSON.parse(raw);
          if (
            stored.version === 1 &&
            stored.key === key &&
            Number.isFinite(stored.updatedAt) &&
            stored.updatedAt > 0 &&
            this.validate(stored.value)
          ) {
            entry.value = stored.value;
            entry.updatedAt = stored.updatedAt;
          }
        }
      } catch {
        /* Unavailable/corrupt disk cache falls back to the remote read. */
      } finally {
        entry.hydrated = true;
        this.emit(entry);
      }
    })();
    return entry.hydration;
  }
  async refresh(
    key: string,
    load: () => Promise<T>,
    mode: RefreshMode = 'auto',
  ): Promise<void> {
    const entry = this.entry(key);
    await this.hydrate(key);
    if (this.entries.get(key) !== entry) return;
    const age = Date.now() - entry.updatedAt;
    if (entry.value !== null && age >= 0) {
      if (mode === 'auto' && age < RESOURCE_AUTO_REFRESH_MS) return;
      if (mode === 'manual' && age < RESOURCE_MANUAL_REFRESH_MS)
        throw new Error(RESOURCE_RECENT_MESSAGE);
    }
    if (entry.pending) {
      if (mode !== 'auto') {
        entry.silent = false;
        this.emit(entry);
      }
      return entry.pending;
    }
    const generation = entry.generation;
    entry.loading = true;
    entry.silent = mode === 'auto' && entry.value !== null;
    entry.error = null;
    this.emit(entry);
    entry.pending = (async () => {
      try {
        const value = await Promise.resolve().then(load);
        if (this.entries.get(key) !== entry || entry.generation !== generation)
          return;
        if (!this.validate(value))
          throw new Error(t('vx.badResourceFormat'));
        entry.value = value;
        entry.updatedAt = Date.now();
        this.emit(entry);
        await AsyncStorage.setItem(
          this.storageKey(key),
          JSON.stringify({
            version: 1,
            key,
            value,
            updatedAt: entry.updatedAt,
          }),
        ).catch(() => undefined);
      } catch (error) {
        if (
          this.entries.get(key) === entry &&
          entry.generation === generation
        ) {
          const issue =
            error instanceof Error
              ? error
              : new Error(t('vx.readFailedRetry'));
          if (!entry.silent) entry.error = issue;
          throw issue;
        }
      } finally {
        if (
          this.entries.get(key) === entry &&
          entry.generation === generation
        ) {
          entry.loading = false;
          entry.pending = undefined;
          this.emit(entry);
        }
      }
    })();
    return entry.pending;
  }
  /** A successful write must bypass the freshness window while retaining the visible snapshot. */
  cancel(key: string): void {
    const entry = this.entry(key);
    entry.generation++;
    entry.pending = undefined;
    entry.loading = false;
    this.emit(entry);
  }
  invalidate(key: string): void {
    this.cancel(key);
    const entry = this.entry(key);
    entry.updatedAt = 0;
    AsyncStorage.removeItem(this.storageKey(key)).catch(() => undefined);
    this.emit(entry);
  }
  reset(): void {
    this.entries.clear();
  }
}
