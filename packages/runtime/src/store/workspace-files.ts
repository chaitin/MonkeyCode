import { lstat, readdir, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { compareNames, type WorkspaceChange, type WorkspaceChanges, type WorkspaceDiff, type WorkspaceDirectory } from '@monkeyai/protocol'
import { previewFile } from './file-preview.ts'
import type { SessionStore } from './sessions.ts'

export const inside = (root: string, path: string) => {
  const rel = relative(root, path)
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel))
}

/** 会话工作区的真实路径；会话不存在时抛错 */
export async function workspaceRoot(store: SessionStore, id: string): Promise<string> {
  const session = store.get(id)
  if (!session) throw new Error('Session not found')
  return realpath(session.cwd)
}

/** 消息里的附件引用是 file: URI，转成路径后与绝对路径同样处理；转不了的原样交给后面的校验拒绝 */
function fromFileUri(input: string): string {
  if (!input.startsWith('file:')) return input
  try {
    return fileURLToPath(input)
  } catch {
    return input
  }
}

function inputPath(store: SessionStore, id: string, root: string, input: string): string {
  const path = typeof input === 'string' ? fromFileUri(input) : input
  const original = resolve(store.get(id)!.cwd)
  return typeof path === 'string' && isAbsolute(path) && inside(original, resolve(path)) ? resolve(root, relative(original, resolve(path))) : path
}

/** 浏览入口只访问会话工作区；逐层检查，连目录符号链接也不跟随。 */
export async function workspacePath(root: string, input: unknown): Promise<string> {
  if (typeof input !== 'string' || input.includes('\0')) throw new Error('Invalid workspace path')
  const path = resolve(root, input || '.')
  if (!inside(root, path)) throw new Error('Path is outside the workspace')
  let current = root
  const parts = relative(root, path).split(sep).filter(Boolean)
  for (const part of parts) {
    current = resolve(current, part)
    if ((await lstat(current)).isSymbolicLink()) throw new Error('Workspace symlinks are not followed')
  }
  if (!inside(root, await realpath(path))) throw new Error('Path is outside the workspace')
  return path
}

export async function listWorkspace(store: SessionStore, id: string, input = '', offset = 0): Promise<WorkspaceDirectory> {
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid directory offset')
  const root = await workspaceRoot(store, id)
  const path = await workspacePath(root, inputPath(store, id, root, input))
  const all = (await readdir(path, { withFileTypes: true })).sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || compareNames(a.name, b.name))
  const entries = all
    .slice(offset, offset + 500)
    .map((entry) => ({
      name: entry.name,
      path: resolve(path, entry.name),
      kind: entry.isSymbolicLink() ? ('symlink' as const) : entry.isDirectory() ? ('directory' as const) : ('file' as const),
    }))
  return { path, entries, nextOffset: offset + entries.length < all.length ? offset + entries.length : null }
}

export async function readWorkspaceFile(store: SessionStore, id: string, input: string) {
  const root = await workspaceRoot(store, id)
  input = inputPath(store, id, root, input)
  try {
    return await previewFile(await workspacePath(root, input))
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return { path: resolve(root, input), kind: 'unavailable' as const, reason: 'missing' as const }
    throw error
  }
}

/** 只读 git 调用：status / diff 之前先禁掉过滤驱动，其余参数原样交给 runGit */
export async function git(cwd: string, args: string[], limit = 2 * 1024 * 1024) {
  const overrides: string[] = []
  if (args[0] === 'status' || args[0] === 'diff') {
    const config = await runGit(cwd, ['config', '--null', '--name-only', '--list'])
    if (config.code !== 0 || config.truncated) throw new Error('Unable to inspect Git filter configuration')
    const filters = new Set(config.output.split('\0').filter(key => key.startsWith('filter.')).map(key => key.slice(0, key.lastIndexOf('.'))))
    for (const filter of filters) overrides.push('-c', `${filter}.clean=`, '-c', `${filter}.process=`, '-c', `${filter}.required=false`)
    // 子模块内部有独立配置；只读查看不递归执行它们的工作区检查。
    args = [args[0], '--ignore-submodules=all', ...args.slice(1)]
  }
  return runGit(cwd, args, limit, overrides)
}

