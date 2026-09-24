import { EventEmitter } from 'node:events'
import { createHash, randomUUID } from 'node:crypto'
import { cp, lstat, mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join, posix, relative } from 'node:path'
import type { ResourceCategory, SkillPackageState, SkillPackagesChanged } from '@monkeyai/protocol'
import { skillMeta } from '../engines/ohmyagent/config.ts'
import { expertSkillFolder, resourceFolder, resourceRoot } from '../store/resource-paths.ts'
import { readJson, writeJson } from '../store/files.ts'
import { readZipAsync } from '../store/zip.ts'
import type { AgentApi } from '../server/api.ts'

export interface PackageSource {
  id: string
  name: string
  package_sha256: string
  download_path: string
  package_size_bytes?: number
  category: ResourceCategory
  storageId: string
  /** Present only when the package is authorized through this expert. */
  expertId?: string
  /** Private expert resources must never acquire a global skill identity. */
  resourceId: string
}
export interface PreparedPackage { path: string; version: string; commandName: string; invokable: boolean }
interface Entry {
  source: PackageSource
  state: SkillPackageState
  controller: AbortController
  promise: Promise<PreparedPackage>
  resolve(value: PreparedPackage): void
  reject(error: unknown): void
  consumers: number
  started: boolean
  priority: number
}
type Cache = Record<string, Omit<PreparedPackage, 'path'> & { relativePath: string; legacyRelativePath?: string; invalid?: boolean }>

/** Only explicit demand creates work. Catalog refresh never enqueues packages. */
export class SkillPackages extends EventEmitter {
  private readonly profileDir: string
  private readonly api: AgentApi
  private readonly valid: (source: PackageSource) => boolean
  private readonly indexFile: string
  private readonly expertIndexFile: string
  private cache: Cache
  private expertCache: Cache
  private indexDirty = false
  private expertIndexDirty = false
  private readonly entries = new Map<string, Entry>()
  private queue: Entry[] = []
  private running = 0
  private unpacking = 0
  private readonly unpackWaiters: (() => void)[] = []
  private sequence = 0
  private stopped = false
  private readonly changed = new Map<string, SkillPackageState>()
  private timer?: ReturnType<typeof setTimeout>
  private indexTimer?: ReturnType<typeof setTimeout>

