#!/usr/bin/env node
/**
 * [INPUT]: 依赖 oem/<brand>/brand.json、图标与背景素材、sharp 与 mobile 的 markdown-it。
 * [OUTPUT]: 校验 profile；按平台生成桌面注入产物、原地写入手机三端原生资源；可还原。
 * [POS]: OEM 注入的唯一入口；桌面只写 oem/generated，手机写 tracked 文件并配 verify/restore。
 * [PROTOCOL]: 变更时更新此头部，然后检查 docs/research/CLIENT-BRANDING/ 与 guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import sharp from 'sharp'
import { isMain } from './is-main.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const OEM_ROOT = join(ROOT, 'oem')
const loadDesktop = createRequire(join(ROOT, 'apps/desktop/package.json'))
const { load: loadYaml, dump: dumpYaml } = loadDesktop('js-yaml')

const TARGETS = ['profile', 'desktop', 'android', 'ios', 'harmony', 'mobile', 'all']

export function profileDirectory(brand) {
  return join(OEM_ROOT, brand)
}

export function generatedDirectory(brand) {
  return join(OEM_ROOT, 'generated', brand)
}

export function readBrand(brand) {
  const dir = profileDirectory(brand)
  const file = join(dir, 'brand.json')
  if (!existsSync(file)) throw new Error('找不到 profile：' + relative(ROOT, file))
  let data
  try { data = JSON.parse(readFileSync(file, 'utf8')) } catch (error) { throw new Error('brand.json 不是合法 JSON：' + error.message) }
  return { dir, data }
}

export function listBrands() {
  if (!existsSync(OEM_ROOT)) return []
  return readdirSync(OEM_ROOT, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name !== 'generated' && existsSync(join(OEM_ROOT, entry.name, 'brand.json')))
    .map(entry => entry.name)
    .sort()
}
const isHex = value => typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)
const isText = value => typeof value === 'string' && value.trim() !== ''
const TEMPLATE_UNSAFE = /["{}$]|[\u0000-\u001f]/

export function urlProblems(value, label) {
  const problems = []
  let url
  try { url = new URL(value) } catch { return [label + ' 不是合法 URL：' + value] }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) problems.push(label + ' 必须是 HTTPS（仅本机回环允许 http）')
  if (url.username || url.password) problems.push(label + ' 不能带用户名或密码')
  if (url.search || url.hash) problems.push(label + ' 不能带查询参数或片段')
  return problems
}
/**
 * support 的 Markdown 语法检查器。
 *
 * 用手机端实际在用的那个 markdown-it（mobile/node_modules）做基准，因为：
 * - 手机 convert() 只认固定的一组块级 token，其余直接丢弃——这是真实的兼容性风险；
 * - 桌面端用 markstream，比这更宽容，不需要按手机的尺度卡。
 *
 * 桌面打包 job 只装根依赖，那里拿不到 mobile 的解析器；此时**跳过语法检查**
 * 而不是报错，也不是为此在根目录再装一份（版本必然与手机漂移，检查就失去意义）。
 * 结构与素材校验在任何环境都照做。
 */
let markdownItCache
let markdownItLoaded = false
function markdownIt() {
  if (markdownItLoaded) return markdownItCache
  markdownItLoaded = true
  try {
    markdownItCache = createRequire(join(ROOT, 'mobile/package.json'))('markdown-it')
  } catch {
    markdownItCache = null
  }
  return markdownItCache
}

export function supportCheckerAvailable() {
  return markdownIt() !== null
}

/** 手机端 convert() 支持的块级语法；不在这里的会被静默丢弃。 */
const MOBILE_BLOCKS = '段落、标题、代码块、列表、引用、表格'

const ALLOWED_TOKENS = new Set([
  'paragraph', 'text', 'strong', 'em', 's', 'code_inline', 'link', 'inline',
  'table', 'thead', 'tbody', 'tr', 'th', 'td',
  'bullet_list', 'ordered_list', 'list_item',
  'heading', 'blockquote', 'fence', 'code_block', 'softbreak', 'hardbreak',
  'paragraph_open', 'paragraph_close', 'strong_open', 'strong_close',
  'em_open', 'em_close', 's_open', 's_close', 'link_open', 'link_close',
  'table_open', 'table_close', 'thead_open', 'thead_close', 'tbody_open', 'tbody_close',
  'tr_open', 'tr_close', 'th_open', 'th_close', 'td_open', 'td_close',
  'bullet_list_open', 'bullet_list_close', 'ordered_list_open', 'ordered_list_close',
  'list_item_open', 'list_item_close', 'heading_open', 'heading_close',
  'blockquote_open', 'blockquote_close',
])

