/**
 * [INPUT]: 依赖镜像里预置的 Electron OHOS 运行时（${HARMONY_RUNTIME_DIR}）、
 *          apps/desktop/resources/bin/ohos-arm64 下的随包二进制、apps/web/dist 与 apps/desktop/out、
 *          harmony/patches 下的依赖补丁。
 * [OUTPUT]: 把 harmony/ 铺成可直接交给 hvigor 的完整工程：
 *           electron/libs/arm64-v8a 齐全、web_engine 就位、resfile/resources 下是应用产物。
 * [POS]: 鸿蒙打包的 stage 阶段，介于「编译产物」与「assembleHap」之间；
 *        与 electron-builder 在桌面端做的事对应（摆放资源 + 收集生产依赖），但目录结构由鸿蒙工程决定。
 * [PROTOCOL]: 变更时更新此头部，然后检查 harmony/docs/guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMain } from './is-main.mjs'
import { OHOS_LIBS, ohosLibsProblems } from './package-manifest.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** 镜像里预置的 Electron OHOS 运行时；与 Dockerfile.hap-builder 的 HARMONY_RUNTIME_DIR 对应 */
const RUNTIME_ENV = 'HARMONY_RUNTIME_DIR'

/** 随包二进制在 resources/bin/ohos-arm64 下的布局 → 鸿蒙工程里的落点 */
const BINARY_LAYOUT = {
  'monkeyai-runtime': 'electron/libs/arm64-v8a/monkeyai-runtime',
  ohmyagent: 'electron/libs/arm64-v8a/ohmyagent',
  'office-preview-server': 'electron/libs/arm64-v8a/office-preview-server',
  'font_subtitution.yaml': 'electron/libs/arm64-v8a/font_subtitution.yaml',
  rg: 'electron/libs/arm64-v8a/rg',
  'pty.node': 'electron/libs/arm64-v8a/node-pty/pty.node',
  'vectorizer.node': 'electron/libs/arm64-v8a/vectorizer/vectorizer.node',
  'deviceinfo.node': 'electron/libs/arm64-v8a/deviceinfo.node',
  'fileshare.node': 'electron/libs/arm64-v8a/fileshare.node',
}

/**
 * 鸿蒙的 sharp 走 WebAssembly：@img/sharp-wasm32 与它的两个依赖不在 pnpm 树里
 * （不是 sharp 的 optionalDependencies，也不是本仓的直接依赖），由 ohos-sharp-wasm.mjs
 * 单独拉到 .cache，这里整体复制进 HAP。其余 sharp 平台原生产物一律不要。
 */
const SHARP_WASM = {
  root: '.cache/ohos-sharp-wasm/node_modules',
  packages: ['@img/sharp-wasm32', '@emnapi/runtime', 'tslib'],
}
const EXCLUDED = [
  /^@img\/sharp-/,
  /^@neplex\/vectorizer-/,
]

export function harmonyDir(project) { return join(project, 'harmony') }
export function runtimeDir(environment = process.env) {
  const dir = environment[RUNTIME_ENV]?.trim()
  if (!dir) throw new Error(`未设置 ${RUNTIME_ENV}：需要 harmonyos-app-builder 镜像提供 Electron OHOS 运行时`)
  if (!existsSync(join(dir, 'libs'))) throw new Error(`${RUNTIME_ENV}=${dir} 下没有 libs/`)
  if (!existsSync(join(dir, 'web_engine'))) throw new Error(`${RUNTIME_ENV}=${dir} 下没有 web_engine/`)
  return dir
}

function manifest(dir) { return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) }

/**
 * 从 fromDir 解析包的根目录；pnpm 下是 .pnpm/<pkg>@<ver>/node_modules/<pkg>。
 * 不能直接 dirname(require.resolve(name))：包的 exports 通常指向 dist/index.cjs，
 * 那样得到的是 dist/ 而不是包根；而 `<name>/package.json` 又常被 exports 挡住
 * （sharp 就是这种情况，报 ERR_PACKAGE_PATH_NOT_EXPORTED）。
 * 所以从解析结果逐级向上找含 package.json 的目录。
 */
