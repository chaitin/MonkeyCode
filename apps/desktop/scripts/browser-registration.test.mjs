import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { browserExtensionId, browserHostRegistered, hasBrowserHostRegistration, nativeManifestPaths, registerBrowserHost, unregisterBrowserHost } from '../src/main/browser/native-registration.ts'

const extensionDirectory = fileURLToPath(new URL('../../browser-extension', import.meta.url))
function fixture(t, platform = 'darwin') {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-browser-registration-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const executable = join(root, '浏览器 helper with spaces')
  writeFileSync(executable, 'fixture-helper')
  return { platform, homeDir: join(root, 'home'), userData: join(root, 'data'), executable, extensionDirectory, version: '1.0.0' }
}

test('native registration uses exact extension origins and repairs an application move', t => {
  const options = fixture(t)
  assert.equal(browserHostRegistered(options), false)
  registerBrowserHost(options)
  assert.equal(browserHostRegistered(options), true)
  for (const file of nativeManifestPaths(options)) {
    const manifest = JSON.parse(readFileSync(file, 'utf8'))
    assert.equal(manifest.path, options.executable)
    assert.deepEqual(manifest.allowed_origins, [`chrome-extension://${browserExtensionId(extensionDirectory)}/`])
  }
  const moved = { ...options, executable: options.executable + '-moved' }
  writeFileSync(moved.executable, 'new-helper')
  assert.equal(browserHostRegistered(moved), false)
  registerBrowserHost(moved)
  assert.equal(browserHostRegistered(moved), true)
})

test('a browser whose manifest cannot be written warns instead of failing the whole registration', t => {
  const options = fixture(t)
  const browsers = join(options.homeDir, 'Library/Application Support')
  mkdirSync(browsers, { recursive: true })
  writeFileSync(join(browsers, 'Microsoft Edge'), 'not a directory')
  assert.deepEqual(registerBrowserHost(options), [{ code: 'native_host_registration_failed', browser: 'Microsoft Edge' }])
  const [chrome, edge] = nativeManifestPaths(options)
  assert.ok(existsSync(chrome))
  assert.equal(existsSync(edge), false)
  assert.equal(browserHostRegistered(options), true, 'the browser that was written can still connect')
  assert.equal(hasBrowserHostRegistration(options), true, 'the marker makes the next start retry the missing browser')
  unregisterBrowserHost(options)
  assert.equal(existsSync(chrome), false)
  assert.equal(browserHostRegistered(options), false)
})

test('development registration cannot overwrite production hosts', t => {
  const production = fixture(t), development = { ...production, development: true }
  registerBrowserHost(production)
  const before = nativeManifestPaths(production).map(path => readFileSync(path, 'utf8'))
  registerBrowserHost(development)
  assert.deepEqual(nativeManifestPaths(production).map(path => readFileSync(path, 'utf8')), before)
  assert.ok(nativeManifestPaths(development).every(path => path.endsWith('.development.json')))
})

test('AppImage registration uses a stable executable and Linux honors a custom config root', t => {
  const base = fixture(t, 'linux'), options = { ...base, appImage: true, configHome: join(base.homeDir, 'custom config') }
  registerBrowserHost(options)
  for (const file of nativeManifestPaths(options)) {
    assert.ok(file.startsWith(options.configHome))
    const manifest = JSON.parse(readFileSync(file, 'utf8'))
    assert.notEqual(manifest.path, options.executable)
    assert.ok(manifest.path.startsWith(options.userData))
    assert.equal(readFileSync(manifest.path, 'utf8'), 'fixture-helper')
  }
  rmSync(options.executable)
  assert.equal(browserHostRegistered(options), true, 'unmounting the AppImage does not remove the registered helper')
})

test('Windows registration passes paths with spaces as one registry value without a shell', t => {
  const options = fixture(t, 'win32'), commands = []
  registerBrowserHost(options, (command, args, config) => { commands.push({ command, args, config }); return Buffer.alloc(0) })
  assert.equal(commands.length, 2)
  for (const call of commands) {
    assert.equal(call.command, 'reg.exe')
    assert.ok(call.args[1].startsWith('HKCU\\Software\\'))
    assert.equal(call.args[call.args.indexOf('/d') + 1], nativeManifestPaths(options)[0])
    assert.equal(call.config.shell, undefined)
  }
  assert.ok(existsSync(nativeManifestPaths(options)[0]))
})

test('disabling a native host removes only this installation and keeps the other development namespace', t => {
  const production = fixture(t), development = { ...production, development: true }
  registerBrowserHost(production); registerBrowserHost(development)
  unregisterBrowserHost(development)
  assert.equal(browserHostRegistered(development), false)
  assert.equal(browserHostRegistered(production), true)
  unregisterBrowserHost(production)
  assert.equal(browserHostRegistered(production), false)
  unregisterBrowserHost(production)
})

test('unregister refuses manifests that another installation replaced', t => {
  const options = fixture(t)
  registerBrowserHost(options)
  const path = nativeManifestPaths(options)[0]
  const other = JSON.parse(readFileSync(path, 'utf8'))
  other.path = join(options.homeDir, 'different-installation')
  writeFileSync(path, JSON.stringify(other))
  assert.throws(() => unregisterBrowserHost(options), /native_host_registration_changed/)
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).path, other.path)
})

test('Windows status checks the registry and unregister preserves keys redirected to another installation', t => {
  const options = fixture(t, 'win32'), values = new Map()
  const run = (_command, args) => {
    const [action, key] = args
    if (action === 'ADD') values.set(key, args[args.indexOf('/d') + 1])
    if (action === 'QUERY') { if (!values.has(key)) throw new Error('missing key'); return Buffer.from('    (Default)    REG_SZ    ' + values.get(key) + '\r\n') }
    if (action === 'DELETE') values.delete(key)
    return Buffer.alloc(0)
  }
  registerBrowserHost(options, run)
  assert.equal(browserHostRegistered(options, run), true)
  const [chromeKey, edgeKey] = [...values.keys()]
  const foreign = 'C:\\Other Installation\\native.json'
  values.set(edgeKey, foreign)
  assert.equal(browserHostRegistered(options, run), true, 'a browser still pointing here keeps the host registered')
  unregisterBrowserHost(options, run)
  assert.equal(values.get(edgeKey), foreign)
  assert.equal(values.size, 1)
  assert.ok(!existsSync(nativeManifestPaths(options)[0]))
  assert.equal(browserHostRegistered(options, run), false)
  registerBrowserHost(options, run)
  for (const key of [chromeKey, edgeKey]) values.set(key, foreign)
  assert.equal(browserHostRegistered(options, run), false, 'no browser points at this installation any more')
})
