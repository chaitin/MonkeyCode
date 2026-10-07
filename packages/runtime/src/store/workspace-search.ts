import { readdir, realpath } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import { relative, resolve, sep } from 'node:path'
import { WORKSPACE_SEARCH_LIMIT_DEFAULT, compareCodePoints, type WorkspaceSearchEntry, type WorkspaceSearchRequest, type WorkspaceSearchResult } from '@monkeyai/protocol'
import type { SessionStore } from './sessions.ts'
import { gitWorkspaceChanges, runGit, workspaceRoot } from './workspace-files.ts'
import { childrenOf, indexEntry, normalizeQuery, rankEntries, type IndexedEntry } from './workspace-search-match.ts'

// 输入框 @ 引用文件的候选来源：整个工作区的文件表。git 在就用 ls-files 拿已跟踪和未忽略的未跟踪文件，
// 天然遵守 .gitignore；不是仓库时有界地遍历目录。表按工作区缓存几秒，一次敲字只做内存匹配。

/** 引擎 Glob 工具默认跳过的目录，加上会话自己的 .monkeyai；只对未跟踪的条目生效，已跟踪的照常索引 */
export const IGNORED_DIRECTORIES: ReadonlySet<string> = new Set(['.git', 'node_modules', 'vendor', '.venv', '__pycache__', '.next', 'dist', 'build', '.idea', '.vscode', '.monkeyai'])
/** 索引里的文件数上限；超过就停下并标 truncated，目录不计数 */
export const INDEX_FILE_LIMIT = 20_000
const INDEX_TTL_MS = 10_000
const INDEX_KEEP_MS = 10 * 60_000
const GIT_OUTPUT_LIMIT = 16 * 1024 * 1024

interface WorkspaceIndex { entries: IndexedEntry[]; changed: WorkspaceSearchEntry[]; truncated: boolean }
/** 测试用：把上限调小以验证截断 */
export interface IndexLimits { files?: number }

const indexes = new Map<string, { at: number; index: Promise<WorkspaceIndex> }>()

/** 一轮结束后调用：模型改过的文件下一次搜索就能看到，不用等 TTL */
export function forgetWorkspaceIndex(cwd: string): void {
  indexes.delete(resolve(cwd))
  try {
    indexes.delete(realpathSync(cwd))
  } catch {
    // 目录已经没了，缓存也没有留着的必要
  }
}

function loadIndex(root: string, limits: IndexLimits): Promise<WorkspaceIndex> {
  const now = Date.now()
  for (const [key, cached] of indexes) if (now - cached.at > INDEX_KEEP_MS) indexes.delete(key)
  const cached = indexes.get(root)
  if (cached && now - cached.at < INDEX_TTL_MS) return cached.index
  const entry = { at: now, index: buildIndex(root, limits.files ?? INDEX_FILE_LIMIT) }
  entry.index.catch(() => {
    if (indexes.get(root) === entry) indexes.delete(root)
  })
  indexes.set(root, entry)
  return entry.index
}

const ignored = (path: string) => path.split('/').some((part) => IGNORED_DIRECTORIES.has(part))

/** git 在就拿已跟踪和未忽略的未跟踪文件；不是仓库或本机没有 git 时返回 null 走目录遍历 */
async function listWithGit(root: string, limit: number): Promise<{ files: string[]; directories: string[]; truncated: boolean } | null> {
  let result
  try {
    result = await runGit(root, ['ls-files', '--cached', '--others', '-t', '--exclude-standard', '-z'], GIT_OUTPUT_LIMIT)
  } catch {
    return null
  }
  if (result.code !== 0 && !result.truncated) return null
  const rows = result.output.split('\0')
  // 输出被截断时最后一段不完整
  if (result.truncated) rows.pop()
  const files: string[] = [], directories: string[] = []
  let truncated = result.truncated
  for (const row of rows) {
    // `-t` 在每行前面加一个状态字母和空格：H 已跟踪、? 未跟踪、R 已删除、K 将被覆盖
    if (row.length < 3 || row[1] !== ' ') continue
    const tag = row[0], path = row.slice(2)
    if (tag === 'R' || tag === 'K') continue
    if (tag === '?' && ignored(path)) continue
    // 嵌套的独立仓库只列成一个目录
    if (path.endsWith('/')) {
      directories.push(path.slice(0, -1))
      continue
    }
    if (files.length >= limit) {
      truncated = true
      break
    }
    files.push(path)
  }
  return { files, directories, truncated }
}

