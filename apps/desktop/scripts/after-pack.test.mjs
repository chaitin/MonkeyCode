import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
const afterPack = require('./after-pack.cjs')

function layout(t) {
  const appOutDir = mkdtempSync(join(tmpdir(), 'monkeyai-after-pack-'))
  t.after(() => rmSync(appOutDir, { recursive: true, force: true }))
  mkdirSync(join(appOutDir, 'resources', 'bin'), { recursive: true })
  for (const name of ['ohmyagent.exe', 'monkeyai-runtime.exe', 'monkeyai-browser-host.exe', 'README.txt', 'notes']) writeFileSync(join(appOutDir, 'resources', 'bin', name), name)
  return appOutDir
}

test('on Windows every executable under resources/bin is handed to the packager for signing', async t => {
  const appOutDir = layout(t)
  const signed = []
  await afterPack({ electronPlatformName: 'win32', appOutDir, packager: { signIf: async file => { signed.push(file); return true } } })
  assert.deepEqual(signed, ['monkeyai-browser-host.exe', 'monkeyai-runtime.exe', 'ohmyagent.exe'].map(name => join(appOutDir, 'resources', 'bin', name)))
})

test('other platforms and a missing bin directory are left alone', async t => {
  const appOutDir = layout(t)
  const signed = []
  const packager = { signIf: async file => { signed.push(file); return true } }
  await afterPack({ electronPlatformName: 'darwin', appOutDir, packager })
  await afterPack({ electronPlatformName: 'linux', appOutDir, packager })
  await afterPack({ electronPlatformName: 'win32', appOutDir: join(appOutDir, 'missing'), packager })
  assert.deepEqual(signed, [])
})
