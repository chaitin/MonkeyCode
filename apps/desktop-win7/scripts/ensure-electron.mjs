/**
 * [INPUT]: 依赖 Electron 22 的官方摘要与下载器。
 * [OUTPUT]: 校验并准备本机 Electron 22 可执行文件。
 * [POS]: Win7 宿主边界；从老分支逐文件复核迁移。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { execFileSync } from 'node:child_process'

const require = createRequire(import.meta.url)
const packageFile = require.resolve('electron/package.json')
const root = dirname(packageFile)
const { version } = JSON.parse(readFileSync(packageFile, 'utf8'))
if (version !== '22.3.27') throw new Error('The Win7 host requires Electron 22.3.27')
const platform = process.platform
const arch = process.arch
const binary = { darwin: 'Electron.app/Contents/MacOS/Electron', win32: 'electron.exe', linux: 'electron' }[platform]
if (!binary) throw new Error(`Unsupported Electron build host: ${platform}`)
const dist = join(root, 'dist')
const pathFile = join(root, 'path.txt')
if (existsSync(pathFile) && existsSync(join(dist, binary)) && existsSync(join(dist, 'version')) && readFileSync(join(dist, 'version'), 'utf8').trim().replace(/^v/, '') === version) process.exit(0)

// 旧版 JS 解压器在新宿主上可能留下不完整安装；独立校验官方归档再解压。
const electronRequire = createRequire(packageFile)
const { downloadArtifact } = electronRequire('@electron/get')
const checksums = electronRequire('./checksums.json')
const name = `electron-v${version}-${platform}-${arch}.zip`
const expected = checksums[name]
if (typeof expected !== 'string') throw new Error(`Missing official checksum for ${name}`)
const archive = await downloadArtifact({ version, artifactName: 'electron', platform, arch, checksums })
const hash = createHash('sha256')
for await (const chunk of createReadStream(archive)) hash.update(chunk)
if (hash.digest('hex') !== expected) throw new Error('Electron archive checksum mismatch')
mkdirSync(dist, { recursive: true })
if (platform === 'darwin') execFileSync('/usr/bin/ditto', ['-x', '-k', archive, dist], { stdio: 'inherit' })
else if (platform === 'win32') {
  const script = "$ErrorActionPreference='Stop'; Expand-Archive -LiteralPath $env:MONKEYAI_ELECTRON_ARCHIVE -DestinationPath $env:MONKEYAI_ELECTRON_DIST -Force"
  execFileSync(join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'), ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
    stdio: 'inherit', windowsHide: true, env: { ...process.env, MONKEYAI_ELECTRON_ARCHIVE: archive, MONKEYAI_ELECTRON_DIST: dist },
  })
} else execFileSync('unzip', ['-q', '-o', archive, '-d', dist], { stdio: 'inherit' })
if (!existsSync(join(dist, binary)) || readFileSync(join(dist, 'version'), 'utf8').trim().replace(/^v/, '') !== version) throw new Error('Extracted Electron version is invalid')
if (existsSync(join(dist, 'electron.d.ts'))) renameSync(join(dist, 'electron.d.ts'), join(root, 'electron.d.ts'))
writeFileSync(pathFile, binary)
console.log(`Prepared Electron ${version} (${platform}-${arch}), SHA256 verified`)