function resolvePackage(fromDir, name) {
  const require = createRequire(join(fromDir, 'package.json'))
  // 1) 正常解析后向上找包根
  let resolved
  for (const spec of [name, `${name}/package.json`, `${name}/package`]) {
    try { resolved = require.resolve(spec); break } catch { /* 试下一个写法 */ }
  }
  if (resolved) {
    // 必须核对 name：包里常有嵌套的 package.json（@modelcontextprotocol/sdk 的
    // dist/cjs/package.json 只声明 "type": "commonjs"，没有 dependencies），
    // 取到那一层会让递归在这里断掉。
    let dir = dirname(resolved)
    while (dir !== dirname(dir)) {
      const candidate = join(dir, 'package.json')
      if (existsSync(candidate)) {
        try { if (manifest(dir).name === name) return dir } catch { /* 结构异常，继续向上 */ }
      }
      dir = dirname(dir)
    }
  }
  // 2) exports 里连 "." 都没导出的包（@img/sharp-wasm32 只导出 ./sharp.node），
  //    按 Node 的目录查找规则手工逐级找 node_modules/<name>
  let dir = fromDir
  while (dir !== dirname(dir)) {
    const candidate = join(dir, 'node_modules', name)
    if (existsSync(join(candidate, 'package.json'))) return candidate
    dir = dirname(dir)
  }
  return null
}

/**
 * 收集应用运行时的生产依赖，返回 { 包名 → 源目录 }。
 * 与 electron-builder 的 node_modules 收集等价，但显式剪掉鸿蒙用不到的平台原生产物：
 * sharp 走 wasm，vectorizer 用自编译的 .node（见 patches/vectorizer-ohos-libs-path.patch）。
 */
export function collectRuntimeDependencies(project) {
  const entry = join(project, 'apps/desktop/package.json')
  const collected = new Map()
  const queue = Object.keys(manifest(dirname(entry)).dependencies ?? {}).map(name => ({ name, from: dirname(entry) }))

  while (queue.length) {
    const { name, from } = queue.shift()
    if (collected.has(name)) continue
    if (EXCLUDED.some(pattern => pattern.test(name))) continue
    const dir = resolvePackage(from, name)
    if (!dir) throw new Error(`解析不到依赖 ${name}（从 ${from} 出发）：先执行 pnpm install`)
    collected.set(name, dir)
    const deps = manifest(dir).dependencies ?? {}
    for (const dep of Object.keys(deps)) queue.push({ name: dep, from: dir })
  }
  return collected
}

/** 目录里最新的文件修改时间；不存在时返回 0 */
function newestMtime(dir) {
  if (!existsSync(dir)) return 0
  let newest = 0
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name)
      if (entry.isDirectory()) walk(path)
      else {
        const { mtimeMs } = statSync(path)
        if (mtimeMs > newest) newest = mtimeMs
      }
    }
  }
  walk(dir)
  return newest
}

/**
 * 产物必须比源码新：`pnpm --filter … build` 才会把源码变化写进 out/ 与 dist/。
 * 忘了重建时 seed 会安静地打包上一次的产物 —— 表现为改动「明明改了但设备上没生效」，
 * 排查成本很高（真机上只能看到旧行为），所以在这里硬失败。
 */
function assertFresh(project, product, source, hint) {
  if (!existsSync(product)) return
  const builtAt = newestMtime(product)
  const sourceAt = newestMtime(source)
  if (sourceAt <= builtAt) return
  const delta = Math.round((sourceAt - builtAt) / 1000)
  throw new Error(
    `${relative(project, product)} 比源码旧 ${delta} 秒，改动不会出现在包里。\n` +
    `  源码：${relative(project, source)}\n` +
    `  先执行：${hint}`,
  )
}

