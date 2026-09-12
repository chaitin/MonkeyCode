import { execFileSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { withNotarizationEnvironment } from './notarization.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
try {
  await withNotarizationEnvironment(env => execFileSync(process.execPath, [join(root, 'scripts/package.mjs'), ...process.argv.slice(2)], { cwd: root, env, stdio: 'inherit' }))
} catch (error) {
  console.error(`[package-ci] ${error.message}`)
  process.exitCode = Number.isInteger(error.status) && error.status > 0 ? error.status : 1
}