export function supportProblems(text, label) {
  const problems = []
  if (typeof text !== 'string') return [label + ' 不是字符串']
  if (Buffer.byteLength(text, 'utf8') > 8192) problems.push(label + ' 超过 8 KiB')
  const MarkdownIt = markdownIt()
  // 没有解析器时只做长度检查：宁可不查，也不用一个和线上不一致的实现查。
  if (!MarkdownIt) return problems
  const md = new MarkdownIt({ html: false, linkify: false })
  for (const token of md.parse(text, {})) {
    // 图片、行内链接、行内代码都在 inline 的 children 里：只看顶层会漏掉整类语法。
    for (const each of [token, ...(token.children ?? [])]) {
      if (each.type === 'hr') {
        problems.push(label + ' 含分隔线：手机端不渲染 hr，会整块消失（可用的块级语法只有' + MOBILE_BLOCKS + '）')
        continue
      }
      if (!ALLOWED_TOKENS.has(each.type)) problems.push(label + ' 含手机端不支持的语法：' + each.type + '（可用：' + MOBILE_BLOCKS + '）')
      if (each.type === 'heading_open' && Number(each.tag.slice(1)) > 3) problems.push(label + ' 标题层级超过 3')
      if (each.type === 'link_open') {
        const href = each.attrGet('href') || ''
        // 两端的点击都只放行 http(s)：桌面 shell:openExternal 会拒绝其它协议，手机 Linking 同样失败。
        if (!/^https?:\/\//i.test(href)) problems.push(label + ' 的链接不是 http(s)，点击不会打开：' + href)
      }
    }
  }
  return problems
}

async function imageProblems(file, { size, alpha, transparent }) {
  const problems = []
  if (!existsSync(file)) return ['缺少素材：' + relative(ROOT, file)]
  const meta = await sharp(file).metadata()
  if (size && (meta.width !== size || meta.height !== size)) problems.push(basename(file) + ' 必须是 ' + size + 'x' + size + '，实际 ' + meta.width + 'x' + meta.height)
  if (alpha === true && !meta.hasAlpha) problems.push(basename(file) + ' 必须有 alpha 通道')
  if (alpha === false && meta.hasAlpha) problems.push(basename(file) + ' 不能带 alpha 通道')
  if (transparent) {
    const stats = await sharp(file).stats()
    if (stats.channels[3] && stats.channels[3].min !== 0) problems.push(basename(file) + ' 必须有透明区域')
  }
  return problems
}

export async function verifyProfile(brand, { strict = false } = {}) {
  const { dir, data } = readBrand(brand)
  const problems = []
  const warnings = []

  if (data.schema !== 1) problems.push('schema 必须是 1')
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(String(data.id || ''))) problems.push('id 只能用小写字母、数字、下划线或连字符')
  if (data.id !== brand) problems.push('id (' + data.id + ') 与目录名 (' + brand + ') 不一致')

  for (const lang of ['zh', 'en']) {
    if (!isText(data.names?.[lang])) problems.push('names.' + lang + ' 必填')
    for (const key of ['tagline', 'team']) {
      const value = data[key]?.[lang]
      if (value === undefined || value === null) continue
      if (typeof value !== 'string') { problems.push(key + '.' + lang + ' 必须是字符串'); continue }
      if (value && TEMPLATE_UNSAFE.test(value)) problems.push(key + '.' + lang + ' 含引号、美元符号、花括号或控制字符')
      if (key === 'tagline' && value.length > 48) problems.push('tagline.' + lang + ' 超过 48 字符')
      if (key === 'team' && value.length > 64) problems.push('team.' + lang + ' 超过 64 字符')
    }
    if (isText(data.names?.[lang]) && data.names[lang].length > 32) problems.push('names.' + lang + ' 超过 32 字符')
    if (isText(data.names?.[lang]) && TEMPLATE_UNSAFE.test(data.names[lang])) problems.push('names.' + lang + ' 含引号、美元符号、花括号或控制字符')
    if (isText(data.team?.[lang]) && data.team[lang] === data.names?.[lang]) warnings.push('team.' + lang + ' 与产品名相同，界面会出现「产品名 · 产品名」')
  }

  if (data.identity?.inherit !== true) warnings.push('identity.inherit 不是 true：本版本按继承处理，不改 appId')

  if (strict) {
    if (data.accent !== null && data.accent !== undefined && !isHex(data.accent)) problems.push('accent 必须是 #rrggbb')
    if (data.support) {
      for (const lang of ['zh', 'en']) {
        const text = data.support[lang]
        if (text === undefined || text === null || text === '') continue
        problems.push(...supportProblems(text, 'support.' + lang))
      }
      // 语法检查要用手机端的解析器；没有时明确说出来，别让人误以为已经查过。
      if ((isText(data.support.zh) || isText(data.support.en)) && !supportCheckerAvailable()) {
        warnings.push('未安装 mobile 依赖，已跳过 support 的 Markdown 语法检查（只校验了长度）；改用 --target mobile 前请先 pnpm --dir mobile install')
      }
      if (isText(data.support.zh) && !isText(data.support.en)) warnings.push('只提供了 support.zh，英文界面回退内置联系卡片')
      if (isText(data.support.en) && !isText(data.support.zh)) warnings.push('只提供了 support.en，中文界面回退内置联系卡片')
    }
    if (data.server?.url) problems.push(...urlProblems(data.server.url, 'server.url'))
    if (data.update?.url) {
      problems.push(...urlProblems(data.update.url, 'update.url'))
      if (/\/release(?:-(?:android|ios|harmonyos))?\.json\/?$/.test(new URL(data.update.url).pathname)) problems.push('update.url 必须是目录，不能带 release*.json')
    }
    problems.push(...await imageProblems(join(dir, 'icon-1024.png'), { size: 1024, alpha: true }))
    problems.push(...await imageProblems(join(dir, 'icon-foreground.png'), { size: 1024, alpha: true, transparent: true }))
    problems.push(...await imageProblems(join(dir, 'icon-background.png'), { size: 1024, alpha: false }))
    if (data.background) {
      if (!data.background.file) problems.push('background.file 必填')
      else {
        const file = join(dir, data.background.file)
        if (!existsSync(file)) problems.push('缺少背景图：' + data.background.file)
        else {
          const meta = await sharp(file).metadata()
          if (Math.max(meta.width, meta.height) > 1600) problems.push('背景图长边不能超过 1600，实际 ' + Math.max(meta.width, meta.height))
          if (statSync(file).size > 1400000) problems.push('背景图不能超过 1.4 MB')
        }
      }
      const { opacity, blur } = data.background
      if (opacity !== undefined && !(opacity >= 0 && opacity <= 100)) problems.push('background.opacity 必须在 0-100')
      if (blur !== undefined && !(blur >= 0 && blur <= 20)) problems.push('background.blur 必须在 0-20')
    }
  }
  return { problems, warnings, data, dir }
}