/** 有界的广度优先遍历：跳过默认忽略目录，不跟随符号链接，文件数到上限就停 */
async function walk(root: string, limit: number): Promise<{ files: string[]; directories: string[]; truncated: boolean }> {
  const files: string[] = [], directories: string[] = []
  const pending = ['']
  for (let next = 0; next < pending.length; next++) {
    const dir = pending[next]!
    let entries
    try {
      entries = await readdir(dir ? resolve(root, ...dir.split('/')) : root, { withFileTypes: true })
    } catch {
      continue
    }
    entries.sort((a, b) => compareCodePoints(a.name, b.name))
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const path = dir ? dir + '/' + entry.name : entry.name
      if (entry.isDirectory()) {
        if (IGNORED_DIRECTORIES.has(entry.name)) continue
        directories.push(path)
        pending.push(path)
      } else if (entry.isFile()) {
        if (files.length >= limit) return { files, directories, truncated: true }
        files.push(path)
      }
    }
  }
  return { files, directories, truncated: false }
}

const toPosix = (path: string) => (sep === '/' ? path : path.split(sep).join('/'))

async function buildIndex(root: string, limit: number): Promise<WorkspaceIndex> {
  const listed = (await listWithGit(root, limit)) ?? (await walk(root, limit))
  const files = new Set(listed.files)
  const directories = new Set(listed.directories)
  for (const path of files) {
    let slash = path.indexOf('/')
    while (slash > 0) {
      directories.add(path.slice(0, slash))
      slash = path.indexOf('/', slash + 1)
    }
  }
  const entries = [...[...directories].map((path) => indexEntry(path, 'directory')), ...[...files].map((path) => indexEntry(path, 'file'))]
  let changed: WorkspaceSearchEntry[] = []
  try {
    const status = await gitWorkspaceChanges(root)
    changed = status.files
      .filter((file) => file.operation !== 'deleted')
      .map((file) => toPosix(relative(root, file.path)))
      .filter((path) => files.has(path))
      .map((path) => ({ path, kind: 'file' as const }))
  } catch {
    // 变更列表只是空查询时的排序提示，读不到就不排
  }
  return { entries, changed, truncated: listed.truncated }
}

/**
 * 搜索工作区：空查询列变更文件和顶层条目；以 / 结尾列该目录的直接子项；其余做模糊匹配。
 * 会话 id 与文件夹二选一由参数校验保证；文件夹变体的存在性由调用方按 session/new 的规则先查过。
 */
export async function searchWorkspace(store: SessionStore, request: WorkspaceSearchRequest, limits: IndexLimits = {}): Promise<WorkspaceSearchResult> {
  const root = request.sessionId !== undefined ? await workspaceRoot(store, request.sessionId) : await realpath(request.cwd!)
  const index = await loadIndex(root, limits)
  const limit = request.limit ?? WORKSPACE_SEARCH_LIMIT_DEFAULT
  const query = normalizeQuery(request.query)
  let entries: WorkspaceSearchEntry[]
  if (!query) {
    const seen = new Set(index.changed.map((entry) => entry.path))
    entries = [...index.changed, ...childrenOf(index.entries, '').filter((entry) => !seen.has(entry.path))].slice(0, limit)
  } else if (query.endsWith('/')) {
    entries = childrenOf(index.entries, query).slice(0, limit)
    // 目录不存在时按目录名模糊找，帮用户纠正拼写
    if (!entries.length) entries = rankEntries(index.entries.filter((entry) => entry.kind === 'directory'), query.slice(0, -1), limit)
  } else {
    entries = rankEntries(index.entries, query, limit)
  }
  return { entries, indexed: index.entries.length, truncated: index.truncated }
}