function copyTree(from, to) {
  rmSync(to, { recursive: true, force: true })
  mkdirSync(dirname(to), { recursive: true })
  cpSync(from, to, { recursive: true, dereference: true })
}

/**
 * 铺运行时：libs 与 web_engine 两份都从镜像来。
 * web_engine 含 src/main/resources/resfile 的 Chromium 资源（icudtl.dat、*.pak、locales），
 * 但不含 resources/ —— 那是应用产物，由下面的步骤生成。
 */
function seedRuntime(project, environment) {
  const source = runtimeDir(environment)
  const harmony = harmonyDir(project)

  const libs = join(harmony, 'electron/libs/arm64-v8a')
  mkdirSync(libs, { recursive: true })
  for (const entry of readdirSync(join(source, 'libs'))) {
    cpSync(join(source, 'libs', entry), join(libs, entry), { recursive: true, dereference: true })
  }
  console.log(`  libs：来自镜像（${readdirSync(join(source, 'libs')).length} 个文件）`)

  const webEngine = join(source, 'web_engine')
  // 独占子目录整体替换；web_engine 是官方原样代码，仓库里不保存
  copyTree(webEngine, join(harmony, 'web_engine'))
  console.log(`  web_engine：来自镜像（${readdirSync(webEngine).length} 个顶层条目）`)
}

/**
 * 鸿蒙工程里 web_engine 的权限声明来自镜像里的官方版本。这些对 MonkeyAI 没有意义：
 * 三个目录权限（应用只用自己沙箱内的目录）、系统悬浮窗（Tray 由 StatusBarExtension 承担）、
 * 相机（不做拍照，附件从文件选择器来）、跨设备数据同步（不做接续）。
 *
 * 删它们有三个实际收益：
 *   - READ_WRITE_DESKTOP_DIRECTORY / SYSTEM_FLOAT_WINDOW 是 system_basic，apl=normal 的
 *     Profile 带它们会装不上（9568289）；hvigor 目前会按 apl 过滤，但换 Profile 就变了
 *   - 下载/文档目录是 user_grant，装好后会多两次授权弹窗
 *   - CAMERA 与 DISTRIBUTED_DATASYNC 是 user_grant，应用上架审核要求 reason 与 usedScene
 *     齐备，用不到的权限直接删掉比编一段用途更干净
 * 其余权限保持官方声明，避免与 ELECTRON 适配层的实际调用对不上。
 */
const DROPPED_PERMISSIONS = [
  // 三个目录权限：MonkeyAI 只用自己沙箱内的目录，不往桌面/下载/文档写文件
  'ohos.permission.READ_WRITE_DESKTOP_DIRECTORY',
  'ohos.permission.READ_WRITE_DOWNLOAD_DIRECTORY',
  'ohos.permission.READ_WRITE_DOCUMENTS_DIRECTORY',
  // 悬浮窗：Electron 的 Tray / 独立提示框在鸿蒙上由 StatusBarExtension 承担，
  // 不依赖系统悬浮窗；它是 system_basic，apl=normal 时本来会被 hvigor 过滤，
  // 但换成带 ACL 的 Profile 就会真的生效，这里显式去掉，行为不随 Profile 变化
  'ohos.permission.SYSTEM_FLOAT_WINDOW',
  // 相机：MonkeyAI 没有拍照或扫码入口，附件全部经文件选择器或拖拽
  'ohos.permission.CAMERA',
  // 跨设备数据同步：虽声明了 continuable，但没有对接接续，不需要这条权限
  'ohos.permission.DISTRIBUTED_DATASYNC',
]

/**
 * 需要保留、但必须补全 reason 与 usedScene 的 user_grant 权限。
 *
 * 上架审核要求 user_grant 权限同时给出「为什么用」（reason）和「谁在什么时机用」
 * （usedScene），官方声明里这两条只有 reason、没有 usedScene，而且 reason 文案是
 * 「xxx requires user_grant permission」这种占位串，会被打回。
 * abilities 必须写应用里真实存在的 UIAbility：语音输入与剪贴板读写都发生在主窗口。
 */
