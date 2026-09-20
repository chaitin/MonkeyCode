import { build } from 'esbuild'
import { mkdir, copyFile, writeFile, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const root = fileURLToPath(new URL('.', import.meta.url))
const development = process.argv.includes('--development')
const output = join(root, development ? 'dist-dev' : 'dist')
await mkdir(output, { recursive: true })
await build({ entryPoints: ['worker', 'popup'].map(name => join(root, 'src', name + '.ts')), outdir: output, bundle: true, format: 'esm', target: 'chrome125', platform: 'browser', sourcemap: false, define: { __MONKEYAI_BROWSER_NATIVE_HOST__: JSON.stringify('com.chaitin.monkeyai.browser' + (development ? '.development' : '')) } })
await mkdir(join(output, 'icons'), { recursive: true })
for (const size of [16, 32, 48, 128]) await copyFile(join(root, `icons/${size}.png`), join(output, `icons/${size}.png`))
await copyFile(join(root, 'src/popup.html'), join(output, 'popup.html'))
await copyFile(join(root, 'src/popup.css'), join(output, 'popup.css'))
const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'))
if (development) Object.assign(manifest, JSON.parse(await readFile(join(root, 'manifest.development.json'), 'utf8')))
await writeFile(join(output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