/** 前端/主进程消费的规范化值；桌面与手机共用同一份形状。 */
export function brandConstants(data) {
  return {
    id: data.id,
    names: { 'zh-CN': data.names.zh, 'en-US': data.names.en },
    tagline: { zh: data.tagline?.zh ?? '', en: data.tagline?.en ?? '' },
    // Linux .desktop 的 Comment 是应用菜单副标题；现网文案与 tagline 不一致，单独保留。
    comment: { zh: data.comment?.zh ?? '', en: data.comment?.en ?? '' },
    team: { zh: data.team?.zh ?? '', en: data.team?.en ?? '' },
    accent: data.accent ?? null,
    allowUserAccent: data.allowUserAccent !== false,
    allowUserBackground: data.allowUserBackground !== false,
    winkLogo: data.winkLogo !== false,
    serverUrl: data.server?.url ?? null,
    updateUrl: data.update?.url ?? null,
    support: data.support ? { zh: data.support.zh ?? '', en: data.support.en ?? '' } : null,
    background: data.background ? { opacity: data.background.opacity ?? 25, blur: data.background.blur ?? 3, hasImage: true } : null,
  }
}

/** 从源图取实心方块（按 alpha 找包围盒），供各平台图标派生。 */
async function tileBuffer(source, size) {
  const { data, info } = await sharp(source).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const { width: W, height: H } = info
  let minX = W, minY = H, maxX = -1, maxY = -1
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (data[(y * W + x) * 4 + 3] > 16) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }
  if (maxX < 0) throw new Error('图标源图没有可见像素：' + basename(source))
  const side = Math.min(maxX - minX + 1, maxY - minY + 1)
  return sharp(data, { raw: { width: W, height: H, channels: 4 } })
    .extract({ left: minX, top: minY, width: side, height: side })
    .resize(size, size, { kernel: 'lanczos3' })
    .png({ compressionLevel: 9 })
    .toBuffer()
}

async function writeDesktopIcons(brand, dir) {
  const out = join(dir, 'icons')
  mkdirSync(join(out, 'tray'), { recursive: true })
  const source = join(profileDirectory(brand), 'icon-1024.png')
  await sharp(await tileBuffer(source, 1024)).toFile(join(out, 'icon.png'))
  await sharp(await tileBuffer(source, 256)).toFile(join(out, 'icon-linux.png'))
  const macContent = Math.round(1024 * (824 / 1024))
  await sharp({ create: { width: 1024, height: 1024, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: await tileBuffer(source, macContent), left: (1024 - macContent) / 2, top: (1024 - macContent) / 2 }])
    .png({ compressionLevel: 9 })
    .toFile(join(out, 'icon-mac.png'))
  await sharp(await tileBuffer(source, 18)).toFile(join(out, 'tray', 'tray.png'))
  await sharp(await tileBuffer(source, 36)).toFile(join(out, 'tray', 'tray@2x.png'))
  return out
}

/**
 * 生成 macOS 图标。
 *
 * iconutil 要求目录名以 .iconset 结尾，且每个尺寸要 icon_NxN.png 与 icon_NxN@2x.png；
 * 缺任一项它会拒绝整个目录。只在 macOS 上有 iconutil，其它平台返回 false，由 mac 打包时补。
 */
