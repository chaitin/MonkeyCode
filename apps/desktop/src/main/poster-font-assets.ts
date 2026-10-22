/**
 * [INPUT]: 随包海报字体、MiSans 字体切片与共享字体声明。
 * [OUTPUT]: 为当前实际使用的字族和文字生成离屏可用的 data URL 字体 CSS。
 * [POS]: 构建期字体资源入口；只暴露受控资源，不开放任意文件读取。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { readFileSync } from 'node:fs'
import { basename, extname } from 'node:path'
import posterCss from '../../../../packages/ui/src/styles/poster-fonts.css?raw'
import miSansCss from '../../../../packages/ui/node_modules/misans/lib/Normal/MiSansVF.min.css?raw'
import { POSTER_FONTS } from '../../../../packages/ui/src/assets/fonts/poster/catalog'
import { fontFaceCoversText, parsePosterFontFaces, type PosterFontFace, type PosterFontTarget } from './poster-fonts'

/** 中文字体已转 woff2（原 ttf 合计约 50 MiB，现约 33 MiB）；内联后仍为渲染请求（32 MiB）留出 HTML 与图片余量。 */
const MAX_FONT_BYTES = 20 * 1024 * 1024
/** 字体按格式分别收集：glob 模式必须是静态字面量，不能拼参数。 */
const fontFiles = {
  ...import.meta.glob('../../../../packages/ui/src/assets/fonts/poster/**/*.ttf', { eager: true, query: '?asset', import: 'default' }) as Record<string, string>,
  ...import.meta.glob('../../../../packages/ui/src/assets/fonts/poster/**/*.woff2', { eager: true, query: '?asset', import: 'default' }) as Record<string, string>,
}
const miSans = import.meta.glob('../../../../packages/ui/node_modules/misans/lib/Normal/MiSansVF.*.woff2', { eager: true, exhaustive: true, query: '?asset', import: 'default' }) as Record<string, string>
const files = new Map(Object.entries({ ...fontFiles, ...miSans }).map(([source, path]) => [basename(source), path]))
const faces = [...parsePosterFontFaces(posterCss), ...parsePosterFontFaces(miSansCss)]
const encoded = new Map<string, string>()
export const POSTER_FONT_FAMILIES = [...new Set([...POSTER_FONTS.map(font => font.family), 'MiSans VF'])]

/** 字体字节跨轮次截图复用；Jury 重试不必反复读十几 MB 文件。 */
function dataUrl(path: string): string {
  let value = encoded.get(path)
  if (!value) {
    const mime = extname(path) === '.woff2' ? 'font/woff2' : 'font/ttf'
    value = `data:${mime};base64,${readFileSync(path).toString('base64')}`
    encoded.set(path, value)
  }
  return value
}

/** 只允许随包的已知字族，防止把任意 CSS 或本机字体当成内置字体。 */
export function knownPosterFontFaces(declared: PosterFontFace[] = faces): PosterFontFace[] {
  const bundled = new Set([...POSTER_FONTS.map(font => font.family), 'MiSans VF'])
  for (const face of declared) if (!bundled.has(face.family)) throw new Error(`内置字体目录缺少资源声明：${face.family}`)
  return declared
}

export function loadPosterFontCss(targets: PosterFontTarget[], declared: PosterFontFace[] = knownPosterFontFaces()): string {
  const used = new Set(targets.map(target => target.family))
  let bytes = 0
  return declared.filter(face => used.has(face.family) && targets.some(target => target.family === face.family && fontFaceCoversText(face, target.text))).map(face => {
    const path = files.get(basename(face.source))
    if (!path) throw new Error(`内置字体资源缺失：${face.family}`)
    const source = dataUrl(path)
    bytes += (source.length - source.indexOf(',') - 1) * 3 / 4
    if (bytes > MAX_FONT_BYTES) throw new Error('本页使用的内置字体资源过多，请减少字族后重新预览')
    return face.css.replace(face.source, source)
  }).join('\n')
}
