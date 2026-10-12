import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { goEnvironment } from './toolchains.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const { values } = parseArgs({ options: { os: { type: 'string', default: { darwin: 'mac', win32: 'win', linux: 'linux' }[process.platform] }, arch: { type: 'string', default: process.arch }, development: { type: 'boolean', default: false } } })
const GOOS = { mac: 'darwin', win: 'windows', linux: 'linux' }[values.os]
const GOARCH = { x64: 'amd64', arm64: 'arm64' }[values.arch]
if (!GOOS || !GOARCH) throw new Error('Unsupported browser host platform')
const manifest = JSON.parse(readFileSync(join(root, 'apps/browser-extension/manifest.json'), 'utf8'))
if (values.development) Object.assign(manifest, JSON.parse(readFileSync(join(root, 'apps/browser-extension/manifest.development.json'), 'utf8')))
if (!/^\d+(?:\.\d+){1,3}$/.test(manifest.version)) throw new Error('Invalid browser component version')
const extensionId = createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex').slice(0, 32).replace(/[0-9a-f]/g, c => String.fromCharCode(97 + parseInt(c, 16)))
const output = join(root, 'apps/desktop/resources/bin', `${values.os}-${values.arch}`, 'monkeyai-browser-host' + (values.development ? '-dev' : '') + (GOOS === 'windows' ? '.exe' : ''))
mkdirSync(dirname(output), { recursive: true })
execFileSync('go', ['build', '-trimpath', '-buildvcs=false', '-mod=readonly', '-ldflags', `-s -w -X main.allowedExtensionIDs=${extensionId} -X main.componentVersion=${manifest.version}`, '-o', output, '.'], { cwd: join(root, 'apps/browser-native-host'), stdio: 'inherit', env: goEnvironment(root, { ...process.env, CGO_ENABLED: '0', GOOS, GOARCH }) })
console.log(`[browser-host] built ${values.os}-${values.arch} for extension ${extensionId}`)