async function writeMacIcns(dir, iconsDir) {
  const iconset = join(dir, 'icon.iconset')
  rmSync(iconset, { recursive: true, force: true })
  mkdirSync(iconset, { recursive: true })
  const source = join(iconsDir, 'icon-mac.png')
  for (const size of [16, 32, 128, 256, 512]) {
    await sharp(source).resize(size, size).png().toFile(join(iconset, 'icon_' + size + 'x' + size + '.png'))
    await sharp(source).resize(size * 2, size * 2).png().toFile(join(iconset, 'icon_' + size + 'x' + size + '@2x.png'))
  }
  const target = join(iconsDir, 'icon-mac.icns')
  try {
    execFileSync('iconutil', ['-c', 'icns', iconset, '-o', target], { stdio: 'pipe' })
  } catch (error) {
    // ENOENT 才是「这台机器没有 iconutil」；其它错误（目录结构不对、磁盘满）必须报出来，
    // 否则 macOS 上也会被当成「没有 iconutil」，排查时完全看不出真正原因。
    if (error.code === 'ENOENT') return false
    const detail = String(error.stderr ?? '').trim() || error.message
    throw new Error('iconutil 生成 macOS 图标失败：' + detail)
  } finally {
    rmSync(iconset, { recursive: true, force: true })
  }
  if (!existsSync(target)) throw new Error('iconutil 没有产出 ' + relative(ROOT, target))
  return true
}

function writeInfoPlistStrings(file, name) {
  const content = [
    '/*',
    ' * [INPUT]: 依赖 electron-builder.yml 将本文件复制到 zh_CN.lproj 和 zh_TW.lproj；LSHasLocalizedDisplayName 启用 Finder 本地化名称。',
    ' * [OUTPUT]: 由 scripts/oem.mjs 按 OEM profile 生成的中文显示名，同时覆盖 CFBundleDisplayName 与 CFBundleName。',
    ' * [POS]: 生成产物，不要手改；改品牌请改 oem/<id>/brand.json。',
    ' */',
    '"CFBundleDisplayName" = "' + name + '";',
    '"CFBundleName" = "' + name + '";',
    '',
  ].join(String.fromCharCode(10))
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
}

/**
 * NSIS 包装层：先定义品牌名，再包含正式扩展脚本。
 * windows-installer.nsh 里的 !insertmacro 改为读这两个 define（见该文件）。
 */
function writeNsisWrapper(file, data, originalPath) {
  const content = [
    '; [INPUT]: 由 scripts/oem.mjs 生成；定义品牌名后转入正式的安装器扩展。',
    '; [OUTPUT]: 让 NSIS 的 monkeyaiName 取 OEM 品牌名，其余流程完全复用原脚本。',
    '; [POS]: OEM 生成的包装层，不要手改。',
    '!define MONKEYAI_BRAND_EN "' + data.names.en + '"',
    '!define MONKEYAI_BRAND_ZH "' + data.names.zh + '"',
    '!include "' + originalPath + '"',
    '',
  ].join(String.fromCharCode(10))
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
}

export async function applyDesktop(brand, data, { flavor = 'modern' } = {}) {
  const dir = join(generatedDirectory(brand), 'desktop')
  // win7 用独立的 electron-builder.yml 与 installer.nsh，图标目录也不同（apps/desktop-win7）。
  // 两者必须分开生成，否则 win7 包会完全不带 OEM 品牌。
  const legacy = flavor === 'win7'
  if (!legacy) rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })

  const iconsDir = await writeDesktopIcons(brand, dir)
  const hasIcns = await writeMacIcns(dir, iconsDir)
  writeInfoPlistStrings(join(dir, 'mac', 'InfoPlist.strings'), data.names.zh)

  const desktopDir = join(ROOT, legacy ? 'apps/desktop-win7' : 'apps/desktop')
  const nsisName = legacy ? 'brand-installer-win7.nsh' : 'brand-installer.nsh'
  const nsisSource = legacy ? join(desktopDir, 'build/installer.nsh') : join(desktopDir, 'scripts/windows-installer.nsh')
  // win7 的显示名与现网一致地额外带「兼容版」后缀。
  const names = legacy ? { en: data.names.en + ' Legacy', zh: data.names.zh + '兼容版' } : data.names
  writeNsisWrapper(join(dir, 'nsis', nsisName), { names }, nsisSource)

  const configPath = join(desktopDir, 'electron-builder.yml')
  const config = loadYaml(readFileSync(configPath, 'utf8'))
  config.mac = config.mac || {}
  config.win = config.win || {}
  config.win.icon = join(iconsDir, 'icon.png')
  if (!legacy) {
    config.mac.icon = hasIcns ? join(iconsDir, 'icon-mac.icns') : join(iconsDir, 'icon-mac.png')
    config.linux = config.linux || {}
    config.linux.icon = join(iconsDir, 'icon-linux.png')
    if (config.linux.desktop?.entry) config.linux.desktop.entry['Name[zh]'] = data.names.zh
    if (config.mac.extraResources) {
      config.mac.extraResources = config.mac.extraResources.map(entry =>
        entry.to && entry.to.endsWith('InfoPlist.strings') ? { ...entry, from: join(dir, 'mac', 'InfoPlist.strings') } : entry,
      )
    }
  }
  config.extraResources = (config.extraResources || []).map(entry => {
    if (entry.from === 'resources/tray') return { ...entry, from: join(iconsDir, 'tray') }
    if (entry.from === 'resources/icon.png') return { ...entry, from: join(iconsDir, 'icon.png') }
    return entry
  })
  config.extraResources.push({ from: join(dir, 'oem-manifest.json'), to: 'oem-manifest.json' })
  config.nsis = config.nsis || {}
  config.nsis.include = join(dir, 'nsis', nsisName)

  const configFile = join(dir, legacy ? 'electron-builder-win7.yml' : 'electron-builder.yml')
  writeFileSync(configFile, dumpYaml(config, { lineWidth: 200 }))

  const sources = {}
  for (const name of ['icon-1024.png', 'icon-foreground.png', 'icon-background.png', data.background?.file].filter(Boolean)) {
    const file = join(profileDirectory(brand), name)
    if (existsSync(file)) sources[name] = 'sha256:' + createHash('sha256').update(readFileSync(file)).digest('hex')
  }
  const manifest = { schema: 1, id: brand, flavor, sources, normalized: brandConstants(data) }
  writeFileSync(join(dir, 'oem-manifest.json'), JSON.stringify(manifest, null, 2) + String.fromCharCode(10))
  return { dir, configFile, hasIcns, iconsDir }
}

