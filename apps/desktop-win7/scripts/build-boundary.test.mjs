/**
 * [INPUT]: 依赖正式 electron-vite 配置、共享主进程和真实 Rollup 模块图。
 * [OUTPUT]: 验证兼容构建排除 PPTX/独立截图实现及现代原生依赖，保存与工作区导出均返回明确错误。
 * [POS]: Win7 构建边界回归；内存构建不覆盖 out，也不代替目标机验收。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { resolveConfig } from 'electron-vite'
import { build } from 'vite'

const desktop = fileURLToPath(new URL('../', import.meta.url))
const sharedExport = fileURLToPath(new URL('../../desktop/src/main/pptx-export.ts', import.meta.url)).replaceAll('\\', '/')
const require = createRequire(import.meta.url)
const previousDirectory = process.cwd()
// electron-vite 从 cwd 读取生产依赖；与正式构建使用同一宿主目录。
before(() => process.chdir(desktop))
after(() => process.chdir(previousDirectory))

async function hostConfig(part = 'main') {
  const { config } = await resolveConfig({ root: desktop, logLevel: 'silent', ignoreConfigWarning: true, build: { write: false } }, 'build', 'production')
  return config[part]
}

async function fixtureBundle(source, external = [], part = 'main') {
  const config = await hostConfig(part)
  const entry = '\0win7-boundary-fixture'
  config.plugins.push({
    name: 'win7-boundary-fixture',
    resolveId(id) { if (id === entry) return id },
    load(id) { if (id === entry) return source },
  })
  config.build.rollupOptions.input = { index: entry }
  config.build.rollupOptions.external = [...(config.build.rollupOptions.external ?? []), ...external]
  return build(config)
}

test('正式兼容入口不加载 PPTX 实现或 sharp，保留独立 bootstrap', async () => {
  const config = await hostConfig()
  let modules
  config.plugins.push({ name: 'capture-modules', generateBundle() { modules = [...this.getModuleIds()].map(id => id.replaceAll('\\', '/')) } })
  const { output } = await build(config)
  assert.ok(output.some(chunk => chunk.fileName === 'index.js'))
  assert.ok(output.some(chunk => chunk.fileName === 'application.js'))
  assert.ok(!modules.includes(sharedExport), '禁用的导出实现不能进入兼容包')
  assert.ok(!modules.some(id => id.endsWith('/desktop/src/main/browser-preview.ts') || id.includes('/playwright-core/')), '独立截图驱动不能进入兼容包')
  assert.ok(!modules.some(id => /(?:^|\/node_modules\/)(?:sharp|@img\/sharp[^/]*)(?:\/|$)/.test(id)), 'sharp 不能内联或外置到兼容包')
})

test('共享保存和工作区导出入口在兼容构建中明确拒绝调用，不读取工作区或加载原生库', async () => {
  const { output } = await fixtureBundle(`export { exportSlideDeck, exportSlideDeckToWorkspace } from ${JSON.stringify(sharedExport)}`)
  const exports = {}
  new Function('exports', output.find(chunk => chunk.type === 'chunk' && chunk.isEntry).code)(exports)
  await assert.rejects(exports.exportSlideDeck({}, '/unavailable', {}), { message: 'editable_export_engine_unavailable' })
  await assert.rejects(exports.exportSlideDeckToWorkspace('/unavailable', {}), { message: 'editable_export_engine_unavailable' })
})

test('独立截图入口在兼容包中明确拒绝，不加载现代驱动', async () => {
  // 与上面的 PPTX 用例一致统一成正斜杠：Windows 的反斜杠绝对路径匹配不到兼容版的替换规则
  const path = fileURLToPath(new URL('../../desktop/src/main/browser-preview.ts', import.meta.url)).replaceAll('\\', '/')
  const { output } = await fixtureBundle('export { renderBrowserPreview } from ' + JSON.stringify(path))
  const exports = {}
  new Function('exports', output.find(chunk => chunk.type === 'chunk' && chunk.isEntry).code)(exports)
  await assert.rejects(exports.renderBrowserPreview({}), { message: 'canvas_preview_browser_runtime_unsupported' })
})

test('其他导入链引入 sharp 时构建失败，覆盖内联及 external 依赖', async () => {
  const sharpEntry = require.resolve('sharp').replaceAll('\\', '/')
  await assert.rejects(fixtureBundle(`import sharp from ${JSON.stringify(sharpEntry)}; export { sharp }`), /Win7.*sharp/)
  await assert.rejects(fixtureBundle("import sharp from 'sharp'; export { sharp }", ['sharp']), /Win7.*sharp/)
})

for (const source of [
  "export const value = require('sharp')",
  "export const load = () => require('sharp/lib/index.js')",
  "export const load = () => module.require('@neplex/vectorizer')",
  "export const locate = () => require.resolve('@img/sharp-win32-x64')",
  "export const load = () => require(`sharp`)",
  "export const load = () => require['resolve']('sh' + 'arp')",
  "export const load = () => import('sh' + 'arp')",
]) test(`产物中的原始加载语句必须被拒绝：${source}`, async () => {
  await assert.rejects(fixtureBundle(source), /Win7.*(?:sharp|vectorizer)/)
})

test('沙箱 preload 同样拒绝原始 require', async () => {
  await assert.rejects(fixtureBundle("export const load = () => require('sharp')", [], 'preload'), /Win7.*sharp/)
})

test('包名出现在文案或注释里不算加载依赖', async () => {
  await assert.doesNotReject(fixtureBundle("// require('sharp')\nexport const message = 'sharp'; export const log = () => console.log('sharp')"))
})
