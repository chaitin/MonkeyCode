#!/usr/bin/env node
// Export committed canvas HTML slides as native PowerPoint objects, never screenshots.
import { readFile, writeFile, mkdtemp, rm, realpath, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { gunzipSync, inflateRawSync } from 'node:zlib'
import { chromium } from 'playwright'

const inside = (root, file) => {
  const rel = relative(root, file)
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}
const fail = message => { throw new Error(message) }
const skillRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
function checkEditableSlides(bytes, count) {
  let eocd = -1
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65558); i--) {
    if (bytes.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) fail('invalid_pptx_zip')
  let offset = bytes.readUInt32LE(eocd + 16)
  const slides = new Map()
  for (let i = 0, entries = bytes.readUInt16LE(eocd + 10); i < entries; i++) {
    if (bytes.readUInt32LE(offset) !== 0x02014b50) fail('invalid_pptx_directory')
    const size = bytes.readUInt32LE(offset + 20), method = bytes.readUInt16LE(offset + 10)
    const nameLen = bytes.readUInt16LE(offset + 28), extraLen = bytes.readUInt16LE(offset + 30), commentLen = bytes.readUInt16LE(offset + 32)
    const name = bytes.toString('utf8', offset + 46, offset + 46 + nameLen)
    const match = /^ppt\/slides\/slide(\d+)\.xml$/.exec(name)
    if (match) {
      const local = bytes.readUInt32LE(offset + 42)
      if (bytes.readUInt32LE(local) !== 0x04034b50) fail('invalid_pptx_slide')
      const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28)
      const compressed = bytes.subarray(start, start + size)
      const xml = (method === 8 ? inflateRawSync(compressed) : method === 0 ? compressed : fail('unsupported_pptx_compression')).toString('utf8')
      slides.set(Number(match[1]), xml)
    }
    offset += 46 + nameLen + extraLen + commentLen
  }
  if (slides.size !== count) fail('pptx_slide_count_mismatch')
  for (let i = 1; i <= count; i++) {
    const xml = slides.get(i)
    if (!xml || !/<p:sp>/.test(xml) || !/<a:t>[^<]+<\/a:t>/.test(xml)) fail(`slide_${i}_lost_editable_text`)
  }
}
const [manifestArg, outputArg] = process.argv.slice(2)
if (!manifestArg || !outputArg) fail('usage: node export_editable_pptx.mjs <slide-manifest.json> <output.pptx>')
const manifestFile = await realpath(manifestArg)
const manifest = JSON.parse(await readFile(manifestFile, 'utf8'))
if (typeof manifest.workspace !== 'string' || !Array.isArray(manifest.slides) || !manifest.slides.length) fail('invalid_slide_manifest')
const workspace = await realpath(manifest.workspace)
if (!inside(workspace, manifestFile)) fail('manifest_outside_workspace')
const output = join(await realpath(dirname(resolve(outputArg))), resolve(outputArg).split(sep).at(-1))
if (!inside(workspace, output) || !output.endsWith('.pptx')) fail('invalid_output_path')
const slides = []
for (const [i, item] of manifest.slides.entries()) {
  if (item.slide_index !== i + 1 || typeof item.artifact_path !== 'string') fail('slide_indexes_must_be_contiguous')
  const artifact = await realpath(item.artifact_path)
  if (!inside(workspace, artifact)) fail('artifact_outside_workspace')
  const input = await realpath(join(artifact, 'index.html'))
  if (!inside(artifact, input) || !(await stat(input)).isFile()) fail('invalid_artifact_entry')
  slides.push({ input, index: i + 1 })
}
const bundle = gunzipSync(await readFile(join(skillRoot, 'assets/dom-to-pptx.bundle.js.gz'))).toString('utf8')
let browser
try {
  browser = await chromium.launch({
    ...(process.env.MONKEYAI_PPT_CHROMIUM ? { executablePath: process.env.MONKEYAI_PPT_CHROMIUM } : {}),
    headless: true,
  })
} catch (error) {
  fail(`pptx_chromium_unavailable: ${error instanceof Error ? error.message : String(error)}`)
}
const sourceContext = await browser.newContext({ viewport: { width: 1920, height: 1080 }, javaScriptEnabled: false })
const exportContext = await browser.newContext({ viewport: { width: 1920, height: 1080 } })
const temp = await realpath(await mkdtemp(join(tmpdir(), 'monkeyai-pptx-')))
// Authored HTML cannot execute scripts or load external files/servers.
const restrictRequests = async route => {
  const url = route.request().url()
  if (route.request().resourceType() === 'script') return route.abort()
  if (url.startsWith('data:')) return route.continue()
  if (url.startsWith('file:')) {
    try {
      const file = await realpath(fileURLToPath(url))
      if (inside(workspace, file) || inside(temp, file)) return route.continue()
    } catch { /* Missing file: abort below. */ }
  }
  return route.abort()
}
await sourceContext.route('**/*', restrictRequests)
await exportContext.route('**/*', restrictRequests)
try {
  const fragments = []
  const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml' }
  async function embedAssets(markup) {
    for (const url of new Set(markup.match(/file:\/\/\/[^\s"'<>)]*/g) ?? [])) {
      const path = await realpath(fileURLToPath(url))
      if (!inside(workspace, path) || !mime[extname(path).toLowerCase()]) fail('asset_outside_workspace_or_unsupported')
      const bytes = await readFile(path)
      if (bytes.length > 30 * 1024 * 1024) fail('asset_too_large')
      markup = markup.replaceAll(url, `data:${mime[extname(path).toLowerCase()]};base64,${bytes.toString('base64')}`)
    }
    return markup
  }
  for (const { input, index } of slides) {
    const page = await sourceContext.newPage()
    await page.goto(pathToFileURL(input).href, { waitUntil: 'load' })
    await page.evaluate(() => document.fonts.ready)
    const result = await page.evaluate(() => {
      if ([...document.images].some(image => !image.complete || image.naturalWidth === 0)) throw new Error('unavailable_slide_image')
      const root = document.querySelector('[data-ppt-slide]') ?? document.querySelector('.slide') ?? document.body
      const clone = root.cloneNode(true)
      const originals = [root, ...root.querySelectorAll('*')]
      const copies = [clone, ...clone.querySelectorAll('*')]
      for (let i = 0; i < originals.length; i++) {
        const source = originals[i], target = copies[i]
        if (['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'FORM'].includes(source.tagName)) { target.remove(); continue }
        for (const attr of [...target.attributes]) {
          if (/^on/i.test(attr.name) || ['href', 'action', 'formaction'].includes(attr.name.toLowerCase())) target.removeAttribute(attr.name)
        }
        const style = getComputedStyle(source)
        const values = [...style].map(prop => `${prop}:${style.getPropertyValue(prop)};`).join('')
        target.setAttribute('style', values)
        if (source.tagName === 'IMG') target.setAttribute('src', source.currentSrc || source.src)
      }
      const body = getComputedStyle(document.body)
      const html = getComputedStyle(document.documentElement)
      return { markup: clone.outerHTML, background: body.backgroundColor === 'rgba(0, 0, 0, 0)' ? html.backgroundColor : body.backgroundColor, text: root.innerText.trim() }
    })
    await page.close()
    if (!result.text) fail(`slide_${index}_has_no_editable_text`)
    fragments.push(`<section class="slide" data-slide="${index}" style="position:absolute;left:0;top:0;width:1920px;height:1080px;overflow:hidden;background:${result.background}">${await embedAssets(result.markup)}</section>`)
  }
  const deck = join(temp, 'deck.html')
  await writeFile(deck, `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;width:1920px;height:1080px;overflow:hidden}</style>${fragments.join('')}`)
  const page = await exportContext.newPage()
  await page.goto(pathToFileURL(deck).href, { waitUntil: 'load' })
  await page.addScriptTag({ content: bundle })
  const result = await page.evaluate(async () => {
    if (!window.domToPptx?.exportToPptx) return { error: 'editable_export_engine_unavailable' }
    const slides = [...document.querySelectorAll('section.slide')]
    for (const element of document.querySelectorAll('svg *')) {
      if (typeof element.className !== 'string') Object.defineProperty(element, 'className', { value: element.className?.baseVal ?? '', configurable: true })
    }
    const blob = await window.domToPptx.exportToPptx(slides, { fileName: 'deck.pptx', skipDownload: true, autoEmbedFonts: true, svgAsVector: true })
    const bytes = new Uint8Array(await blob.arrayBuffer())
    let binary = ''
    for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768))
    return { data: btoa(binary), count: slides.length }
  })
  if (result.error || !result.data) fail(result.error || 'editable_export_empty')
  const bytes = Buffer.from(result.data, 'base64')
  if (bytes.length < 1000 || bytes.toString('ascii', 0, 2) !== 'PK') fail('invalid_pptx_result')
  checkEditableSlides(bytes, slides.length)
  await writeFile(output, bytes)
  console.log(JSON.stringify({ output, slides: result.count, bytes: bytes.length, mode: 'editable' }))
} finally {
  await sourceContext.close()
  await exportContext.close()
  await browser.close()
  await rm(temp, { recursive: true, force: true })
}