/** 主进程/前端构建时读的常量文件，写在 generated 下由打包器内联。 */
export function writeBrandConstants(brand, data) {
  const dir = generatedDirectory(brand)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'brand.json')
  writeFileSync(file, JSON.stringify(brandConstants(data), null, 2) + String.fromCharCode(10))
  return file
}

export function readBrandConstants(brand) {
  const file = join(generatedDirectory(brand), 'brand.json')
  if (!existsSync(file)) return null
  return JSON.parse(readFileSync(file, 'utf8'))
}

/* ---------------- 手机端：原地写入 tracked 文件 ---------------- */

const ANDROID_RES = join(ROOT, 'mobile/android/app/src/main/res')
const ANDROID_DENSITIES = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 }
const ANDROID_ADAPTIVE = { mdpi: 108, hdpi: 162, xhdpi: 216, xxhdpi: 324, xxxhdpi: 432 }
const ANDROID_ADAPTIVE_RATIO = 0.667
const IOS_ROOT = join(ROOT, 'mobile/ios/MonkeyAI')
const IOS_ICONS = {
  'icon-20@2x.png': 40, 'icon-20@3x.png': 60,
  'icon-29@2x.png': 58, 'icon-29@3x.png': 87,
  'icon-40@2x.png': 80, 'icon-40@3x.png': 120,
  'icon-60@2x.png': 120, 'icon-60@3x.png': 180,
  'icon-1024.png': 1024,
}
const HARMONY_APPSCOPE = join(ROOT, 'mobile/harmony/AppScope/resources')
const HARMONY_ENTRY = join(ROOT, 'mobile/harmony/entry/src/main/resources')

/** Android 传统图标：直接缩放。 */
async function androidLegacy(source, size) {
  return sharp(await tileBuffer(source, size)).toBuffer()
}

/** Android 圆形图标。 */
async function androidRound(source, size) {
  const tile = await tileBuffer(source, size)
  const mask = Buffer.from(
    '<svg width="' + size + '" height="' + size + '"><circle cx="' + size / 2 + '" cy="' + size / 2 + '" r="' + size / 2 + '" fill="#fff"/></svg>',
  )
  return sharp(tile).composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer()
}

/** 自适应前景：内容缩到 66.7%，四周透明。 */
async function androidAdaptiveForeground(source, size) {
  const content = Math.round(size * ANDROID_ADAPTIVE_RATIO)
  const offset = Math.floor((size - content) / 2)
  return sharp({ create: { width: size, height: size, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: await tileBuffer(source, content), left: offset, top: offset }])
    .png()
    .toBuffer()
}

async function mainColor(source) {
  const size = 64
  const { data } = await sharp(await tileBuffer(source, size)).raw().toBuffer({ resolveWithObject: true })
  const points = [[2, 2], [size - 3, 2], [2, size - 3], [size - 3, size - 3]]
  let r = 0, g = 0, b = 0
  for (const [x, y] of points) {
    const i = (y * size + x) * 4
    r += data[i]; g += data[i + 1]; b += data[i + 2]
  }
  return { r: Math.round(r / points.length), g: Math.round(g / points.length), b: Math.round(b / points.length) }
}

function writeAndroidStrings(dir, name) {
  const xml = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<!-- 由 scripts/oem.mjs 按 OEM profile 生成，不要手改；改品牌请改 oem/<id>/brand.json。 -->',
    '<resources>',
    '    <string name="app_name">' + name + '</string>',
    '</resources>',
    '',
  ].join(String.fromCharCode(10))
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'strings.xml'), xml)
}

