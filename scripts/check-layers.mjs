#!/usr/bin/env node
// 层间依赖检查：把 docs/ARCHITECTURE.md 第 9 节和 docs/UI-ARCHITECTURE.md 第 6 节的规则变成 CI 门禁。
// 只看 import / export ... from 的静态说明符，不解析类型。已知的历史违规记录在 scripts/layer-allowlist.json，
// 新增违规直接失败；修掉一处就从清单里删一处，清单只能缩小。
//
//   node scripts/check-layers.mjs            # 检查
//   node scripts/check-layers.mjs --list     # 列出全部违规（含已放行的），用于更新清单

import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ALLOWLIST = join(root, 'scripts/layer-allowlist.json')
const SOURCE = /\.(ts|tsx|mts|cts|js|mjs)$/
const SKIP_DIRS = new Set(['node_modules', 'dist', 'out', 'build', '.turbo', 'test', 'tests', '__tests__'])
const IMPORT_RE = /(?:^|\n)\s*(?:import|export)\s[^'"\n]*?from\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g

/** 每个包允许依赖的工作区包；没有列出的包名一律不许 */
const WORKSPACE_RULES = {
  'apps/web': ['@monkeyai/protocol', '@monkeyai/host-bridge', '@monkeyai/ui'],
  'apps/desktop': ['@monkeyai/runtime', '@monkeyai/design-provider', '@monkeyai/host-bridge', '@monkeyai/protocol', '@monkeyai/capability-kit'],
  'apps/design-provider': ['@monkeyai/protocol', '@monkeyai/capability-kit'],
  'apps/browser-extension': ['@monkeyai/protocol'],
  'packages/runtime': ['@monkeyai/protocol'],
  'packages/ui': ['@monkeyai/ui'],
  'packages/host-bridge': ['@monkeyai/protocol'],
  'packages/capability-kit': ['@monkeyai/protocol'],
  'packages/contract': ['@monkeyai/protocol'],
  'packages/protocol': [],
}

/** 不许出现的宿主环境依赖：前端和运行时都不能碰 Electron；前端也不能碰 Node 内置模块 */
const NODE_BUILTINS = /^(node:|fs$|path$|os$|child_process$|crypto$|http$|https$|net$|stream$|url$|util$|events$|zlib$|readline$|module$|buffer$|worker_threads$|tty$|process$)/
const ENV_RULES = {
  'apps/browser-extension': [{ test: (s) => s === 'electron' || s.startsWith('electron/') || NODE_BUILTINS.test(s), why: '浏览器扩展不能依赖 Electron 或 Node' }],
  'apps/web': [{ test: (s) => s === 'electron' || s.startsWith('electron/'), why: '前端不知道 Electron 的存在，宿主只经 HostApi' }, { test: (s) => NODE_BUILTINS.test(s), why: '前端在浏览器里运行，不能依赖 Node 内置模块' }],
  'packages/runtime': [
    { test: (s) => s === 'electron' || s.startsWith('electron/'), why: '运行时不 import 任何 Electron 模块（不变量 6）' },
    { test: (s) => s === 'sharp' || s.startsWith('@neplex/'), why: '图像处理归设计能力（apps/design-provider），运行时不带原生图像库' },
  ],
  'apps/design-provider': [{ test: (s) => s === 'electron' || s.startsWith('electron/'), why: '设计能力是普通 Node 进程，不依赖 Electron' }],
  'packages/capability-kit': [{ test: (s) => s === 'electron' || s.startsWith('electron/'), why: '能力工具包与宿主无关' }],
  'packages/contract': [
    { test: (s) => s === 'electron' || s.startsWith('electron/'), why: '契约套件是普通 Node 测试' },
    { test: (s) => /(^|\/)runtime\/src(\/|$)/.test(s), why: '契约套件把 runtime 当黑盒：起进程、经 /acp 与 HTTP 交互，不 import 它的代码' },
  ],
  'packages/ui': [{ test: (s) => s === 'electron' || s.startsWith('electron/'), why: 'UI 包与宿主无关' }, { test: (s) => NODE_BUILTINS.test(s), why: 'UI 包在浏览器里运行' }],
  'packages/protocol': [{ test: (s) => s === 'electron' || s.startsWith('electron/') || NODE_BUILTINS.test(s), why: '契约包只有类型与纯函数' }],
}

/** apps/web 内部分层：依赖只能向下，features 之间不许互相 import；shared 与 services 互为底层，都不能依赖业务层 */
const WEB_LAYERS = ['app', 'pages', 'widgets', 'features', 'entities', 'services', 'shared']
const WEB_ALLOWED = {
  app: WEB_LAYERS,
  pages: ['pages', 'widgets', 'features', 'entities', 'services', 'shared'],
  widgets: ['widgets', 'features', 'entities', 'services', 'shared'],
  features: ['features', 'entities', 'services', 'shared'],
  entities: ['entities', 'services', 'shared'],
  services: ['services', 'shared'],
  shared: ['shared', 'services'],
}

function walk(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) walk(path, out)
    else if (SOURCE.test(entry.name) && !/\.test\.[cm]?[jt]sx?$/.test(entry.name) && !/\.d\.ts$/.test(entry.name)) out.push(path)
  }
  return out
}

