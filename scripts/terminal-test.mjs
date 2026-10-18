/**
 * [INPUT]: 依赖 Go runtime、Web 依赖、锁定 WinPTY 资源及跨语言探针。
 * [OUTPUT]: 执行真实终端、小帧回放的浏览器/两版 Electron 门禁，以及 Unix 链路压力探针。
 * [POS]: Node 安装之后的集成入口；强制后端不替代真实 Win7 验收。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { goEnvironment } from './toolchains.mjs'
import { prepareRuntimeWinpty } from './native-win7.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const arguments_ = process.argv.slice(2)
if (arguments_.some(value => !['--race', '--winpty', '--browser', '--electron', '--legacy', '--pressure'].includes(value))) throw new Error('Usage: terminal-test.mjs [--race] [--winpty] [--browser | --electron | --legacy | --pressure]')
if (arguments_.includes('--winpty') && process.platform !== 'win32') throw new Error('WinPTY execution tests require a Windows host')
const pressure = arguments_.includes('--pressure')
const legacy = arguments_.includes('--legacy')
const browser = legacy || arguments_.includes('--browser') || arguments_.includes('--electron')
if (pressure && (process.platform === 'win32' || browser || arguments_.includes('--winpty'))) throw new Error('The calibrated pressure probe runs separately on Unix')
execFileSync(process.execPath, [fileURLToPath(new URL('./terminal-vt.mjs', import.meta.url)), '--check'], { cwd: root, stdio: 'inherit' })
const env = goEnvironment(root, { ...process.env, MONKEYAI_TEST_TERMINAL_CLIENT: fileURLToPath(new URL('../apps/web/test/helpers/terminal-client.integration.ts', import.meta.url)) })
if (browser) {
  env.MONKEYAI_TEST_TERMINAL_BROWSER = fileURLToPath(new URL('../apps/web/test/terminal.browser.mjs', import.meta.url))
  env.MONKEYAI_TEST_TERMINAL_REPLAY = fileURLToPath(new URL('../apps/web/test/helpers/terminal-replay.browser.mjs', import.meta.url))
}
if (legacy) env.MONKEYAI_TEST_TERMINAL_LEGACY = '1'
if (legacy || arguments_.includes('--electron')) env.MONKEYAI_TEST_TERMINAL_ELECTRON = createRequire(join(root, legacy ? 'apps/desktop-win7/package.json' : 'apps/desktop/package.json'))('electron')
if (pressure) env.MONKEYAI_TEST_TERMINAL_PRESSURE = '1'
const test = pressure ? '^TestTerminalAndBulkDataKeepControlLatencyBounded$' : browser ? '^TestTerminal(BrowserThroughRealRelay|SmallFrameReplayBrowser)$' : '^TestWebTerminalClientThroughRealRelay$'
const race = arguments_.includes('--race') ? ['-race'] : []
if (arguments_.includes('--winpty')) {
  const directory = mkdtempSync(join(tmpdir(), 'monkeyai-terminal-winpty-'))
  try {
    const resources = join(directory, 'winpty')
    await prepareRuntimeWinpty({ output: resources })
    env.MONKEYAI_TEST_WINPTY_DIR = resources
    env.MONKEYAI_TEST_WINPTY_REQUIRED = '1'
    for (const name of ['terminal/pty', 'remote']) {
      const executable = join(directory, name.replace('/', '-') + '.test.exe')
      execFileSync('go', ['-C', 'apps/runtime', 'test', ...race, '-tags', 'monkeyai_win7', '-c', '-o', executable, './internal/' + name], { cwd: root, stdio: 'inherit', env })
      execFileSync(executable, ['-test.v', ...(name === 'remote' ? ['-test.run', test] : [])], { cwd: root, stdio: 'inherit', env })
    }
  } finally { rmSync(directory, { recursive: true, force: true }) }
} else {
  execFileSync('go', ['-C', 'apps/runtime', 'test', ...race, './internal/remote', '-run', test, '-count=1', '-v'], { cwd: root, stdio: 'inherit', env })
}
