/**
 * [INPUT]: 依赖 esbuild、Node 文件 API、src 入口、manifest、_locales 与 icons。
 * [OUTPUT]: 构建 dist 或 dist-dev，复制 popup、图标与 _locales 并生成对应扩展清单；清单里的 __MSG_ 引用必须在默认语言里有定义。
 * [POS]: 浏览器扩展构建入口；--development 切换输出目录、清单与 native host 名称。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { build } from 'esbuild'
import { mkdir, copyFile, cp, writeFile, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const root = fileURLToPath(new URL('.', import.meta.url))
const development = process.argv.includes('--development')
const output = join(root, development ? 'dist-dev' : 'dist')
// 名称和描述走 Chrome 的 i18n：浏览器界面是中文时显示「百智办公浏览器助手」，其它语言用默认语言 en 的 MonkeyAI Browser。
// 默认语言必须定义清单引用的每一条消息，否则 Chrome 拒绝加载；先校验再动输出目录，失败不留半截产物。
const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'))
if (development) Object.assign(manifest, JSON.parse(await readFile(join(root, 'manifest.development.json'), 'utf8')))
const messages = JSON.parse(await readFile(join(root, '_locales', manifest.default_locale, 'messages.json'), 'utf8'))
for (const [, key] of JSON.stringify(manifest).matchAll(/__MSG_(\w+)__/g)) {
  if (typeof messages[key]?.message !== 'string') throw new Error(`manifest 引用了 _locales/${manifest.default_locale} 里没有的消息：${key}`)
}
await mkdir(output, { recursive: true })
await build({ entryPoints: ['worker', 'popup'].map(name => join(root, 'src', name + '.ts')), outdir: output, bundle: true, format: 'esm', target: 'chrome125', platform: 'browser', sourcemap: false, define: { __MONKEYAI_BROWSER_NATIVE_HOST__: JSON.stringify('com.chaitin.monkeyai.browser' + (development ? '.development' : '')) } })
await mkdir(join(output, 'icons'), { recursive: true })
for (const size of [16, 32, 48, 128]) await copyFile(join(root, `icons/${size}.png`), join(output, `icons/${size}.png`))
await copyFile(join(root, 'src/popup.html'), join(output, 'popup.html'))
await copyFile(join(root, 'src/popup.css'), join(output, 'popup.css'))
await cp(join(root, '_locales'), join(output, '_locales'), { recursive: true })
await writeFile(join(output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