const SCENED_PERMISSIONS = {
  'ohos.permission.MICROPHONE': 'microphone',
  'ohos.permission.READ_PASTEBOARD': 'access_pasteboard',
}

/** usedScene 固定指向申请这些权限的组件；主窗口是 EntryAbility */
const SCENE_ABILITY = 'EntryAbility'

/**
 * 权限理由文案，三种语言各一份。审核按「用于某事」的句式要求，且不超过 256 字符
 * （建议 36 个中文字符以内）。
 */
const PERMISSION_REASONS = {
  microphone: {
    base: 'Used for voice input.',
    'en_US': 'Used for voice input.',
    'zh_CN': '用于语音输入。',
  },
  access_pasteboard: {
    base: 'Used to paste content you copy while editing documents.',
    'en_US': 'Used to paste content you copy while editing documents.',
    'zh_CN': '用于在编辑文档时粘贴你复制的内容。',
  },
}

/**
 * 定位「声明了指定 name 的那个对象」在文本里的范围（含前面的缩进与后面的逗号）。
 * module.json5 允许注释、对象里还嵌套 usedScene，所以不能用简单正则：
 * 先定位 name，再向左找对象起始的 `{`，然后做括号平衡找到配对的 `}`。
 * 找不到时返回 undefined。
 */
function findPermissionSpan(text, permission) {
  const marker = `"${permission}"`
  const at = text.indexOf(marker)
  if (at < 0) return undefined

  // 向左找这个对象的 `{`：中间只允许出现 "name"、"：" 与空白
  const open = text.lastIndexOf('{', at)
  if (open < 0 || !/^\s*"name"\s*:\s*$/.test(text.slice(open + 1, at))) {
    throw new Error(`${permission} 的声明结构与预期不符，无法安全改写`)
  }

  // 从 open 开始做括号平衡，跳过字符串字面量
  let depth = 0
  let inString = false
  let escaped = false
  let close = -1
  for (let i = open; i < text.length; i++) {
    const ch = text[i]
    if (escaped) { escaped = false; continue }
    if (ch === '\\') { escaped = true; continue }
    if (ch === '"') { inString = !inString; continue }
    if (inString) continue
    if (ch === '{') depth++
    else if (ch === '}' && --depth === 0) { close = i; break }
  }
  if (close < 0) throw new Error(`${permission} 的对象没有配对的 }`)

  // 连同前面的缩进与后面的逗号一起纳入范围
  let start = open
  while (start > 0 && (text[start - 1] === ' ' || text[start - 1] === '\t')) start--
  if (text[start - 1] === '\n') start--
  let end = close + 1
  if (text[end] === ',') end++
  return { start, end }
}

/** 删掉指定权限的整个声明；不存在时原样返回 */
function removePermissionObject(text, permission) {
  const span = findPermissionSpan(text, permission)
  if (!span) return { text, removed: false }
  return { text: text.slice(0, span.start) + text.slice(span.end), removed: true }
}

/**
 * 把指定权限重写成带 reason 与 usedScene 的完整声明。
 * 用扫描器找到整个对象再整体替换，不依赖原声明的字段顺序和缩进。
 */
function setPermissionScene(text, permission, reasonName, ability) {
  const span = findPermissionSpan(text, permission)
  if (!span) return { text, updated: false }
  // span 含前导换行与结尾逗号，所以这里的首尾正好补回一个换行和一个逗号
  const declaration = [
    '',
    '      {',
    `        "name": "${permission}",`,
    `        "reason": "$string:${reasonName}",`,
    '        "usedScene": {',
    '          "abilities": [',
    `            "${ability}"`,
    '          ],',
    '          "when": "inuse"',
    '        }',
    '      },',
  ].join('\n')
  return { text: text.slice(0, span.start) + declaration + text.slice(span.end), updated: true }
}

