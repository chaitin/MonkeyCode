/**
 * [INPUT]: 依赖可信 IPC、当前账号、服务端 CA 请求、平台 fetch、发行核验及原生保存对话框。
 * [OUTPUT]: 按 Linux 架构提供已核验的发行版本；安装命令和摘要校验下载绑定当前账号，离线命令使用实际保存名。
 * [POS]: 控制端下载边界；runtime feed 取当前服务器 client_updates（缺组件回退 /client-dl/），签名公钥仍来自构建产物；账号切换使旧结果失效。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { dialog, type IpcMainInvokeEvent } from 'electron'
import { createHash } from 'node:crypto'
import { mkdtemp, open, rename, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { RuntimeInstallArch, RuntimeInstallAvailability, RuntimeInstallOffer } from '@monkeyai/host-bridge'
import { ErrorCode } from '@monkeyai/protocol'
import { currentAccount } from './accounts'
import { captureMainFrame, handle, mainFrameAlive, text, trustedWindow } from './ipc'
import { runtimeDevices } from './runtime'
import { desktopPlatform } from '../platform'
import { fetchWithServerCertificate } from './server-certificates'
import { installOffer, loadRuntimeRelease, localInstallationCommand, readInstallDocument, runtimeInstallArch, RuntimeInstallError, runtimeInstallerFilename, validateInstallServer, type RuntimeDistribution } from './runtime-installer-release'
import { clientFeed } from '@monkeyai/protocol/client-updates'
import { clientUpdatesFor, currentOemFeed } from './update-source'
import { oemBrand } from './locale'

declare const __MONKEYAI_RUNTIME_DISTRIBUTION__: RuntimeDistribution

/** 当前登录服务器的 runtime feed 覆盖构建内置根；签名公钥仍来自构建产物。 */
async function distribution(): Promise<RuntimeDistribution> {
  const config = typeof __MONKEYAI_RUNTIME_DISTRIBUTION__ === 'undefined' ? { base: '', keys: {} } : __MONKEYAI_RUNTIME_DISTRIBUTION__
  if (oemBrand().id !== 'default') return { ...config, base: await currentOemFeed('runtime') ?? '' }
  const account = currentAccount()
  if (!account || !Object.keys(config.keys).length) return config
  const discovery = await clientUpdatesFor(account.server.url)
  if (discovery.state === 'invalid') throw new RuntimeInstallError('download_not_configured')
  if (discovery.state !== 'valid') return config
  const base = clientFeed(discovery.value, 'runtime', account.server.url)
  return base ? { ...config, base } : config
}

function scope(event: IpcMainInvokeEvent): () => void {
  const account = currentAccount(), frame = captureMainFrame(event.sender)
  if (!account) throw new Error(ErrorCode.noActiveAccount)
  return () => {
    if (currentAccount() !== account || !mainFrameAlive(event.sender, frame)) throw new Error(ErrorCode.deviceTargetChanged)
    trustedWindow(event)
  }
}

async function offer(event: IpcMainInvokeEvent, assertCurrent: () => void, arch: RuntimeInstallArch = 'x64'): Promise<RuntimeInstallAvailability> {
  const account = currentAccount()
  if (!account) throw new Error(ErrorCode.noActiveAccount)
  try {
    const config = await distribution()
    if (!config.base) return { available: false, reason: 'download_not_configured' }
    if (!Object.keys(config.keys).length) return { available: false, reason: 'signing_not_configured' }
    const directory = await runtimeDevices(event.sender)
    assertCurrent()
    if (!directory.supported || !directory.serverId) return { available: false, reason: 'server_unsupported' }
    const target = { server: account.server.url.replace(/\/$/, ''), serverId: directory.serverId, userId: account.user.id }
    try {
      const discovery = await readInstallDocument(target.server + '/.well-known/oauth-authorization-server', (input, init) => fetchWithServerCertificate(input, init, target.server))
      assertCurrent()
      validateInstallServer(discovery, target)
    } catch (error) {
      if (error instanceof RuntimeInstallError && (error.reason === 'not_published' || error.reason === 'invalid_release')) throw new RuntimeInstallError('server_unsupported')
      throw error
    }
    const release = await loadRuntimeRelease(config, desktopPlatform().fetch, arch)
    assertCurrent()
    return installOffer(release, target)
  } catch (error) {
    assertCurrent()
    if (error instanceof RuntimeInstallError) return { available: false, reason: error.reason }
    return { available: false, reason: 'network_error' }
  }
}

