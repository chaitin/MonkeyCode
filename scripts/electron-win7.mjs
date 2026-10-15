/**
 * [INPUT]: 依赖 Electron 22 官方归档、锁文件与独立文件摘要。
 * [OUTPUT]: 取得经锁定 SHA256 校验的 Windows x64 Electron 归档。
 * [POS]: 固定 Electron 归档入口；从 npm 校验表下载，再独立核对锁定摘要。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { fileHash } from './win7-toolchain.mjs'

export const electronLock = JSON.parse(readFileSync(new URL('../build/toolchains/electron-win7.lock.json', import.meta.url), 'utf8'))

export async function prepareWin7Electron() {
  const require = createRequire(new URL('../apps/desktop-win7/package.json', import.meta.url))
  const electronRequire = createRequire(require.resolve('electron/package.json'))
  if (electronRequire('./package.json').version !== electronLock.version) throw new Error('Unexpected legacy Electron dependency')
  const { downloadArtifact } = electronRequire('@electron/get')
  const archive = await downloadArtifact({ version: electronLock.version, artifactName: 'electron', platform: electronLock.platform, arch: electronLock.arch, checksums: electronRequire('./checksums.json') })
  if (await fileHash(archive) !== electronLock.sha256) throw new Error('Win7 Electron archive checksum mismatch')
  return archive
}
