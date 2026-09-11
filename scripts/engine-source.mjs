import { execFileSync } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const ENGINE_SUBMODULE = 'vendor/ohmyagent'
const git = (directory, args) => execFileSync('git', ['-C', directory, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

export function pinnedEngineRevision(root) {
  const entry = git(root, ['ls-files', '--stage', '--', ENGINE_SUBMODULE])
  const match = /^160000 ([a-f0-9]{40,64}) 0\tvendor\/ohmyagent$/.exec(entry)
  if (!match) throw new Error('OhMyAgent must be recorded as a resolved submodule at vendor/ohmyagent')
  return match[1]
}

export function resolveEngineSource(root, { source, revision } = {}) {
  const directory = source ? resolve(root, source) : join(root, ENGINE_SUBMODULE)
  if (!existsSync(join(directory, 'go.mod'))) {
    throw new Error(source
      ? `OhMyAgent source not found at ${directory}`
      : 'OhMyAgent submodule is not initialized. Run: git submodule update --init --recursive')
  }
  if (realpathSync(git(directory, ['rev-parse', '--show-toplevel'])) !== realpathSync(directory)) {
    throw new Error('OhMyAgent source must be its own Git checkout')
  }
  const actual = git(directory, ['rev-parse', 'HEAD'])
  const pinned = source ? undefined : pinnedEngineRevision(root)
  if ((pinned && actual !== pinned) || (revision && actual !== revision)) {
    throw new Error('OhMyAgent source does not match the recorded revision. Run git submodule update --init --recursive, or explicitly update the submodule pointer.')
  }
  const dirty = git(directory, ['status', '--porcelain']) !== ''
  if ((pinned || revision) && dirty) throw new Error('A revision-locked engine build requires a clean source tree')
  return { directory, revision: actual, dirty, version: `${actual.slice(0, 12)}${dirty ? '-dirty' : ''}` }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
    console.log(resolveEngineSource(root).revision)
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