async function download(offer: RuntimeInstallOffer, destination: string, assertCurrent: () => void): Promise<void> {
  const temporary = await mkdtemp(join(dirname(destination), '.monkeyai-runtime-'))
  const path = join(temporary, 'monkeyai-runtime')
  const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 300_000)
  try {
    assertCurrent()
    const response = await desktopPlatform().fetch(offer.url, { redirect: 'error', credentials: 'omit', cache: 'no-store', signal: controller.signal })
    if (!response.ok || !response.body) { await response.body?.cancel(); throw new Error(ErrorCode.runtimeDownloadFailed) }
    const length = response.headers.get('content-length')
    if (length !== null && Number(length) !== offer.size) { await response.body.cancel(); throw new Error(ErrorCode.runtimeDownloadInvalid) }
    const file = await open(path, 'wx', 0o600)
    const reader = response.body.getReader(), hash = createHash('sha256')
    let size = 0
    try {
      for (;;) {
        assertCurrent()
        const { value, done } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > offer.size) throw new Error(ErrorCode.runtimeDownloadInvalid)
        hash.update(value)
        await file.writeFile(value)
      }
      if (size !== offer.size || hash.digest('hex') !== offer.sha256) throw new Error(ErrorCode.runtimeDownloadInvalid)
      await file.chmod(0o755)
      await file.sync()
    } finally {
      try { await file.close() }
      finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
    }
    assertCurrent()
    await rename(path, destination)
  } finally {
    clearTimeout(timeout)
    controller.abort()
    await rm(temporary, { recursive: true, force: true })
  }
}

export function setupRuntimeInstaller(): void {
  handle('devices:runtime-release', args => [runtimeInstallArch(args[0])] as [RuntimeInstallArch], async (event, arch) => {
    const assertCurrent = scope(event)
    const config = await distribution().catch((error: unknown) => {
      if (error instanceof RuntimeInstallError) return null
      throw error
    })
    if (!config?.base) return null
    const release = await loadRuntimeRelease(config, desktopPlatform().fetch, arch).catch(error => {
      if (error instanceof RuntimeInstallError) return null
      throw error
    })
    assertCurrent()
    return release?.version ?? null
  })
  handle('devices:installation', args => [runtimeInstallArch(args[0])] as [RuntimeInstallArch], (event, arch) => offer(event, scope(event), arch))
  handle('devices:download-installer', args => [text(args[0], ErrorCode.invalidRequest, 80), text(args[1], ErrorCode.invalidRequest, 64), runtimeInstallArch(args[2])] as [string, string, RuntimeInstallArch], async (event, version, checksum, arch) => {
    const assertCurrent = scope(event)
    const result = await offer(event, assertCurrent, arch)
    if (!result.available) throw new Error(result.reason)
    if (result.arch !== arch || result.version !== version || result.sha256 !== checksum) throw new Error(ErrorCode.runtimeReleaseChanged)
    const selected = await dialog.showSaveDialog(trustedWindow(event), { defaultPath: runtimeInstallerFilename(result.version, arch), properties: ['showOverwriteConfirmation'] })
    assertCurrent()
    if (selected.canceled || !selected.filePath) return { saved: false }
    await download(result, selected.filePath, assertCurrent)
    return { saved: true, localCommand: localInstallationCommand(result, basename(selected.filePath)) }
  })
}