  constructor(profileDir: string, api: AgentApi, valid: (source: PackageSource) => boolean) {
    super()
    this.profileDir = profileDir
    this.api = api
    this.valid = valid
    this.indexFile = join(resourceRoot(profileDir), 'skills', '.packages.json')
    this.expertIndexFile = join(resourceRoot(profileDir), 'experts', '.skill-packages.json')
    this.cache = readJson<Cache>(this.indexFile) ?? {}
    this.expertCache = readJson<Cache>(this.expertIndexFile) ?? {}
  }
  private key(source: PackageSource) { return [source.category, source.storageId, source.package_sha256].join('/') }
  private legacyPath(source: PackageSource) { return join(resourceFolder(this.profileDir, 'skills', source.category, source.storageId), source.package_sha256) }
  private path(source: PackageSource) {
    return source.expertId
      ? join(expertSkillFolder(this.profileDir, source.category, source.expertId, source.id), source.package_sha256)
      : this.legacyPath(source)
  }
  cached(source: PackageSource): PreparedPackage | undefined {
    const cached = (source.expertId ? this.expertCache : this.cache)[this.key(source)]
    if (!cached || cached.version !== source.package_sha256 || typeof cached.commandName !== 'string' || typeof cached.invokable !== 'boolean') return
    const path = this.path(source)
    if (cached.relativePath !== relative(resourceRoot(this.profileDir), path)) return
    return { path, version: cached.version, commandName: cached.commandName, invokable: cached.invokable }
  }
  /** Reuse the published version index; normal sends and restores never probe package files. */
  ready(source: PackageSource): boolean {
    const entry = this.entries.get(this.key(source))
    const cached = (source.expertId ? this.expertCache : this.cache)[this.key(source)]
    return !this.stopped && this.valid(source) && (!entry || entry.state.status === 'ready' && !entry.controller.signal.aborted) && !cached?.invalid && Boolean(this.cached(source))
  }
  /** An explicit retry or a failed read invalidates only this package's index entry. */
  forget(source: PackageSource): void {
    const key = this.key(source)
    this.entries.get(key)?.controller.abort(new Error('skill_cache_invalidated'))
    this.entries.delete(key)
    const cached = (source.expertId ? this.expertCache : this.cache)[key]
    if (cached) cached.invalid = true
    if (source.expertId) this.expertIndexDirty = true
    else this.indexDirty = true
    this.flushIndex()
  }
  /** Persist collection in the indexes before the collector removes any files. */
  forgetPaths(paths: readonly string[]): void {
    if (!paths.length) return
    const root = resourceRoot(this.profileDir)
    const retired = new Set(paths.map(path => relative(root, path)))
    for (const [key, entry] of this.entries) if (retired.has(relative(root, this.path(entry.source)))) {
      const error = new Error('skill_cache_collected')
      entry.controller.abort(error)
      entry.reject(error)
      this.entries.delete(key)
      if (this.changed.get(entry.source.resourceId) === entry.state) this.changed.delete(entry.source.resourceId)
    }
    for (const [cache, expert] of [[this.cache, false], [this.expertCache, true]] as const) {
      for (const [key, entry] of Object.entries(cache)) {
        if (!entry) continue
        if (retired.has(entry.relativePath)) delete cache[key]
        else if (entry.legacyRelativePath && retired.has(entry.legacyRelativePath)) delete entry.legacyRelativePath
        else continue
        if (expert) this.expertIndexDirty = true
        else this.indexDirty = true
      }
    }
    this.flushIndex(true)
  }
  /** Register old locations with the lease-aware collector; they are never deleted by migration. */
  retiredPaths(): string[] {
    const root = resourceRoot(this.profileDir)
    return Object.entries(this.expertCache).flatMap(([key, entry]) => {
      const match = /^(team|mine|shared)\/(expert-[a-f0-9]{64})\/([a-f0-9]{64})$/.exec(key)
      if (!match || !entry || typeof entry.legacyRelativePath !== 'string') return []
      const path = join(resourceFolder(this.profileDir, 'skills', match[1] as ResourceCategory, match[2]), match[3])
      return entry.legacyRelativePath === relative(root, path) && existsSync(path) ? [path] : []
    })
  }
  /** 已从目录消失的技能只剩包索引里的命令名可用于展示 */
  commandNameOf(storageId: string): string | undefined {
    for (const [key, entry] of Object.entries(this.cache)) if (key.split('/')[1] === storageId && entry && !entry.invalid) return entry.commandName
  }
  state(source: PackageSource): SkillPackageState {
    return this.entries.get(this.key(source))?.state ?? { resourceId: source.resourceId, packageVersion: source.package_sha256, stateVersion: this.sequence, status: this.ready(source) ? 'ready' : 'absent' }
  }
  states(): SkillPackageState[] { return [...this.entries.values()].filter(e => this.valid(e.source)).map(e => e.state) }
  private update(entry: Entry, status: SkillPackageState['status'], extra: Partial<SkillPackageState> = {}) {
    if (this.entries.get(this.key(entry.source)) !== entry) return
    entry.state = { resourceId: entry.source.resourceId, packageVersion: entry.source.package_sha256, stateVersion: ++this.sequence, status, ...extra }
    this.changed.set(entry.state.resourceId, entry.state)
    if (!this.timer && !this.stopped) this.timer = setTimeout(() => this.flush(), 100).unref()
  }
  private flush() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    if (!this.changed.size || this.stopped) return
    const notification: SkillPackagesChanged = { stateVersion: this.sequence, items: [...this.changed.values()] }
    this.changed.clear()
    this.emit('changed', notification)
  }
  invalidate() {
    for (const entry of this.entries.values()) if (!this.valid(entry.source)) entry.controller.abort(new Error('skill_unavailable'))
  }
  ensure(source: PackageSource, signal?: AbortSignal, priority = 1): Promise<PreparedPackage> {
    if (this.stopped || !this.valid(source)) return Promise.reject(new Error('skill_unavailable'))
    if (signal?.aborted) return Promise.reject(signal.reason)
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(source.storageId) || !/^[a-f0-9]{64}$/.test(source.package_sha256)) return Promise.reject(new Error('Invalid skill package identity'))
    if (this.ready(source)) return Promise.resolve(this.cached(source)!)
    const key = this.key(source)
    let entry = this.entries.get(key)
    if (!entry || entry.state.status === 'failed' || entry.controller.signal.aborted || entry.state.status === 'ready' && !this.ready(source)) {
      let resolve!: Entry['resolve'], reject!: Entry['reject']
      const promise = new Promise<PreparedPackage>((yes, no) => { resolve = yes; reject = no })
      void promise.catch(() => {})
      entry = { source, controller: new AbortController(), promise, resolve, reject, consumers: 0, started: false, priority, state: { resourceId: source.resourceId, packageVersion: source.package_sha256, stateVersion: ++this.sequence, status: 'queued' } }
      this.entries.set(key, entry)
      this.queue.push(entry)
      this.update(entry, 'queued')
    }
    const current = entry
    current.priority = Math.max(current.priority, priority)
    this.queue.sort((a, b) => b.priority - a.priority)
    current.consumers++
    const result = new Promise<PreparedPackage>((resolve, reject) => {
      const abort = () => reject(signal?.reason)
      signal?.addEventListener('abort', abort, { once: true })
      void current.promise.then(resolve, reject).finally(() => signal?.removeEventListener('abort', abort))
    }).finally(() => {
      current.consumers--
      if (!current.consumers && !['ready', 'failed'].includes(current.state.status)) current.controller.abort(new Error('skill_preparation_cancelled'))
    })
    this.pump()
    return result
  }
  private pump() {
    while (!this.stopped && this.running < 4 && this.queue.length) {
      const entry = this.queue.shift()!
      if (entry.controller.signal.aborted || !this.valid(entry.source)) { this.update(entry, 'absent'); entry.reject(new Error('skill_unavailable')); continue }
      entry.started = true
      this.running++
      void this.prepare(entry).then(value => {
        if (!this.valid(entry.source)) throw new Error('skill_unavailable')
        entry.controller.signal.throwIfAborted()
        this.update(entry, 'ready')
        entry.resolve(value)
      }).catch(error => {
        this.update(entry, entry.controller.signal.aborted ? 'absent' : 'failed', entry.controller.signal.aborted ? {} : { errorCode: error instanceof Error ? error.message : 'skill_download_failed' })
        entry.reject(error)
      }).finally(() => { this.running--; this.flush(); this.pump() })
    }
  }
  private async prepare(entry: Entry): Promise<PreparedPackage> {
    const source = entry.source, signal = entry.controller.signal, target = this.path(source)
    const readMetadata = async (directory = target): Promise<PreparedPackage> => {
      const file = join(directory, 'SKILL.md'), info = await lstat(file)
      if (!info.isFile()) throw new Error('Invalid cached skill manifest')
      if (info.size > 512 * 1024) throw new Error('skill_content_too_large')
      const meta = skillMeta(new TextDecoder('utf-8', { fatal: true }).decode(await readFile(file)))
      return { path: directory, version: source.package_sha256, commandName: meta.name, invokable: meta.invokable }
    }
    try {
      const prepared = await readMetadata()
      signal.throwIfAborted()
      this.remember(source, prepared)
      return prepared
    } catch (error) { if (signal.aborted) throw error }
    const temporary = `${target}.tmp-${randomUUID()}`
    const archive = temporary + '.zip'
    let ownsUnpackSlot = false
    await mkdir(dirname(target), { recursive: true })
    const publish = async (): Promise<PreparedPackage> => {
      signal.throwIfAborted()
      if (!this.valid(source)) throw new Error('skill_unavailable')
      // Never replace a published version: active sessions may still read it.
      try { await rename(temporary, target) }
      catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code !== 'EEXIST' && code !== 'ENOTEMPTY') throw error
      }
      const prepared = await readMetadata()
      signal.throwIfAborted()
      if (!this.valid(source)) throw new Error('skill_unavailable')
      this.remember(source, prepared)
      return prepared
    }
    try {
      const legacy = source.expertId ? this.cache[this.key(source)] : undefined
      if (legacy?.version === source.package_sha256 && legacy.relativePath === relative(resourceRoot(this.profileDir), this.legacyPath(source))) {
        try {
          let files = 0, bytes = 0
          await cp(this.legacyPath(source), temporary, {
            recursive: true, force: false, errorOnExist: true,
            filter: async path => {
              signal.throwIfAborted()
              const info = await lstat(path)
              if (!info.isDirectory() && !info.isFile()) throw new Error('Invalid legacy skill cache')
              if (info.isFile() && (++files > 500 || (bytes += info.size) > 50 * 1024 * 1024)) throw new Error('Legacy skill cache exceeds limits')
              return true
            },
          })
          const metadata = await readMetadata(temporary)
          if (metadata.commandName !== legacy.commandName || metadata.invokable !== legacy.invokable) throw new Error('Legacy skill metadata changed')
          return await publish()
        } catch (error) {
          await rm(temporary, { recursive: true, force: true })
          if (signal.aborted || !this.valid(source)) throw error
          // An incomplete/unsafe legacy cache is repaired through the authenticated download path.
        }
      }
      this.update(entry, 'downloading', { downloadedBytes: 0, totalBytes: source.package_size_bytes })
      const response = await this.api.fetch(source.download_path, { signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]) })
      if (!response.ok || !response.body) throw new Error('skill_download_failed')
      const file = await open(archive, 'wx', 0o600)
      const reader = response.body.getReader(), hash = createHash('sha256')
      let bytes = 0
      try {
        while (true) {
          signal.throwIfAborted()
          const chunk = await reader.read()
          if (chunk.done) break
          bytes += chunk.value.length
          if (bytes > 20 * 1024 * 1024) throw new Error('Skill ZIP exceeds 20 MiB')
          hash.update(chunk.value)
          await file.writeFile(chunk.value)
          this.update(entry, 'downloading', { downloadedBytes: bytes, totalBytes: source.package_size_bytes })
        }
      } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); await file.close() }
      signal.throwIfAborted()
      if (hash.digest('hex') !== source.package_sha256) throw new Error('skill_checksum_mismatch')
      this.update(entry, 'verifying')
      if (this.unpacking >= 2) await new Promise<void>(resolve => this.unpackWaiters.push(resolve))
      else this.unpacking++
      ownsUnpackSlot = true
      signal.throwIfAborted()
      const entries = await readZipAsync(await readFile(archive), { maxFiles: 500, maxBytes: 50 * 1024 * 1024 }, signal)
      const manifests = entries.filter(e => e.name === 'SKILL.md' || e.name.endsWith('/SKILL.md'))
      if (manifests.length !== 1) throw new Error('Invalid skill manifest')
      const manifest = manifests[0], root = manifest.name.slice(0, -'SKILL.md'.length)
      if (manifest.data.length > 512 * 1024) throw new Error('skill_content_too_large')
      skillMeta(new TextDecoder('utf-8', { fatal: true }).decode(manifest.data))
      const names = new Set<string>()
      for (const item of entries) {
        signal.throwIfAborted()
        if (!item.name.startsWith(root)) throw new Error('Invalid skill package root')
        const name = item.name.slice(root.length)
        if (!name || posix.normalize(name) !== name || name.startsWith('/') || name.split('/').includes('..') || /[\\\0:]/.test(name) || names.has(name)) throw new Error('Invalid skill package path')
        names.add(name)
        const path = join(temporary, name)
        await mkdir(dirname(path), { recursive: true, mode: 0o700 })
        await writeFile(path, item.data, { mode: 0o600 })
      }
      return await publish()
    } finally {
      if (ownsUnpackSlot) { const next = this.unpackWaiters.shift(); if (next) next(); else this.unpacking-- }
      await Promise.all([rm(temporary, { recursive: true, force: true }), rm(archive, { force: true })])
    }
  }
  private remember(source: PackageSource, prepared: PreparedPackage) {
    const { path, ...metadata } = prepared
    const key = this.key(source), value = { ...metadata, relativePath: relative(resourceRoot(this.profileDir), path) }
    if (source.expertId) {
      const legacyPath = relative(resourceRoot(this.profileDir), this.legacyPath(source))
      const legacy = this.cache[key]
      const legacyRelativePath = legacy?.relativePath === legacyPath ? legacyPath : this.expertCache[key]?.legacyRelativePath
      this.expertCache[key] = { ...value, ...(legacyRelativePath ? { legacyRelativePath } : {}) }
      this.expertIndexDirty = true
      if (legacy?.relativePath === legacyPath) { delete this.cache[key]; this.indexDirty = true }
    } else {
      this.cache[key] = value
      this.indexDirty = true
    }
    if (!this.indexTimer) this.indexTimer = setTimeout(() => this.flushIndex(), 200).unref()
  }
  private flushIndex(required = false) {
    if (this.indexTimer) clearTimeout(this.indexTimer)
    this.indexTimer = undefined
    if (existsSync(resourceRoot(this.profileDir))) {
      try {
        // Persist the new location before removing its legacy index entry.
        if (this.expertIndexDirty) { writeJson(this.expertIndexFile, this.expertCache); this.expertIndexDirty = false }
        if (this.indexDirty) { writeJson(this.indexFile, this.cache); this.indexDirty = false }
      } catch (error) {
        // Collection must leave the files in place when its index update fails.
        if (required) throw error
      }
    }
  }
  stop() {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    if (this.indexTimer || this.indexDirty || this.expertIndexDirty) this.flushIndex()
    for (const entry of this.entries.values()) entry.controller.abort(new Error('Runtime stopped'))
    for (const entry of this.queue.splice(0)) entry.reject(new Error('Runtime stopped'))
  }
}
