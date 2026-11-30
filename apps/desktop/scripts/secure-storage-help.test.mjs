/**
 * [INPUT]: 使用发行版、存储后端、同步/异步剪贴板和原生对话框的隔离环境。
 * [OUTPUT]: 验证十语原生指引用实际按钮退出、KWallet 和 GNOME 的恢复分支、显式 basic 开关及原 D-Bus 会话复用。
 * [POS]: 桌面安全存储故障的行为回归；不安装软件、不访问真实密钥库。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { secureStorageHelp, parseOsRelease } from '../src/main/secure-storage-help.ts'
import { storageCopy } from '../src/main/secure-storage-copy.ts'
import * as secureStorageBackend from '../src/main/secure-storage-backend.ts'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const code = ts.transpileModule(readFileSync(new URL('../src/main/secure-storage-dialog.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

const base = {
  osRelease: 'ID=ubuntu\nID_LIKE=debian\nPRETTY_NAME="Ubuntu 24.04 LTS"',
  wsl: true,
  backend: 'basic_text',
  requestedBackend: '',
  kde: false,
  gnomeKeyring: false,
  kwallet: false,
  seahorse: false,
  immutable: false,
  launchArgs: ['/home/user/MonkeyAI.AppImage'],
  sessionBus: { state: 'missing' },
}

test('十种语言在同一 Linux 环境提供相同命令，WSL 复用探测到的总线', () => {
  const env = { ...base, sessionBus: { state: 'existing', address: 'unix:path=/run/user/1000/bus', hasSecretService: false } }
  const english = secureStorageHelp('en-US', env)
  for (const locale of Object.keys(storageCopy)) {
    const guide = secureStorageHelp(locale, env)
    assert.equal(guide.installCommand, english.installCommand, locale)
    assert.equal(guide.pages.length, english.pages.length, locale)
    assert.ok(guide.detail.includes("export DBUS_SESSION_BUS_ADDRESS='unix:path=/run/user/1000/bus'"), locale)
    assert.ok(guide.detail.includes('gnome-keyring-daemon --start --components=secrets'), locale)
    assert.ok(guide.detail.includes('--password-store=gnome-libsecret'), locale)
    assert.equal(guide.detail.includes('dbus-run-session -- bash'), false, locale)
  }
})

function fixture({ platform = 'linux', available = false, responses = [3], env = {}, files = [], buses = {}, locale = 'zh-CN', osRelease = base.osRelease, backend = 'basic_text', packaged = true, failDialog = false, failCopy = false, writeClipboard, onDialog = () => {} } = {}) {
  const calls = [], copies = [], logs = [], reads = [], probes = []
  let quits = 0
  const app = {
    getLocale: () => locale,
    isPackaged: packaged,
    getAppPath: () => '/home/user/MonkeyAI Dev',
    commandLine: { getSwitchValue: () => '' },
    quit: () => { quits++ },
  }
  const dependencies = {
    electron: {
      app,
      safeStorage: { getSelectedStorageBackend: () => backend },
      clipboard: { writeText: writeClipboard ?? (async text => { if (failCopy) throw new Error('clipboard unavailable'); copies.push(text) }) },
      dialog: { showMessageBox: async options => {
        calls.push(options)
        onDialog(options)
        if (failDialog) throw new Error('dialog unavailable')
        assert.ok(responses.length, 'unexpected extra dialog')
        return { response: responses.shift() }
      } },
    },
    './credentials': { isSecureStorageAvailable: () => available, isWsl: () => Boolean(env.WSL_DISTRO_NAME) },
    './prefs': { readPrefs: () => ({ locale }) },
    './locale': { resolveLocale: value => value },
    './logging': { writeLog: (...args) => logs.push(args) },
    './secure-storage-help': { secureStorageHelp },
    './secure-storage-copy.ts': { storageCopy },
    './secure-storage-backend': secureStorageBackend,
    'node:path': require('node:path').posix,
    'node:child_process': {
      execFile: (bin, args, options, callback) => {
        probes.push({ bin, args, options })
        const address = args.find(arg => arg.startsWith('--bus=')).slice('--bus='.length)
        const result = buses[address]
        if (typeof result === 'boolean') callback(null, `method return\n   boolean ${result}\n`)
        else callback(new Error('bus unavailable'), '')
      },
    },
    'node:fs': {
      existsSync: file => files.includes(file),
      readFileSync: file => { reads.push(file); if (osRelease === null) throw new Error('unavailable'); return osRelease },
    },
  }
  const module = { exports: {} }
  new Function('require', 'exports', 'module', 'process', code)(id => dependencies[id] ?? require(id), module.exports, module, {
    platform, env: { PATH: '/usr/bin', ...env }, execPath: '/tmp/.mount_MonkeyAI/monkeyai', getuid: () => 1000,
  })
  return { ...module.exports, calls, copies, logs, reads, probes, quits: () => quits }
}

test('installation commands match the distribution and known derivatives without evaluating os-release', () => {
  for (const [osRelease, expected] of [
    ['ID=ubuntu', 'sudo apt update && sudo apt install gnome-keyring libsecret-1-0 seahorse dbus-x11'],
    ['ID=debian', 'sudo apt update && sudo apt install gnome-keyring libsecret-1-0 seahorse dbus-x11'],
    ['ID=linuxmint\nID_LIKE="ubuntu debian"', 'sudo apt update && sudo apt install gnome-keyring libsecret-1-0 seahorse dbus-x11'],
    ['ID=fedora', 'sudo dnf install gnome-keyring libsecret seahorse dbus-daemon'],
    ['ID=manjaro\nID_LIKE=arch', 'sudo pacman -S --needed gnome-keyring libsecret seahorse dbus'],
  ]) assert.equal(secureStorageHelp('zh-CN', { ...base, osRelease }).installCommand, expected)
  assert.deepEqual(parseOsRelease('# comment\nID=debian\nID_LIKE="ubuntu debian"\nPRETTY_NAME="A \\"quoted\\" name"\nUNKNOWN=ignore'), {
    ID: 'debian', ID_LIKE: 'ubuntu debian', PRETTY_NAME: 'A "quoted" name',
  })
  for (const osRelease of ['', 'ID=unknown', 'ID="$(printf ubuntu)"']) {
    const guide = secureStorageHelp('zh-CN', { ...base, osRelease })
    assert.equal(guide.installCommand, null)
    assert.match(guide.detail, /软件管理器/)
    assert.doesNotMatch(guide.detail, /sudo apt|sudo dnf|sudo pacman/)
  }
  assert.equal(secureStorageHelp('en-US', { ...base, osRelease: 'ID=fedora', immutable: true }).installCommand, null)
})

test('an installed keyring gets unlock instructions; only missing helper tools get installation instructions', () => {
  const guide = secureStorageHelp('zh-CN', { ...base, gnomeKeyring: true, seahorse: true })
  assert.equal(guide.installCommand, null)
  assert.match(guide.detail, /无需重新安装/)
  assert.match(guide.detail, /解锁原来的登录密钥库/)
  assert.match(guide.detail, /dbus-run-session -- bash/)
  assert.match(guide.detail, /同一个终端/)
  assert.match(guide.detail, /退出百智办公/)
  assert.equal(guide.pages.length, 3)
  const missingHelper = secureStorageHelp('en-US', { ...base, gnomeKeyring: true })
  assert.match(missingHelper.detail, /add only missing components/)
  assert.ok(missingHelper.installCommand)
  assert.doesNotMatch(secureStorageHelp('zh-CN', { ...base, wsl: false }).detail, /dbus-run-session/)
})

test('KWallet users keep the existing wallet and never get commands that select libsecret', () => {
  for (const overrides of [
    { requestedBackend: 'kwallet6' }, { backend: 'kwallet5' }, { kde: true }, { kwallet: true },
  ]) {
    const guide = secureStorageHelp('zh-CN', { ...base, ...overrides })
    assert.equal(guide.installCommand, null)
    assert.match(guide.detail, /KWalletManager 密码库管理器/)
    assert.match(guide.detail, /同一个 D-Bus/)
    assert.doesNotMatch(guide.detail, /--password-store=gnome-libsecret|sudo apt/)
  }
  const explicitGnome = secureStorageHelp('en-US', { ...base, kde: true, backend: 'kwallet5', requestedBackend: 'gnome-libsecret' })
  assert.match(explicitGnome.detail, /--password-store=gnome-libsecret/)
})

test('十语重启指引使用窗口实际的退出按钮，只有显式 basic 才提示移除该参数', async () => {
  for (const locale of Object.keys(storageCopy)) {
    const { quit } = storageCopy[locale]
    const env = { ...base, kde: true, wsl: false }
    const kde = secureStorageHelp(locale, env)
    const basic = secureStorageHelp(locale, { ...env, requestedBackend: 'basic' })
    const gnome = secureStorageHelp(locale, { ...env, requestedBackend: 'gnome-libsecret' })
    assert.equal(kde.installCommand, null)
    assert.ok(kde.pages[0].detail.includes('KWalletManager'), locale)
    assert.ok(!kde.detail.includes('--password-store=basic'), locale)
    assert.ok(basic.pages[0].detail.includes('--password-store=basic'), locale)
    assert.ok(kde.pages.at(-1).detail.includes(quit), locale)
    assert.ok(gnome.pages.at(-1).detail.includes(quit), locale)
    const native = fixture({ locale, backend: 'kwallet5', responses: [1, 2] })
    await native.showSecureStorageHelp(true)
    const restart = native.calls[1]
    assert.ok(restart.detail.includes(restart.buttons[2]), locale)
    assert.equal(native.quits(), 1)
  }
})

test('the copied launch command preserves spaces, quotes and shell syntax in executable paths', { skip: process.platform === 'win32' ? 'Linux launch commands require a POSIX shell' : false }, () => {
  const launchArgs = ["/home/user/Monkey AI's $(printf injected).AppImage", '/home/user/dev project']
  const guide = secureStorageHelp('en-US', { ...base, launchArgs })
  const launch = guide.detail.split('\n').find(line => line.startsWith("'/home/user/"))
  const parsed = execFileSync('/bin/sh', ['-c', `set -- ${launch}; printf '%s\\0' "$@"`]).toString().split('\0').slice(0, -1)
  assert.deepEqual(parsed, [...launchArgs, '--password-store=gnome-libsecret'])
})

test('the menu-entry backend decision reuses the same component probe', () => {
  const installed = fixture({ files: ['/usr/bin/gnome-keyring-daemon'] })
  assert.equal(installed.launchPasswordStore(), 'gnome-libsecret', '后端落到 basic_text 且装有密钥库时才需要显式参数')
  assert.equal(fixture({ files: ['/usr/bin/gnome-keyring-daemon'], backend: 'gnome_libsecret' }).launchPasswordStore(), null, '自动选择成功就不加')
  assert.equal(fixture({ files: ['/usr/bin/kwalletd6'] }).launchPasswordStore(), 'kwallet6')
  assert.equal(fixture({}).launchPasswordStore(), null, '组件没装时交给指引先安装')
})

test('automatic help is silent for healthy storage and never probes Linux on other platforms', async () => {
  for (const platform of ['win32', 'darwin']) {
    const f = fixture({ platform })
    await f.showSecureStorageHelp(true)
    await f.showSecureStorageHelp()
    assert.deepEqual(f.calls, [])
    assert.deepEqual(f.reads, [])
  }
  const healthy = fixture({ available: true, responses: [0] })
  await healthy.showSecureStorageHelp(true)
  assert.deepEqual(healthy.calls, [])
  await healthy.showSecureStorageHelp()
  assert.match(healthy.calls[0].message, /已就绪/)
  assert.deepEqual(healthy.reads, [])
})

test('startup presents a paged guide, copies only on request, uses the AppImage path, and quits explicitly', async () => {
  const f = fixture({ responses: [0, 1, 0, 1, 2], env: { WSL_DISTRO_NAME: 'Ubuntu', APPIMAGE: '/home/user/Monkey AI.AppImage' } })
  await f.showSecureStorageHelp(true)
  assert.equal(f.calls.length, 5)
  assert.equal(f.copies[0], 'sudo apt update && sudo apt install gnome-keyring libsecret-1-0 seahorse dbus-x11')
  assert.match(f.copies[1], /dbus-run-session -- bash/)
  assert.match(f.copies[1], /'\/home\/user\/Monkey AI.AppImage' --password-store=gnome-libsecret/)
  assert.doesNotMatch(f.copies[1], /\.mount_MonkeyAI/)
  assert.match(f.calls[1].message, /已复制/)
  assert.match(f.calls[2].title, /2\/3/)
  assert.match(f.calls[4].title, /3\/3/)
  assert.equal(f.calls[0].cancelId, 3)
  assert.equal(f.quits(), 1)
  assert.deepEqual(f.logs, [])
})

test('closing, repeated clicks and unavailable distro metadata do not create duplicate dialogs or execute actions', async () => {
  const f = fixture({ osRelease: null, responses: [3, 3] })
  const first = f.showSecureStorageHelp(true)
  assert.equal(f.showSecureStorageHelp(), first)
  await first
  assert.equal(f.calls.length, 1)
  assert.match(f.calls[0].detail, /未识别的 Linux/)
  await f.showSecureStorageHelp()
  assert.equal(f.calls.length, 2)
  assert.deepEqual(f.copies, [])
  assert.equal(f.quits(), 0)
  const failure = fixture({ failDialog: true })
  await failure.showSecureStorageHelp(true)
  assert.match(failure.logs[0][2], /dialog unavailable/)
})

test('the last step can return to the first and desktop launches include their development entry point', async () => {
  const f = fixture({ responses: [1, 1, 0, 1, 3], locale: 'en-US', packaged: false })
  await f.showSecureStorageHelp()
  assert.match(f.copies[0], /'\/tmp\/\.mount_MonkeyAI\/monkeyai' '\/home\/user\/MonkeyAI Dev'/)
  assert.equal(f.calls[2].buttons[1], 'Back to Start')
  assert.match(f.calls[4].title, /1\/3/)
})

test('clipboard failure is visible and leaves the guide available for manual setup', async () => {
  const f = fixture({ responses: [0, 3], failCopy: true })
  await f.showSecureStorageHelp()
  assert.match(f.calls[1].message, /无法复制.*手动/)
  assert.deepEqual(f.copies, [])
  assert.equal(f.quits(), 0)
  assert.equal(f.logs[0][0], 'warn')
})

test('clipboard copy waits for completion and catches deferred write failures before updating the guide', async () => {
  for (const fail of [false, true]) {
    const started = Promise.withResolvers(), write = Promise.withResolvers()
    const f = fixture({ responses: [0, 3], writeClipboard: text => { started.resolve(text); return write.promise } })
    const shown = f.showSecureStorageHelp()
    assert.match(await started.promise, /sudo apt/)
    assert.equal(f.calls.length, 1, '复制仍在进行时不提前显示成功或打开下一页')
    if (fail) write.reject(new Error('deferred clipboard failure'))
    else write.resolve()
    await shown
    assert.match(f.calls[1].message, fail ? /无法复制.*手动/ : /已复制/)
    assert.equal(f.logs.length, fail ? 1 : 0)
  }
})

test('synchronous Electron clipboard writes still report completion', async () => {
  let copied = ''
  const f = fixture({ responses: [0, 3], writeClipboard: text => { copied = text } })
  await f.showSecureStorageHelp()
  assert.match(copied, /sudo apt/)
  assert.match(f.calls[1].message, /已复制/)
  assert.deepEqual(f.logs, [])
})

test('WSL reuses the bus hosting the keyring and never starts another daemon for an existing Secret Service', async () => {
  const address = 'unix:path=/run/user/1000/bus'
  const configured = 'unix:path=/tmp/app-bus'
  const f = fixture({
    env: { WSL_DISTRO_NAME: 'Ubuntu', DBUS_SESSION_BUS_ADDRESS: configured },
    files: ['/run/user/1000/bus', '/run/user/1000/keyring/control'],
    buses: { [configured]: false, [address]: true }, responses: [1, 0, 3],
  })
  await f.showSecureStorageHelp()
  assert.match(f.copies[0], /export DBUS_SESSION_BUS_ADDRESS='unix:path=\/run\/user\/1000\/bus'/)
  assert.doesNotMatch(f.copies[0], /dbus-run-session|gnome-keyring-daemon --start/)
  assert.ok(f.probes.length)
  for (const probe of f.probes) {
    assert.equal(probe.bin, 'dbus-send')
    assert.ok(probe.args.includes('org.freedesktop.DBus.NameHasOwner'))
    assert.ok(probe.args.includes('string:org.freedesktop.secrets'))
    assert.equal(probe.args.includes('--session'), false)
    assert.ok(probe.options.timeout <= 2000)
    assert.equal(probe.options.shell, undefined)
  }
})

test('WSL reuses a reachable empty user bus instead of creating an isolated session', async () => {
  const address = 'unix:path=/run/user/1000/bus'
  const f = fixture({
    env: { WSL_DISTRO_NAME: 'Ubuntu' }, files: ['/run/user/1000/bus'],
    buses: { [address]: false }, responses: [1, 0, 3],
  })
  await f.showSecureStorageHelp()
  assert.match(f.copies[0], /export DBUS_SESSION_BUS_ADDRESS='unix:path=\/run\/user\/1000\/bus'/)
  assert.match(f.copies[0], /gnome-keyring-daemon --start/)
  assert.doesNotMatch(f.copies[0], /dbus-run-session/)
})

test('stale addresses, missing probes and orphaned keyring control sockets never lead to a new bus', async () => {
  const address = 'unix:path=/run/user/1000/bus'
  for (const options of [
    { env: { DBUS_SESSION_BUS_ADDRESS: address } },
    { env: { DBUS_SESSION_BUS_ADDRESS: 'autolaunch:' } },
    { files: ['/run/user/1000/keyring/control'] },
    { env: { GNOME_KEYRING_CONTROL: '/tmp/existing-keyring' } },
    { files: ['/run/user/1000/bus', '/run/user/1000/keyring/control'], buses: { [address]: false } },
  ]) {
    const f = fixture({ ...options, env: { WSL_DISTRO_NAME: 'Ubuntu', ...options.env }, responses: [1, 0, 3] })
    await f.showSecureStorageHelp()
    assert.match(f.copies[0], /无法确认.*D-Bus 会话/)
    assert.doesNotMatch(f.copies[0], /dbus-run-session -- bash/)
    if (options.env?.DBUS_SESSION_BUS_ADDRESS === 'autolaunch:') assert.deepEqual(f.probes, [])
  }
})

test('moving past installation probes the new environment before offering session commands', async () => {
  const files = [], buses = {}
  const address = 'unix:path=/run/user/1000/bus'
  const f = fixture({
    env: { WSL_DISTRO_NAME: 'Ubuntu' }, files, buses, responses: [1, 0, 3],
    onDialog: () => {
      files.push('/run/user/1000/bus', '/run/user/1000/keyring/control')
      buses[address] = true
    },
  })
  await f.showSecureStorageHelp()
  assert.match(f.copies[0], /export DBUS_SESSION_BUS_ADDRESS=/)
  assert.doesNotMatch(f.copies[0], /dbus-run-session/)
})
