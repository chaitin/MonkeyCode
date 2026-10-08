#!/usr/bin/env node
import { access, readFile } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizeChartSpec } from './native_chart.mjs'

export async function checkManifest(manifestPath) {
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  const workspace = resolve(manifest.workspace)
  const slides = Array.isArray(manifest.slides) ? manifest.slides : []
  const errors = []
  let deckTheme = null
  if (!workspace) errors.push('manifest missing workspace')
  if (!slides.length) errors.push('manifest has no slides')
  for (const [index, slide] of slides.entries()) {
    if (slide.slide_index !== index + 1) errors.push(`slide_index must be contiguous at ${index + 1}`)
    if (!slide.artifact_path) errors.push(`slide ${index + 1} missing artifact_path`)
    if (slide.artifact_path) {
      const artifact = resolve(slide.artifact_path)
      const rel = relative(workspace, artifact)
      if (rel.startsWith('..') || isAbsolute(rel)) errors.push(`slide ${index + 1} artifact escapes workspace`)
      const html = resolve(artifact, 'index.html')
      try {
        await access(html)
        const source = await readFile(html, 'utf8')
        if (!/<(?:main|section|div)\b[^>]*data-ppt-slide/i.test(source) && !/<body\b/i.test(source)) errors.push(`slide ${index + 1} has no slide root`)
        if (!/<(?:h[1-6]|p|span|td|th|text|div)\b[^>]*>[^<\s][\s\S]*<\//i.test(source)) errors.push(`slide ${index + 1} has no editable text`)
        const chartTags = source.match(/<[a-z][^>]*\bdata-ppt-chart(?:\s|=|>)[^>]*>/gi) ?? []
        const scriptSpecs = [...source.matchAll(/<script\b[^>]*type=["']application\/json["'][^>]*data-ppt-chart-spec[^>]*>([\s\S]*?)<\/script>/gi)].map(match => match[1].trim())
        const inlineSpecs = [...source.matchAll(/\bdata-ppt-chart=(["'])(\{[\s\S]*?\})\1/gi)].map(match => match[2].replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&amp;', '&'))
        const chartSpecs = [...scriptSpecs, ...inlineSpecs]
        if (chartTags.length !== chartSpecs.length) errors.push(`slide ${index + 1} chart spec count mismatch`)
        if (chartTags.length && !/<(?:svg|img)\b/i.test(source)) errors.push(`slide ${index + 1} chart preview missing`)
        for (const raw of chartSpecs) {
          try { normalizeChartSpec(JSON.parse(raw)) } catch (error) { errors.push(`slide ${index + 1} ${error instanceof Error ? error.message : String(error)}`) }
        }
        const themeId = source.match(/data-deck-theme=["']([^"']+)["']/i)?.[1]
        const requiredTokens = ['background', 'text', 'primary', 'accent', 'radius', 'shadow', 'font-title', 'font-body']
        const tokens = Object.fromEntries(requiredTokens.map(name => [name, source.match(new RegExp(`--deck-${name}\\s*:\\s*([^;}{]+)`, 'i'))?.[1]?.trim() ?? '']))
        if (!themeId) errors.push(`slide ${index + 1} missing data-deck-theme`)
        for (const [name, value] of Object.entries(tokens)) if (!value) errors.push(`slide ${index + 1} missing --deck-${name}`)
        const signature = JSON.stringify({ themeId, tokens })
        if (deckTheme === null) deckTheme = signature
        else if (signature !== deckTheme) errors.push(`slide ${index + 1} deck theme differs from slide 1`)
      } catch {
        errors.push(`slide ${index + 1} artifact index.html missing`)
      }
    }
  }
  return errors
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])
if (isMain) {
  const manifestPath = process.argv[2]
  if (!manifestPath) {
    console.error('usage: node check_export_manifest.mjs slide-manifest.json')
    process.exit(1)
  }
  const errors = await checkManifest(manifestPath)
  if (errors.length) {
    console.error(errors.join('\n'))
    process.exit(1)
  }
  console.log('export_manifest_ok')
}
