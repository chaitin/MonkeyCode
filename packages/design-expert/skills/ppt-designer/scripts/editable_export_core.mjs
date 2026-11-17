// Shared editable PPTX export. Playwright CLI and the Electron host both drive this;
// page scripts stay inert, only workspace/temp files may be read, and failed writes preserve the previous delivery.
import { readFile, writeFile, mkdtemp, rm, realpath, stat, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { gunzipSync, inflateRawSync } from 'node:zlib'
import { normalizeChartSpec } from './native_chart.mjs'

const fail = message => { throw new Error(message) }
const skillRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

export const insideExportRoot = (root, file) => {
  const rel = relative(root, file)
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

export function neutralizeSlideHtml(html) {
  const withoutScripts = html.replace(/<script\b([^>]*)>[\s\S]*?<\/script>/gi, (all, attrs) => /type\s*=\s*["']application\/json["']/i.test(attrs) ? all : '')
  return withoutScripts.replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
}

export function preserveBrowserTextBounds(bundle) {
  const autoFitSetting = 'autoFit: true,'
  const wrapSetting = "wrap: !(style.whiteSpace === 'nowrap' || style.whiteSpace === 'pre'),"
  const spacingSetting = 'const hSpacePt = hSpace * 0.75 * scale;\n    const vSpacePt = vSpace * 0.75 * scale;'
  const marginSettings = [
    'padding[0] * 72 + vSpacePt / 2,', 'padding[1] * 72 + hSpacePt / 2,',
    'padding[2] * 72 + vSpacePt / 2,', 'padding[3] * 72 + hSpacePt / 2,',
  ]
  if (bundle.split(autoFitSetting).length - 1 !== 4 || bundle.split(wrapSetting).length - 1 !== 4) fail('editable_export_text_layout_hook_unavailable')
  if (bundle.split(spacingSetting).length - 1 !== 1 || marginSettings.some(setting => bundle.split(setting).length - 1 !== 1)) fail('editable_export_table_layout_hook_unavailable')
  return bundle
    .replaceAll(autoFitSetting, "autoFit: false, fit: 'shrink',")
    .replaceAll(wrapSetting, "wrap: !(style.whiteSpace === 'nowrap' || style.whiteSpace === 'pre' || (node.nodeType === 3 ? node.parentElement : node)?.closest?.('[data-ppt-nowrap=\"true\"]')),")
    .replace(spacingSetting, 'const hSpaceIn = hSpace * (1 / 96) * scale;\n    const vSpaceIn = vSpace * (1 / 96) * scale;')
    .replace(marginSettings[0], 'Math.min(0.99, padding[0] + vSpaceIn / 2),')
    .replace(marginSettings[1], 'Math.min(0.99, padding[1] + hSpaceIn / 2),')
    .replace(marginSettings[2], 'Math.min(0.99, padding[2] + vSpaceIn / 2),')
    .replace(marginSettings[3], 'Math.min(0.99, padding[3] + hSpaceIn / 2),')
}

function checkEditableSlides(bytes, count, expectedCharts = 0) {
  let eocd = -1
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65558); i--) {
    if (bytes.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) fail('invalid_pptx_zip')
  let offset = bytes.readUInt32LE(eocd + 16)
  const slides = new Map()
  let chartParts = 0
  let embeddedWorkbooks = 0
  for (let i = 0, entries = bytes.readUInt16LE(eocd + 10); i < entries; i++) {
    if (bytes.readUInt32LE(offset) !== 0x02014b50) fail('invalid_pptx_directory')
    const size = bytes.readUInt32LE(offset + 20), method = bytes.readUInt16LE(offset + 10)
    const nameLen = bytes.readUInt16LE(offset + 28), extraLen = bytes.readUInt16LE(offset + 30), commentLen = bytes.readUInt16LE(offset + 32)
    const name = bytes.toString('utf8', offset + 46, offset + 46 + nameLen)
    const match = /^ppt\/slides\/slide(\d+)\.xml$/.exec(name)
    if (/^ppt\/charts\/chart\d+\.xml$/.test(name)) chartParts++
    if (/^ppt\/embeddings\/.+\.xlsx$/.test(name)) embeddedWorkbooks++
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
    for (const shape of xml.match(/<p:sp>[\s\S]*?<\/p:sp>/g) ?? []) {
      if (!/<a:t>[^<]+<\/a:t>/.test(shape)) continue
      if (!/wrap="none"/.test(shape) && !/<a:normAutofit\/>/.test(shape)) fail(`slide_${i}_unsafe_text_fit`)
      const bounds = /<a:off x="(-?\d+)" y="(-?\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"\/>/.exec(shape)
      if (bounds) {
        const [, x, y, width, height] = bounds.map(Number)
        if (x < 0 || y < 0 || x + width > 9_144_000 || y + height > 5_143_500) fail(`slide_${i}_text_outside_canvas`)
      }
    }
  }
  if (expectedCharts > 0 && chartParts < expectedCharts) fail('pptx_native_chart_count_mismatch')
  if (expectedCharts > 0 && embeddedWorkbooks < expectedCharts) fail('pptx_chart_workbook_count_mismatch')
}

export async function exportEditablePptx({ manifestFile, output, openBrowser }) {
  const manifestPath = await realpath(manifestFile)
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  if (typeof manifest.workspace !== 'string' || !Array.isArray(manifest.slides) || !manifest.slides.length) fail('invalid_slide_manifest')
  const workspace = await realpath(manifest.workspace)
  if (!insideExportRoot(workspace, manifestPath)) fail('manifest_outside_workspace')
  const outputFile = join(await realpath(dirname(resolve(output))), resolve(output).split(sep).at(-1))
  if (!insideExportRoot(workspace, outputFile) || !outputFile.endsWith('.pptx')) fail('invalid_output_path')
  const slides = []
  for (const [i, item] of manifest.slides.entries()) {
    if (item.slide_index !== i + 1 || typeof item.artifact_path !== 'string') fail('slide_indexes_must_be_contiguous')
    const artifact = await realpath(item.artifact_path)
    if (!insideExportRoot(workspace, artifact)) fail('artifact_outside_workspace')
    const input = await realpath(join(artifact, 'index.html'))
    if (!insideExportRoot(artifact, input) || !(await stat(input)).isFile()) fail('invalid_artifact_entry')
    slides.push({ input, index: i + 1 })
  }
  let bundle = preserveBrowserTextBounds(gunzipSync(await readFile(join(skillRoot, 'assets/dom-to-pptx.bundle.js.gz'))).toString('utf8'))
  const chartHook = 'await processSlide(root, slide, pptx, slideOptions);'
  if (!bundle.includes(chartHook)) fail('editable_export_chart_hook_unavailable')
  bundle = bundle.replace(chartHook, `${chartHook}\n      if (typeof options.afterSlide === 'function') await options.afterSlide({ root, slide, pptx, slideIndex });`)
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'monkeyai-pptx-')))
  let browser
  try {
    browser = await openBrowser({ workspace, temp })
  } catch (error) {
    await rm(temp, { recursive: true, force: true })
    throw error
  }
  try {
    const fragments = []
    let nativeChartCount = 0
    const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml' }
    async function embedAssets(markup) {
      for (const url of new Set(markup.match(/file:\/\/\/[^\s"'<>)]*/g) ?? [])) {
        const path = await realpath(fileURLToPath(url))
        if (!insideExportRoot(workspace, path) || !mime[extname(path).toLowerCase()]) fail('asset_outside_workspace_or_unsupported')
        const bytes = await readFile(path)
        if (bytes.length > 30 * 1024 * 1024) fail('asset_too_large')
        markup = markup.replaceAll(url, `data:${mime[extname(path).toLowerCase()]};base64,${bytes.toString('base64')}`)
      }
      return markup
    }
    for (const { input, index } of slides) {
      const page = await browser.openSourcePage()
      const safeFile = join(dirname(input), `.pptx-export-${process.pid}-${index}.html`)
      await writeFile(safeFile, neutralizeSlideHtml(await readFile(input, 'utf8')))
      try {
        await page.goto(pathToFileURL(safeFile).href, { waitUntil: 'load', timeout: 30_000 })
        await page.evaluate(() => document.fonts.ready.then(() => true))
        const result = await page.evaluate(() => {
          if ([...document.images].some(image => !image.complete || image.naturalWidth === 0)) throw new Error('unavailable_slide_image')
          const root = document.querySelector('[data-ppt-slide]') ?? document.querySelector('.slide') ?? document.body
          const chartElements = [root, ...root.querySelectorAll('[data-ppt-chart]')].filter(element => element.hasAttribute('data-ppt-chart'))
          const charts = chartElements.map((element, chartIndex) => {
            const inline = element.getAttribute('data-ppt-chart')?.trim()
            const script = element.querySelector('script[type="application/json"][data-ppt-chart-spec]')?.textContent?.trim()
            const raw = inline && inline !== 'true' ? inline : script
            if (!raw) throw new Error(`chart_${chartIndex + 1}_missing_spec`)
            if (!element.querySelector('svg,img')) throw new Error(`chart_${chartIndex + 1}_missing_preview`)
            return { id: `chart-${chartIndex + 1}`, raw }
          })
          const clone = root.cloneNode(true)
          const cloneCharts = [clone, ...clone.querySelectorAll('[data-ppt-chart]')].filter(element => element.hasAttribute('data-ppt-chart'))
          cloneCharts.forEach((element, chartIndex) => element.setAttribute('data-ppt-chart-id', `chart-${chartIndex + 1}`))
          const originals = [root, ...root.querySelectorAll('*')]
          const copies = [clone, ...clone.querySelectorAll('*')]
          const rootRect = root.getBoundingClientRect()
          for (let i = 0; i < originals.length; i++) {
            const source = originals[i], target = copies[i]
            if (['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'FORM'].includes(source.tagName)) { target.remove(); continue }
            const rect = source.getBoundingClientRect()
            if (i > 0 && (rect.right <= rootRect.left || rect.left >= rootRect.right || rect.bottom <= rootRect.top || rect.top >= rootRect.bottom)) { target.remove(); continue }
            for (const attr of [...target.attributes]) {
              if (/^on/i.test(attr.name) || ['href', 'action', 'formaction'].includes(attr.name.toLowerCase())) target.removeAttribute(attr.name)
            }
            const style = getComputedStyle(source)
            const values = [...style].map(prop => `${prop}:${style.getPropertyValue(prop)};`).join('')
            target.setAttribute('style', values)
            const freezesLayout = (source === root || source.children.length > 0)
              && ['block', 'flex', 'grid', 'inline-block', 'table', 'table-row', 'table-cell'].includes(style.display)
              && style.transform === 'none' && rect.width > 0 && rect.height > 0
            if (freezesLayout) {
              target.style.boxSizing = 'border-box'
              target.style.width = `${rect.width}px`
              target.style.height = `${rect.height}px`
              target.style.minWidth = target.style.maxWidth = `${rect.width}px`
              target.style.minHeight = target.style.maxHeight = `${rect.height}px`
            }
            if (source.textContent?.trim() && source.children.length === 0) {
              const range = document.createRange()
              range.selectNodeContents(source)
              const lines = [...range.getClientRects()].filter(line => line.width > 0 && line.height > 0)
              const lineTops = new Set(lines.map(line => Math.round(line.top * 2) / 2))
              if (lineTops.size === 1) target.setAttribute('data-ppt-nowrap', 'true')
              if (lines.length) {
                const textWidth = Math.max(...lines.map(line => line.right)) - Math.min(...lines.map(line => line.left))
                const textHeight = Math.max(...lines.map(line => line.bottom)) - Math.min(...lines.map(line => line.top))
                const availableWidth = rect.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
                const availableHeight = rect.height - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
                const widthScale = lineTops.size === 1 && availableWidth > 0 ? availableWidth / (textWidth * 1.08) : 1
                const heightScale = availableHeight > 0 ? availableHeight / (textHeight * 1.08) : 1
                const scale = Math.max(0.8, Math.min(1, widthScale, heightScale))
                const fontSize = parseFloat(style.fontSize)
                if (scale < 0.995 && Number.isFinite(fontSize)) target.style.fontSize = `${fontSize * scale}px`
              }
              range.detach()
            }
            if (source.tagName === 'IMG') target.setAttribute('src', source.currentSrc || source.src)
          }
          const body = getComputedStyle(document.body)
          const html = getComputedStyle(document.documentElement)
          return { markup: clone.outerHTML, background: body.backgroundColor === 'rgba(0, 0, 0, 0)' ? html.backgroundColor : body.backgroundColor, text: root.innerText.trim(), charts }
        })
        if (!result.text) fail(`slide_${index}_has_no_editable_text`)
        let markup = result.markup
        for (const chart of result.charts) {
          let spec
          try { spec = normalizeChartSpec(JSON.parse(chart.raw)) } catch (error) { fail(`slide_${index}_${error instanceof Error ? error.message : String(error)}`) }
          const encoded = Buffer.from(JSON.stringify(spec)).toString('base64')
          markup = markup.replace(`data-ppt-chart-id="${chart.id}"`, `data-ppt-chart-id="${chart.id}" data-ppt-chart-spec="${encoded}"`)
          nativeChartCount++
        }
        fragments.push(`<section class="slide" data-slide="${index}" style="position:absolute;left:0;top:0;width:1920px;height:1080px;overflow:hidden;background:${result.background}">${await embedAssets(markup)}</section>`)
      } finally {
        await rm(safeFile, { force: true })
        await page.close()
      }
    }
    const deck = join(temp, 'deck.html')
    await writeFile(deck, `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;width:1920px;height:1080px;overflow:hidden}</style>${fragments.join('')}`)
    const page = await browser.openExportPage()
    try {
      await page.goto(pathToFileURL(deck).href, { waitUntil: 'load', timeout: 30_000 })
      await page.addScriptTag({ content: bundle })
      const result = await page.evaluate(async () => {
        if (!window.domToPptx?.exportToPptx) return { error: 'editable_export_engine_unavailable' }
        const slides = [...document.querySelectorAll('body > section.slide')]
        const decodeSpec = encoded => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(encoded), char => char.charCodeAt(0))))
        const plans = slides.map(slide => {
          const slideRect = slide.getBoundingClientRect()
          return [...slide.querySelectorAll('[data-ppt-chart-spec]')].map(element => {
            const rect = element.getBoundingClientRect()
            const computed = getComputedStyle(element)
            const plan = {
              spec: decodeSpec(element.getAttribute('data-ppt-chart-spec')),
              x: (rect.left - slideRect.left) / slideRect.width * 10,
              y: (rect.top - slideRect.top) / slideRect.height * 5.625,
              w: rect.width / slideRect.width * 10,
              h: rect.height / slideRect.height * 5.625,
              fontFace: computed.fontFamily.split(',')[0].replace(/["']/g, '').trim() || 'Arial',
              textColor: (computed.color.match(/\d+/g) ?? [51, 65, 85]).slice(0, 3).map(value => Number(value).toString(16).padStart(2, '0')).join('').toUpperCase(),
            }
            element.style.display = 'none'
            return plan
          })
        })
        for (const element of document.querySelectorAll('*')) {
          if (typeof element.className !== 'string') Object.defineProperty(element, 'className', { value: element.className?.baseVal ?? '', configurable: true })
        }
        const chartData = spec => spec.series.map(series => ({ name: series.name, labels: spec.categories, values: series.values }))
        const scatterData = spec => {
          const xValues = spec.series[0].points.map(point => point.x)
          return [{ name: 'X', values: xValues }, ...spec.series.map(series => ({ name: series.name, values: series.points.map(point => point.y), ...(spec.type === 'bubble' ? { sizes: series.points.map(point => point.size) } : {}) }))]
        }
        const commonOptions = plan => {
          const { spec } = plan, options = spec.options
          return {
            x: plan.x, y: plan.y, w: plan.w, h: plan.h,
            showTitle: Boolean(spec.title), title: spec.title || undefined,
            showLegend: options.showLegend, legendPos: options.legendPosition,
            showValue: options.showDataLabels, showPercent: options.showPercent,
            showCatName: options.showCategoryName, showSerName: options.showSeriesName,
            chartColors: spec.series.map(series => series.color),
            showCatAxisTitle: Boolean(options.categoryAxisTitle), catAxisTitle: options.categoryAxisTitle || undefined,
            showValAxisTitle: Boolean(options.valueAxisTitle), valAxisTitle: options.valueAxisTitle || undefined,
            valAxisLabelFormatCode: options.valueFormat || undefined,
            dataLabelFormatCode: options.valueFormat || undefined,
            valAxisMinVal: options.minValue, valAxisMaxVal: options.maxValue,
            catAxisLabelFontFace: plan.fontFace, valAxisLabelFontFace: plan.fontFace,
            legendFontFace: plan.fontFace, titleFontFace: plan.fontFace, dataLabelColor: plan.textColor,
            showCategoryName: options.showCategoryName,
            showSeriesName: options.showSeriesName,
            showValue: options.showDataLabels,
            showPercent: options.showPercent,
          }
        }
        const nativeType = type => type === 'column' ? 'bar' : type
        const afterSlide = ({ slide, slideIndex }) => {
          for (const plan of plans[slideIndex] ?? []) {
            const spec = plan.spec, options = commonOptions(plan)
            if (['column', 'bar'].includes(spec.type)) {
              slide.addChart('bar', chartData(spec), { ...options, barDir: spec.type === 'bar' ? 'bar' : 'col', barGrouping: spec.options.grouping })
            } else if (['line', 'area'].includes(spec.type)) {
              slide.addChart(spec.type, chartData(spec), { ...options, barGrouping: spec.options.grouping })
            } else if (['pie', 'doughnut', 'radar'].includes(spec.type)) {
              slide.addChart(spec.type, chartData(spec), options)
            } else if (['scatter', 'bubble'].includes(spec.type)) {
              slide.addChart(spec.type, scatterData(spec), options)
            } else if (spec.type === 'combo') {
              const grouped = new Map()
              for (const series of spec.series) {
                const key = series.type
                if (!grouped.has(key)) grouped.set(key, [])
                grouped.get(key).push({ name: series.name, labels: spec.categories, values: series.values })
              }
              const combo = [...grouped].map(([type, data]) => ({ type: nativeType(type), data, options: { ...(type === 'bar' ? { barDir: 'bar' } : type === 'column' ? { barDir: 'col' } : {}), barGrouping: spec.options.grouping } }))
              slide.addChart(combo, options)
            }
          }
        }
        const blob = await window.domToPptx.exportToPptx(slides, { fileName: 'deck.pptx', skipDownload: true, autoEmbedFonts: true, svgAsVector: true, afterSlide })
        const bytes = new Uint8Array(await blob.arrayBuffer())
        let binary = ''
        for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768))
        return { data: btoa(binary), count: slides.length }
      })
      if (result.error || !result.data) fail(result.error || 'editable_export_empty')
      const bytes = Buffer.from(result.data, 'base64')
      if (bytes.length < 1000 || bytes.toString('ascii', 0, 2) !== 'PK') fail('invalid_pptx_result')
      checkEditableSlides(bytes, slides.length, nativeChartCount)
      const pending = `${outputFile}.${randomUUID()}.tmp`
      try {
        await writeFile(pending, bytes, { flag: 'wx', mode: 0o600 })
        await rename(pending, outputFile)
      } finally {
        await rm(pending, { force: true })
      }
      return { output: outputFile, slides: result.count, nativeCharts: nativeChartCount, bytes: bytes.length, mode: 'editable' }
    } finally {
      await page.close()
    }
  } finally {
    await browser.close()
    await rm(temp, { recursive: true, force: true })
  }
}