/**
 * 把三种语言的 reason 文案写进各自 locale 的 string.json。
 * module.json5 的 reason 只能引用资源，上架审核会分别检查每种语言。
 * 文件是严格 JSON（无注释），可以整体读写；顺序由 JSON.parse 保留。
 */
function writePermissionReasons(project, updated) {
  const root = join(harmonyDir(project), 'web_engine/src/main/resources')
  for (const [name, values] of Object.entries(updated)) {
    for (const [locale, value] of Object.entries(values)) {
      const file = join(root, locale, 'element/string.json')
      if (!existsSync(file)) continue
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      const entry = parsed.string.find(item => item.name === name)
      if (!entry) {
        // 缺了资源就补一条，避免 reason 引用到不存在的 name
        parsed.string.push({ name, value })
      } else {
        entry.value = value
      }
      writeFileSync(file, JSON.stringify(parsed, null, 2) + '\n')
    }
  }
}

export function vendorPermissions(project) {
  const file = join(harmonyDir(project), 'web_engine/src/main/module.json5')
  if (!existsSync(file)) throw new Error(`找不到 ${file}：先铺 web_engine`)
  // 镜像里的 module.json5 是 CRLF，统一成 LF 再改写：扫描器按 \n 找行首，
  // 混着 \r 会把对象之间的换行吞成一行（JSON5 不在乎，但读起来一团糟）。
  let text = readFileSync(file, 'utf8').replace(/\r\n/g, '\n')

  const removed = []
  for (const permission of DROPPED_PERMISSIONS) {
    const result = removePermissionObject(text, permission)
    text = result.text
    if (result.removed) removed.push(permission)
  }

  // 留下的 user_grant 权限补 usedScene：没有它，上架审核会判定「权限清单必须指定」
  const scened = []
  const reasons = {}
  for (const [permission, reasonName] of Object.entries(SCENED_PERMISSIONS)) {
    const result = setPermissionScene(text, permission, reasonName, SCENE_ABILITY)
    text = result.text
    if (!result.updated) continue
    scened.push(permission)
    reasons[reasonName] = PERMISSION_REASONS[reasonName]
  }

  writeFileSync(file, text)
  console.log(`  web_engine 权限：移除 ${removed.length ? removed.map(shortPermission).join(', ') : '（无）'}`)
  console.log(`  web_engine 权限：补 usedScene ${scened.length ? scened.map(shortPermission).join(', ') : '（无）'}`)
  if (Object.keys(reasons).length) writePermissionReasons(project, reasons)
}

/** 日志里去掉 ohos.permission. 前缀，一行放得下 *//** 日志里去掉 ohos.permission. 前缀，一行放得下 */
function shortPermission(name) {
  return name.replace('ohos.permission.', '')
}

function seedBinaries(project) {
  const source = join(project, 'apps/desktop/resources/bin/ohos-arm64')
  if (!existsSync(source)) {
    throw new Error(`找不到 ${source}：先运行 engine / runtime-go / office-preview-server / ohos-native-node-bin / ohos-ripgrep`)
  }
  const harmony = harmonyDir(project)
  for (const [name, destination] of Object.entries(BINARY_LAYOUT)) {
    const from = join(source, name)
    if (!existsSync(from)) throw new Error(`${source} 下缺少 ${name}`)
    const to = join(harmony, destination)
    mkdirSync(dirname(to), { recursive: true })
    cpSync(from, to, { dereference: true })
  }
  console.log(`  随包二进制：${Object.keys(BINARY_LAYOUT).length} 个已铺入 libs`)
}

/**
 * 应用本体：out/ + launcher + 生产依赖 + package.json。
 * 鸿蒙的 process.resourcesPath 指向 resfile/resources，应用本体在其下 app/。
 */
