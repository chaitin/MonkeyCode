import fs from 'node:fs'
import fsAsync from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import type { TestContext } from 'node:test'

/** Count package I/O separately from normal session journal and configuration writes. */
export function resourceReads(t: TestContext, roots: string[]) {
  const reads: { operation: string; path: string }[] = []
  const record = (operation: string, path: unknown) => {
    if (typeof path === 'string' && roots.some(root => path === root || path.startsWith(root + '/'))) reads.push({ operation, path })
  }
  for (const name of ['existsSync', 'lstatSync', 'statSync', 'readFileSync', 'readdirSync'] as const) {
    const original = fs[name]
    t.mock.method(fs, name, (...args: unknown[]) => { record(name, args[0]); return Reflect.apply(original, fs, args) })
  }
  for (const name of ['lstat', 'stat', 'readFile', 'readdir', 'open'] as const) {
    const original = fsAsync[name]
    t.mock.method(fsAsync, name, (...args: unknown[]) => { record(name, args[0]); return Reflect.apply(original, fsAsync, args) })
  }
  syncBuiltinESMExports()
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports() })
  return reads
}