/** 加固过的 git 子进程：干净环境、不跑 hooks 和 fsmonitor、10 秒超时、输出封顶；stderr 丢弃 */
export function runGit(cwd: string, args: string[], limit = 2 * 1024 * 1024, overrides: string[] = []): Promise<{ code: number; output: string; truncated: boolean }> {
  return new Promise((resolveResult, reject) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_OPTIONAL_LOCKS: '0',
      GIT_NO_LAZY_FETCH: '1',
      GIT_ALLOW_PROTOCOL: '',
      GIT_TERMINAL_PROMPT: '0',
    }
    for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_CONFIG', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_PARAMETERS']) delete env[key]
    for (const key of Object.keys(env)) if (/^GIT_CONFIG_(?:KEY|VALUE)_\d+$/.test(key)) delete env[key]
    const proc = spawn('git', ['--literal-pathspecs', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=', ...overrides, '-C', cwd, ...args], {
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      env,
    })
    const chunks: Buffer[] = []
    let bytes = 0,
      truncated = false
    const timer = setTimeout(() => {
      proc.kill()
      reject(new Error('Git request timed out'))
    }, 10000)
    proc.stdout.on('data', (chunk: Buffer) => {
      const remaining = Math.max(0, limit - bytes)
      chunks.push(chunk.subarray(0, remaining))
      bytes += Math.min(remaining, chunk.length)
      if (chunk.length > remaining) {
        truncated = true
        proc.kill()
      }
    })
    proc.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    proc.on('close', (code) => {
      clearTimeout(timer)
      resolveResult({ code: code ?? -1, output: Buffer.concat(chunks).toString('utf8'), truncated })
    })
  })
}

export function parseGitStatus(output: string, root: string, cwd: string): WorkspaceChange[] {
  const parts = output.split('\0')
  const files: WorkspaceChange[] = []
  for (let index = 0; index < parts.length; index++) {
    const row = parts[index]
    if (row.length < 4) continue
    const status = row.slice(0, 2),
      path = resolve(root, row.slice(3))
    const previousPath = /[RC]/.test(status) ? resolve(root, parts[++index] ?? '') : undefined
    if (!inside(cwd, path)) continue
    const operation =
      /U/.test(status) || status === 'AA' || status === 'DD'
        ? 'conflict'
        : /R/.test(status)
          ? 'renamed'
          : /D/.test(status)
            ? 'deleted'
            : status === '??' || /A/.test(status)
              ? 'created'
              : 'updated'
    files.push({ path, operation, staged: status[0] !== ' ' && status[0] !== '?', ...(previousPath ? { previousPath } : {}) })
  }
  return files
}

export async function workspaceChanges(store: SessionStore, id: string): Promise<WorkspaceChanges> {
  return gitWorkspaceChanges(await workspaceRoot(store, id))
}

/** 某个目录里的 git 变更；不是仓库或本机没有 git 时按“没有 git”返回，不报错 */
export async function gitWorkspaceChanges(cwd: string): Promise<WorkspaceChanges> {
  let top
  try {
    top = await git(cwd, ['rev-parse', '--show-toplevel'])
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { git: false, files: [] }
    throw error
  }
  if (top.code !== 0) return { git: false, files: [] }
  const status = await git(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.'])
  if (status.code !== 0 || status.truncated) throw new Error('Unable to read workspace changes')
  return { git: true, files: parseGitStatus(status.output, top.output.trim(), cwd) }
}

export async function workspaceDiff(store: SessionStore, id: string, input: string): Promise<WorkspaceDiff> {
  const cwd = await workspaceRoot(store, id)
  input = inputPath(store, id, cwd, input)
  const changes = await workspaceChanges(store, id)
  const file = changes.files.find((file) => file.path === input)
  if (!file) throw new Error('File is not part of the workspace changes')
  // 删除的文件没有可解析的末级路径，仍要检查其父目录没有离开工作区。
  await workspacePath(cwd, dirname(input))
  const top = await git(cwd, ['rev-parse', '--show-toplevel'])
  const head = await git(cwd, ['rev-parse', '--verify', 'HEAD'])
  const args = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', ...(head.code === 0 ? ['HEAD'] : ['--cached']), '--', relative(top.output.trim(), input)]
  const diff = await git(top.output.trim(), args, 512 * 1024)
  if (diff.code !== 0 && !diff.truncated) throw new Error('Unable to read file changes')
  return { path: input, diff: diff.output, truncated: diff.truncated, untracked: !diff.output && file.operation === 'created' }
}