function seedApp(project) {
  const harmony = harmonyDir(project)
  const app = join(harmony, 'web_engine/src/main/resources/resfile/resources/app')
  const out = join(project, 'apps/desktop/out')
  if (!existsSync(out)) throw new Error(`找不到 ${out}：先运行 pnpm --filter @monkeyai/desktop build`)
  assertFresh(project, out, join(project, 'apps/desktop/src'), 'pnpm --filter @monkeyai/desktop build')

  rmSync(app, { recursive: true, force: true })
  mkdirSync(app, { recursive: true })

  // 主进程/preload 产物
  cpSync(out, join(app, 'out'), { recursive: true })
  // 启动引导层：package.json 的 main 指向 bootstrap.js
  for (const name of ['bootstrap.js', 'shim.js']) {
    cpSync(join(harmony, 'launcher', name), join(app, name), { dereference: true })
  }
  // package.json：main 改成 bootstrap.js，其余保持 desktop 的定义（版本、依赖名）
  const desktop = manifest(join(project, 'apps/desktop'))
  writeFileSync(join(app, 'package.json'), JSON.stringify({ ...desktop, main: './bootstrap.js' }, null, 2) + '\n')

  // 生产依赖展平复制；pnpm 的软链结构在 resfile 里不可靠，全部 dereference
  const dependencies = collectRuntimeDependencies(project)
  const modules = join(app, 'node_modules')
  mkdirSync(modules, { recursive: true })
  for (const [name, dir] of dependencies) {
    const to = join(modules, name)
    mkdirSync(dirname(to), { recursive: true })
    cpSync(dir, to, { recursive: true, dereference: true })
  }
  // sharp 的 wasm 三件套：不在 pnpm 树里，从 .cache 复制
  const wasmRoot = join(project, SHARP_WASM.root)
  if (!existsSync(wasmRoot)) throw new Error(`找不到 ${wasmRoot}：先运行 node scripts/ohos-sharp-wasm.mjs`)
  for (const name of SHARP_WASM.packages) {
    const from = join(wasmRoot, name)
    if (!existsSync(from)) throw new Error(`${wasmRoot} 下缺少 ${name}：重新运行 ohos-sharp-wasm.mjs`)
    const to = join(modules, name)
    mkdirSync(dirname(to), { recursive: true })
    cpSync(from, to, { recursive: true, dereference: true })
  }
  console.log(`  app：${Object.keys(desktop.dependencies ?? {}).length} 个直接依赖，展开后 ${dependencies.size} 个包 + sharp wasm ${SHARP_WASM.packages.length} 个`)
  return app
}

/**
 * 与 electron-builder.yml 的 extraResources 对齐：桌面端靠它把资源装进 Resources/，
 * 鸿蒙没有 electron-builder，这里逐条复现，包括过滤规则。
 */