function specifiers(source) {
  const out = []
  // electron-vite 的 `?modulePath`、Vite 的 `?raw` 之类后缀不参与判断
  for (const match of source.matchAll(IMPORT_RE)) out.push((match[1] ?? match[2] ?? match[3]).replace(/[?#].*$/, ''))
  return out
}

/** apps/web 内部：把 import 说明符映射到所属层与切片 */
function webTarget(file, spec) {
  const src = join(root, 'apps/web/src')
  let target
  if (spec.startsWith('@/')) target = join(src, spec.slice(2))
  else if (spec.startsWith('.')) target = resolve(dirname(file), spec)
  else return null
  const rel = relative(src, target).split(sep)
  if (rel[0] === '..') return null
  return { layer: rel[0], slice: rel[0] === 'features' ? rel[1] : undefined }
}

function check() {
  const violations = []
  for (const [pkg, allowed] of Object.entries(WORKSPACE_RULES)) {
    const dir = join(root, pkg, 'src')
    for (const file of walk(dir)) {
      const rel = relative(root, file)
      const source = readFileSync(file, 'utf8')
      for (const spec of specifiers(source)) {
        if (spec.startsWith('@monkeyai/')) {
          const name = spec.split('/').slice(0, 2).join('/')
          if (!allowed.includes(name)) violations.push({ file: rel, spec, why: `${pkg} 只能依赖 ${allowed.join('、') || '（无）'}` })
          continue
        }
        for (const rule of ENV_RULES[pkg] ?? []) if (rule.test(spec)) violations.push({ file: rel, spec, why: rule.why })
        if (pkg === 'apps/web') {
          const from = webTarget(file, './' + relative(dirname(file), file).replace(/^$/, '.'))
          const to = webTarget(file, spec)
          if (!from || !to || !WEB_LAYERS.includes(from.layer) || !WEB_LAYERS.includes(to.layer)) continue
          if (!WEB_ALLOWED[from.layer].includes(to.layer)) violations.push({ file: rel, spec, why: `${from.layer} 不能依赖 ${to.layer}（依赖只能向下）` })
          else if (from.layer === 'features' && to.layer === 'features' && from.slice !== to.slice) violations.push({ file: rel, spec, why: `features 之间不许互相 import（${from.slice} → ${to.slice}）` })
        }
      }
    }
  }
  return violations
}

const key = (v) => `${v.file} -> ${v.spec}`
const list = process.argv.includes('--list')
const allow = new Set(existsSync(ALLOWLIST) ? JSON.parse(readFileSync(ALLOWLIST, 'utf8')) : [])
const found = check()
const foundKeys = new Set(found.map(key))
const fresh = found.filter((v) => !allow.has(key(v)))
const stale = [...allow].filter((k) => !foundKeys.has(k))

if (list) {
  for (const v of found) console.log(`${allow.has(key(v)) ? '[已放行] ' : ''}${key(v)}\n    ${v.why}`)
  console.log(`\n共 ${found.length} 处，其中 ${found.length - fresh.length} 处在清单内`)
  process.exit(0)
}
for (const v of fresh) console.error(`层间依赖违规：${key(v)}\n    ${v.why}`)
for (const k of stale) console.error(`清单里的违规已经修掉，请从 scripts/layer-allowlist.json 删除：${k}`)
if (fresh.length || stale.length) {
  console.error(`\n${fresh.length} 处新增违规，${stale.length} 条过期放行。规则见 docs/ARCHITECTURE.md 第 9 节与 docs/UI-ARCHITECTURE.md 第 6 节。`)
  process.exit(1)
}
console.log(`层间依赖检查通过（${found.length} 处历史违规仍在清单内）`)
