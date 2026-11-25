/**
 * [INPUT]: 依赖兼容入口、共享主进程、PPTX/独立截图禁用适配器、Rollup 语法树、发行公钥与固定 Electron 22。
 * [OUTPUT]: 构建 Node 16.17 的 main/preload，嵌入公开下载配置，从模块图和产物加载语句拒绝现代图像原生依赖。
 * [POS]: Win7 构建边界；禁用能力在解析时替换，避免启动时加载 sharp。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import { resolve } from 'node:path'
import { normalizePath, type Plugin } from 'vite'
import { runtimeInstallerConfig } from '../../scripts/runtime-installer-config.mjs'
import { oemConstants } from '../../scripts/oem-constants.mjs'

const bundled = ['@monkeyai/host-bridge', '@monkeyai/capability-kit']

// 只读取加载语句，普通文案和注释中的包名不参与判断。
type SyntaxNode = {
  type?: string; name?: string; value?: unknown; computed?: boolean; operator?: string
  callee?: SyntaxNode; object?: SyntaxNode; property?: SyntaxNode; source?: SyntaxNode
  left?: SyntaxNode; right?: SyntaxNode; arguments?: SyntaxNode[]; expressions?: SyntaxNode[]
  quasis?: { value: { cooked?: string | null } }[]
}

function literalString(node?: SyntaxNode): string | undefined {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value
  if (node?.type === 'TemplateLiteral' && !node.expressions?.length) return node.quasis?.[0]?.value.cooked ?? undefined
  if (node?.type === 'BinaryExpression' && node.operator === '+') {
    const left = literalString(node.left), right = literalString(node.right)
    if (left !== undefined && right !== undefined) return left + right
  }
  return undefined
}

function inspectLoads(value: unknown, check: (id: string) => void): void {
  if (!value || typeof value !== 'object') return
  const node = value as SyntaxNode
  const callee = node.callee
  const property = callee?.computed ? literalString(callee.property) : callee?.property?.name
  const requireCall = callee?.type === 'Identifier' && callee.name === 'require'
    || callee?.type === 'MemberExpression' && (property === 'require' || property === 'resolve' && callee.object?.name === 'require')
  const source = node.type === 'CallExpression' && requireCall ? node.arguments?.[0] : node.type === 'ImportExpression' ? node.source : undefined
  const id = literalString(source)
  if (id !== undefined) check(id)
  for (const child of Object.values(value)) inspectLoads(child, check)
}

function win7Capabilities(): Plugin {
  const replacements = new Map(['pptx-export', 'browser-preview'].map(name => [
    normalizePath(resolve(__dirname, '../desktop/src/main/' + name + '.ts')),
    resolve(__dirname, 'src/adapters/' + name + '.ts'),
  ]))
  return {
    name: 'win7-capabilities',
    enforce: 'pre',
    async resolveId(source, importer) {
      if (!/(?:^|\/)(?:pptx-export|browser-preview)(?:\.ts)?$/.test(source)) return null
      const resolved = await this.resolve(source, importer, { skipSelf: true })
      return resolved ? replacements.get(normalizePath(resolved.id)) ?? null : null
    },
    generateBundle(_options, bundle) {
      const check = (id: string, file?: string) => {
        if (/(?:^|\/node_modules\/)(?:sharp|@img\/sharp[^/]*|@neplex\/vectorizer[^/]*)(?:\/|$)/.test(normalizePath(id))) {
          this.error(`Win7 不允许加载现代原生依赖：${id}${file ? ` (${file})` : ''}`)
        }
      }
      for (const id of this.getModuleIds()) check(id)
      // TypeScript 中的原始 require 不进入 Rollup 模块图，必须再检查最终产物。
      for (const output of Object.values(bundle)) {
        if (output.type === 'chunk') inspectLoads(this.parse(output.code), id => check(id, output.fileName))
      }
    },
  }
}

export default defineConfig({
  main: {
    define: {
      __MONKEYAI_OEM__: JSON.stringify(oemConstants()),
      __MONKEYAI_RUNTIME_DISTRIBUTION__: JSON.stringify(runtimeInstallerConfig()),
      __MONKEYAI_CLIENT_FEED__: JSON.stringify(process.env.MONKEYAI_CLIENT_FEED || (process.env.MONKEYAI_OEM_PROFILE?.trim() ? '' : null)),
    },
    build: { target: 'node16.17', outDir: 'out/main', rollupOptions: { input: { index: resolve(__dirname, 'src/main.ts'), application: resolve(__dirname, '../desktop/src/main/index.ts') }, external: ['bufferutil', 'utf-8-validate'], output: { format: 'cjs' } } },
    plugins: [win7Capabilities(), externalizeDepsPlugin({ exclude: bundled })],
  },
  preload: {
    build: { target: 'node16.17', outDir: 'out/preload', rollupOptions: { input: { index: resolve(__dirname, 'src/preload.ts') }, output: { format: 'cjs' } } },
    plugins: [win7Capabilities(), externalizeDepsPlugin({ exclude: bundled })],
  },
})