function seedWeb(project) {
  const harmony = harmonyDir(project)
  const resources = join(harmony, 'web_engine/src/main/resources/resfile/resources')
  const desktopResources = join(project, 'apps/desktop/resources')

  const dist = join(project, 'apps/web/dist')
  if (!existsSync(dist)) throw new Error(`找不到 ${dist}：先运行 pnpm --filter @monkeyai/web build`)
  assertFresh(project, dist, join(project, 'apps/web/src'), 'pnpm --filter @monkeyai/web build')
  copyTree(dist, join(resources, 'web'))

  // 托盘图标与窗口图标：运行时按路径读取
  copyTree(join(desktopResources, 'tray'), join(resources, 'tray'))
  cpSync(join(desktopResources, 'icon.png'), join(resources, 'icon.png'), { dereference: true })

  // 浏览器控制扩展：主进程按 Resources/browser-extension 找它，缺了浏览器能力恒为不可用
  const extension = join(project, 'apps/browser-extension/dist')
  if (!existsSync(extension)) throw new Error(`找不到 ${extension}：先运行 pnpm browser:prepare`)
  copyTree(extension, join(resources, 'browser-extension'))

  // 随包字体：仓库不带字体文件，有才收，且只收字体（与 electron-builder 的 filter 一致）
  const fonts = join(desktopResources, 'fonts')
  if (existsSync(fonts)) {
    const files = readdirSync(fonts).filter(name => /\.(ttf|otf|ttc)$/i.test(name))
    if (files.length) {
      const target = join(resources, 'fonts')
      mkdirSync(target, { recursive: true })
      for (const name of files) cpSync(join(fonts, name), join(target, name), { dereference: true })
      console.log(`  fonts：${files.length} 个字体文件`)
    }
  }

  // 设计能力专家包：排除单测、Python 缓存和系统文件（与 electron-builder 的 filter 一致）
  const expert = join(project, 'packages/design-expert')
  if (existsSync(expert)) {
    const target = join(resources, 'design-expert')
    copyTree(expert, target)
    let pruned = 0
    const prune = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name)
        if (entry.isDirectory()) {
          if (entry.name === '__pycache__') { rmSync(path, { recursive: true, force: true }); pruned++ }
          else prune(path)
        } else if (/\.test\./.test(entry.name) || entry.name === '.DS_Store' || entry.name === '.gitkeep') {
          rmSync(path, { force: true })
          pruned++
        }
      }
    }
    prune(target)
    if (pruned) console.log(`  design-expert：排除 ${pruned} 个单测/缓存文件`)
  }

  console.log('  web / tray / icon / browser-extension / fonts / design-expert 已铺入 resources')
}

/** 按 harmony/patches 里的顺序应用依赖补丁；已应用则跳过，上下文不匹配立即失败 */
export function applyPatches(project, appDir) {
  const patchDir = join(harmonyDir(project), 'patches')
  const patches = readdirSync(patchDir).filter(name => name.endsWith('.patch')).sort()
  if (patches.length === 0) throw new Error(`${patchDir} 下没有 .patch 文件`)

  const git = (args) => execFileSync('git', args, { cwd: appDir, stdio: 'pipe' })
  for (const name of patches) {
    const file = join(patchDir, name)
    let applied = false
    try { git(['apply', '-p1', '--reverse', '--check', file]); applied = true } catch { /* 未应用 */ }
    if (applied) { console.log(`  ${name} 已应用`); continue }
    try {
      git(['apply', '-p1', '--check', file])
    } catch (error) {
      throw new Error(`${name} 无法应用（依赖版本可能变了）：\n${String(error.stderr || error.message).trim()}\n` +
        '确认上游是否已修复该问题，再更新 harmony/patches/ 里的补丁。')
    }
    git(['apply', '-p1', file])
    console.log(`  ${name} 已应用`)
  }
  return patches.length
}

/** libs 清单校验：少一个就装上起不来，多一个是上次构建的残留 */
export function verifyLibs(project) {
  const problems = ohosLibsProblems(join(harmonyDir(project), 'electron/libs/arm64-v8a'))
  if (problems.length) throw new Error(`libs 与清单不符（期望 ${OHOS_LIBS.length} 项）：\n  ${problems.join('\n  ')}`)
  console.log(`  libs 清单核对通过（${OHOS_LIBS.length} 项）`)
}

export function seedHarmonyProject(project, { environment = process.env } = {}) {
  console.log('stage：铺 Electron OHOS 运行时')
  seedRuntime(project, environment)
  console.log('stage：裁剪 web_engine 权限')
  vendorPermissions(project)
  console.log('stage：铺随包二进制')
  seedBinaries(project)
  console.log('stage：铺应用产物')
  const app = seedApp(project)
  seedWeb(project)
  console.log('stage：应用依赖补丁')
  const count = applyPatches(project, app)
  console.log(`stage：核对（${count} 个补丁）`)
  verifyLibs(project)
  return harmonyDir(project)
}

if (isMain(import.meta.url)) {
  const dir = seedHarmonyProject(root)
  console.log(`\n完成：${relative(root, dir)}/ 已就绪`)
}