export async function applyAndroid(brand, data) {
  const source = join(profileDirectory(brand), 'icon-1024.png')
  const color = await mainColor(source)

  for (const [density, size] of Object.entries(ANDROID_DENSITIES)) {
    const dir = join(ANDROID_RES, 'mipmap-' + density)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'ic_launcher.png'), await androidLegacy(source, size))
    writeFileSync(join(dir, 'ic_launcher_round.png'), await androidRound(source, size))
  }
  for (const [density, size] of Object.entries(ANDROID_ADAPTIVE)) {
    const dir = join(ANDROID_RES, 'mipmap-' + density)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'ic_launcher_foreground.png'), await androidAdaptiveForeground(source, size))
  }
  await sharp({ create: { width: 432, height: 432, channels: 4, background: { ...color, alpha: 1 } } })
    .png()
    .toFile(join(ANDROID_RES, 'mipmap-xxxhdpi', 'ic_launcher_background.png'))

  writeAndroidStrings(join(ANDROID_RES, 'values'), data.names.en)
  for (const locale of ['zh-rCN', 'zh-rHK', 'zh-rTW']) {
    writeAndroidStrings(join(ANDROID_RES, 'values-' + locale), data.names.zh)
  }

  if (data.background) {
    // 原生启动底色用背景主色，避免 JS 首帧前闪默认深色。
    const bg = await sharp(join(profileDirectory(brand), data.background.file)).resize(8, 8).raw().toBuffer()
    const hex = '#' + [bg[0], bg[1], bg[2]].map(v => v.toString(16).padStart(2, '0')).join('')
    const dir = join(ANDROID_RES, 'drawable')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'splash_background.xml'), [
      '<?xml version="1.0" encoding="utf-8"?>',
      '<!-- 由 scripts/oem.mjs 生成：OEM 背景主色，避免首帧闪默认深灰。 -->',
      '<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">',
      '    <solid android:color="' + hex + '" />',
      '</shape>',
      '',
    ].join(String.fromCharCode(10)))
  }
  return ANDROID_RES
}

function plistString(name, value) {
  return '\t<key>' + name + '</key>' + String.fromCharCode(10) + '\t<string>' + value + '</string>'
}

function writeIosInfoPlistStrings(file, name) {
  const content = [
    '/*',
    ' * 由 scripts/oem.mjs 按 OEM profile 生成，不要手改。',
    ' * 同时覆盖 CFBundleDisplayName 与 CFBundleName：主屏 / Finder 读前者，',
    ' * 系统「设置 → 应用」与推送标题读后者。',
    ' */',
    '"CFBundleDisplayName" = "' + name + '";',
    '"CFBundleName" = "' + name + '";',
    '',
  ].join(String.fromCharCode(10))
  writeFileSync(file, content)
}

export async function applyIos(brand, data) {
  const source = join(profileDirectory(brand), 'icon-1024.png')
  const color = await mainColor(source)
  const iconsDir = join(IOS_ROOT, 'Images.xcassets/AppIcon.appiconset')
  mkdirSync(iconsDir, { recursive: true })
  for (const [file, size] of Object.entries(IOS_ICONS)) {
    // iOS 图标不允许 alpha：压到源图主色底上。
    const tile = await tileBuffer(source, size)
    // flatten 会把透明区域压到指定底色；输出再显式 removeAlpha，确保 PNG 是 RGB 而不是 RGBA。
    await sharp({ create: { width: size, height: size, channels: 3, background: color } })
      .composite([{ input: tile, blend: 'over' }])
      .flatten({ background: color })
      .removeAlpha()
      .png()
      .toFile(join(iconsDir, file))
  }

  const launchDir = join(IOS_ROOT, 'Images.xcassets/LaunchLogo.imageset')
  mkdirSync(launchDir, { recursive: true })
  await sharp(await tileBuffer(source, 256)).flatten({ background: color }).png().toFile(join(launchDir, 'LaunchLogo.png'))

  const plistFile = join(IOS_ROOT, 'Info.plist')
  let plist = readFileSync(plistFile, 'utf8')
  plist = plist.replace(/(\t<key>CFBundleDisplayName<\/key>\s*\n\t<string>)[^<]*(<\/string>)/, '$1' + data.names.en + '$2')
  writeFileSync(plistFile, plist)

  writeIosInfoPlistStrings(join(IOS_ROOT, 'zh-Hans.lproj/InfoPlist.strings'), data.names.zh)
  writeIosInfoPlistStrings(join(IOS_ROOT, 'zh-Hant.lproj/InfoPlist.strings'), data.names.zh)

  const splashName = data.names.zh
  const splashStrings = join(IOS_ROOT, 'zh-Hans.lproj/MonkeySplashScreen.strings')
  if (existsSync(splashStrings)) {
    let text = readFileSync(splashStrings, 'utf8')
    text = text.replace(/("launch-name\.text"\s*=\s*")[^"]*(")/, '$1' + splashName + '$2')
    writeFileSync(splashStrings, text)
    writeFileSync(join(IOS_ROOT, 'zh-Hant.lproj/MonkeySplashScreen.strings'), text)
  }
  return IOS_ROOT
}

function writeHarmonyStrings(dir, patch) {
  const file = join(dir, 'element/string.json')
  if (!existsSync(file)) return
  const parsed = JSON.parse(readFileSync(file, 'utf8'))
  const strings = parsed.string.map(entry => (patch[entry.name] === undefined ? entry : { ...entry, value: patch[entry.name] }))
  writeFileSync(file, JSON.stringify({ string: strings }, null, 2) + String.fromCharCode(10))
}

export async function applyHarmony(brand, data) {
  const source = join(profileDirectory(brand), 'icon-1024.png')
  const foreground = join(profileDirectory(brand), 'icon-foreground.png')
  const background = join(profileDirectory(brand), 'icon-background.png')

  // 手机 HAP 与桌面 HAP 是两个独立工程（mobile/harmony、harmony），图标与显示名各写一份。
  const specs = [
    { root: join(ROOT, 'mobile/harmony'), label: data.names.en },
    { root: join(ROOT, 'harmony'), label: data.names.en },
  ]
  for (const spec of specs) {
    const appScope = join(spec.root, 'AppScope/resources')
    const media = join(appScope, 'base/media')
    mkdirSync(media, { recursive: true })
    await sharp(foreground).png().toFile(join(media, 'foreground.png'))
    await sharp(background).png().toFile(join(media, 'background.png'))
    // app_icon 与 icon 是 HAP 上架与启动器的两处引用，尺寸不同。
    await sharp(await tileBuffer(source, 216)).png().toFile(join(media, 'app_icon.png'))
    await sharp(await tileBuffer(source, 216)).png().toFile(join(media, 'icon.png'))

    const locales = { base: data.names.en, zh_CN: data.names.zh, zh_TW: data.names.zh, zh_HK: data.names.zh }
    for (const [locale, name] of Object.entries(locales)) {
      writeHarmonyStrings(join(appScope, locale), { app_name: name })
    }
  }

  // 手机工程额外有 entry 模块的模块名与启动页文案。
  const mobileAppScope = join(ROOT, 'mobile/harmony/AppScope/resources')
  const entryRoot = join(ROOT, 'mobile/harmony/entry/src/main/resources')
  await sharp(await tileBuffer(source, 216)).png().toFile(join(entryRoot, 'base/media/startIcon.png'))
  const locales = { base: data.names.en, zh_CN: data.names.zh, zh_TW: data.names.zh, zh_HK: data.names.zh }
  for (const [locale, name] of Object.entries(locales)) {
    const desc = locale === 'base' ? data.names.en + ' mobile console' : data.names.zh + '移动控制端'
    writeHarmonyStrings(join(entryRoot, locale), { EntryAbility_label: name, module_desc: desc })
  }
  return mobileAppScope
}

function writeRnAppJson(name) {
  const file = join(ROOT, 'mobile/app.json')
  if (!existsSync(file)) return null
  const parsed = JSON.parse(readFileSync(file, 'utf8'))
  parsed.displayName = name
  writeFileSync(file, JSON.stringify(parsed, null, 2) + String.fromCharCode(10))
  return file
}

/** 会被 apply 覆盖的 tracked 路径，restore 按它逐个 git checkout。 */
export const MOBILE_TRACKED_PATHS = [
  'mobile/android/app/src/main/res',
  'mobile/ios/MonkeyAI/Info.plist',
  'mobile/ios/MonkeyAI/zh-Hans.lproj',
  'mobile/ios/MonkeyAI/zh-Hant.lproj',
  'mobile/ios/MonkeyAI/Images.xcassets',
  'mobile/harmony/AppScope/resources',
  'mobile/harmony/entry/src/main/resources',
  // 桌面 HAP 是独立工程（harmony/），同一次 apply 也会写它的图标与显示名。
  'harmony/AppScope/resources',
  'mobile/app.json',
]

export async function applyMobile(brand, data, targets) {
  const done = []
  if (targets.has('android') || targets.has('all')) { await applyAndroid(brand, data); done.push('android') }
  if (targets.has('ios') || targets.has('all')) { await applyIos(brand, data); done.push('ios') }
  if (targets.has('harmony') || targets.has('all')) { await applyHarmony(brand, data); done.push('harmony') }
  writeRnAppJson(data.names.en)
  return done
}

export function restoreMobile() {
  const paths = MOBILE_TRACKED_PATHS.filter(path => existsSync(join(ROOT, path)))
  if (!paths.length) return []
  // 先删掉 apply 新建、已跟踪目录里原本不存在的文件；否则 checkout 会留下它们，
  // 下一次打包就会带着上一个品牌的图标。git clean 只动未跟踪项，且限定在这些路径内。
  execFileSync('git', ['-C', ROOT, 'clean', '-fdq', '--', ...paths], { stdio: 'pipe' })
  execFileSync('git', ['-C', ROOT, 'checkout', '--', ...paths], { stdio: 'pipe' })
  return paths
}

/* ---------------- CLI ---------------- */

const USAGE = `用法: node scripts/oem.mjs <command> [options]

command:
  verify    校验 profile（默认只查结构，--strict 查素材与 URL）
  apply     生成/写入注入产物
  restore   还原 mobile 端被 apply 写过的 tracked 文件
  list      列出可用 profile

options:
  --brand <id>      profile 标识，缺省取 MONKEYAI_OEM_PROFILE，再缺省 default
  --target <t>      profile | desktop | android | ios | harmony | mobile | all（缺省 all）
  --strict          严格校验
  --json            机器可读输出
  --help            显示本说明

示例:
  node scripts/oem.mjs verify --brand chaitin-tavern --strict
  node scripts/oem.mjs apply  --target desktop --brand chaitin-tavern
  node scripts/oem.mjs apply  --target mobile  --brand chaitin-tavern
  node scripts/oem.mjs restore`

function parse(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      brand: { type: 'string' },
      target: { type: 'string' },
      strict: { type: 'boolean' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
    allowPositionals: true,
  })
  return {
    command: values.help ? 'help' : argv.find(arg => !arg.startsWith('-')) ?? 'verify',
    brand: values.brand ?? process.env.MONKEYAI_OEM_PROFILE ?? 'default',
    target: values.target ?? 'all',
    strict: Boolean(values.strict),
    json: Boolean(values.json),
  }
}

function resolveTargets(target, command) {
  if (command === 'verify') return new Set([target === 'all' ? 'profile' : target])
  if (target === 'mobile') return new Set(['android', 'ios', 'harmony'])
  if (target === 'all') return new Set(['desktop', 'android', 'ios', 'harmony'])
  if (!TARGETS.includes(target)) throw new Error('未知 target：' + target + '，可选 ' + TARGETS.join(' / '))
  return new Set([target])
}

async function commandVerify(options) {
  const { problems, warnings } = await verifyProfile(options.brand, { strict: options.strict })
  if (options.json) console.log(JSON.stringify({ brand: options.brand, problems, warnings }, null, 2))
  else {
    console.log('[oem] 校验 ' + options.brand + '（' + (options.strict ? 'strict' : 'basic') + '）')
    for (const problem of problems) console.error('  [错误] ' + problem)
    for (const warning of warnings) console.warn('  [警告] ' + warning)
    if (!problems.length) console.log('  通过' + (warnings.length ? '（有 ' + warnings.length + ' 条警告）' : ''))
  }
  return problems.length ? 2 : 0
}

async function commandApply(options) {
  const { problems, warnings, data } = await verifyProfile(options.brand, { strict: true })
  for (const warning of warnings) console.warn('[oem] 警告：' + warning)
  if (problems.length) {
    for (const problem of problems) console.error('[oem] 错误：' + problem)
    throw new Error('profile 校验失败，未写入任何产物')
  }
  const targets = resolveTargets(options.target, 'apply')
  const notes = []

  writeBrandConstants(options.brand, data)
  notes.push('generated/' + options.brand + '/brand.json（构建期常量）')

  if (targets.has('desktop')) {
    const result = await applyDesktop(options.brand, data)
    notes.push(relative(ROOT, result.configFile) + (result.hasIcns ? '' : '（无 iconutil，mac 图标待生成）'))
    if (data.background) {
      const src = join(profileDirectory(options.brand), data.background.file)
      const dest = join(generatedDirectory(options.brand), 'desktop', 'background' + (src.endsWith('.webp') ? '.webp' : '.png'))
      mkdirSync(dirname(dest), { recursive: true })
      if (src.endsWith('.webp')) writeFileSync(dest, readFileSync(src))
      else await sharp(src).resize({ width: 1600, height: 1600, fit: 'inside' }).png().toFile(dest)
      notes.push(relative(ROOT, dest))
    }
  }

  const mobile = ['android', 'ios', 'harmony'].filter(name => targets.has(name))
  if (mobile.length) {
    const done = await applyMobile(options.brand, data, new Set(mobile))
    notes.push('mobile 原生资源：' + done.join('、') + '（记得 oem:restore）')
  }

  if (options.json) console.log(JSON.stringify({ brand: options.brand, targets: [...targets], notes }, null, 2))
  else {
    console.log('[oem] 已注入 ' + options.brand)
    for (const note of notes) console.log('  · ' + note)
  }
  return 0
}

function commandRestore(options) {
  const restored = restoreMobile()
  if (options.json) console.log(JSON.stringify({ restored }, null, 2))
  else if (!restored.length) console.log('[oem] 没有需要还原的路径')
  else { console.log('[oem] 已还原：'); for (const path of restored) console.log('  · ' + path) }
  return 0
}

async function main() {
  const options = parse(process.argv.slice(2))
  if (options.command === 'help') { console.log(USAGE); return 0 }
  if (options.command === 'list') {
    const brands = listBrands()
    if (options.json) console.log(JSON.stringify(brands, null, 2))
    else for (const brand of brands) console.log(brand)
    return 0
  }
  if (options.command === 'verify') return commandVerify(options)
  if (options.command === 'apply') return commandApply(options)
  if (options.command === 'restore') return commandRestore(options)
  console.error('未知命令：' + options.command)
  console.log(USAGE)
  return 1
}

if (isMain(import.meta.url)) {
  try {
    process.exitCode = await main()
  } catch (error) {
    console.error('[oem] ' + error.message)
    process.exitCode = 1
  }
}
