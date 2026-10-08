#!/usr/bin/env node
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const VISUAL_TYPES = new Set(['image', 'chart', 'diagram', 'table', 'number', 'mixed', 'none'])
const ROLES = new Set(['anchor', 'evidence', 'atmosphere'])
const SOURCES = {
  image: new Set(['user', 'research', 'generated', 'screenshot']),
  mixed: new Set(['user', 'research', 'generated', 'screenshot']),
  chart: new Set(['native-chart']),
  diagram: new Set(['html-svg']),
  table: new Set(['html-table']),
  number: new Set(['html-text']),
  none: new Set(['none']),
}
const IMAGE_TYPES = new Set(['image', 'mixed'])
const STRONG_VISUALS = new Set(['image', 'mixed', 'chart', 'diagram'])

export function parseStoryPages(markdown) {
  let chapter = 0
  return [...markdown.matchAll(/^- 页：(.+)$/gm)].map((match, index) => {
    const [title, role, narrative, claim, evidence, implication, transition, visual, visualRole, antiPattern] = match[1].split('|').map(part => part.trim())
    if (role === 'transition') chapter++
    return { slide_index: index + 1, chapter, title, role, narrative, claim, evidence, implication, transition, visual, visual_role: visualRole, anti_pattern: antiPattern }
  })
}

const imageStyle = markdown => markdown.match(/^#\s+配图\s*\n([^\n#]+)/m)?.[1]?.trim() ?? ''
const duplicateValues = values => [...new Set(values.filter((value, index) => value && values.indexOf(value) !== index))]

export function checkVisualPlan(storyMarkdown, designMarkdown, planInput) {
  const errors = []
  const pages = parseStoryPages(storyMarkdown)
  const plan = typeof planInput === 'string' ? (() => { try { return JSON.parse(planInput) } catch { return null } })() : planInput
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) return ['visual plan must be a JSON object']
  if (plan.version !== 1) errors.push('visual plan version must be 1')
  if (!['balanced', 'image-light', 'none'].includes(plan.policy)) errors.push('visual plan policy must be balanced, image-light or none')
  const style = imageStyle(designMarkdown)
  if (style.includes('无') && plan.policy !== 'none') errors.push('DESIGN 配图为无时 policy 必须是 none')
  if (!style.includes('无') && plan.policy === 'none') errors.push('policy none 只允许 DESIGN 配图明确为无')
  const entries = Array.isArray(plan.pages) ? plan.pages : []
  if (entries.length !== pages.length) errors.push(`visual plan page count mismatch: expected ${pages.length}, got ${entries.length}`)
  const byIndex = new Map()
  for (const entry of entries) {
    if (!Number.isSafeInteger(entry?.slide_index) || entry.slide_index < 1 || entry.slide_index > pages.length || byIndex.has(entry.slide_index)) {
      errors.push(`visual plan slide_index invalid or duplicate: ${entry?.slide_index}`)
      continue
    }
    byIndex.set(entry.slide_index, entry)
  }
  for (const page of pages) {
    const entry = byIndex.get(page.slide_index)
    if (!entry) { errors.push(`visual plan missing slide ${page.slide_index}`); continue }
    if (entry.title !== page.title) errors.push(`visual plan title mismatch at slide ${page.slide_index}`)
    if (!VISUAL_TYPES.has(entry.visual_type)) errors.push(`slide ${page.slide_index} visual_type invalid`)
    if (!ROLES.has(entry.role)) errors.push(`slide ${page.slide_index} role invalid`)
    if (!SOURCES[entry.visual_type]?.has(entry.source)) errors.push(`slide ${page.slide_index} source ${entry.source} invalid for ${entry.visual_type}`)
    if (typeof entry.description !== 'string' || entry.description.trim().length < 8) errors.push(`slide ${page.slide_index} description too short`)
    if (entry.role !== page.visual_role) errors.push(`slide ${page.slide_index} visual role differs from STORY`)
    if (entry.source === 'generated' && (typeof entry.prompt !== 'string' || entry.prompt.trim().length < 20)) errors.push(`slide ${page.slide_index} generated image needs a concrete prompt`)
    if (['user', 'research', 'screenshot'].includes(entry.source) && (typeof entry.reference !== 'string' || entry.reference.trim().length < 3)) errors.push(`slide ${page.slide_index} ${entry.source} image needs a reference`)
    if (entry.visual_type === 'chart' && (!entry.chart_type || typeof entry.chart_type !== 'string')) errors.push(`slide ${page.slide_index} chart_type required`)
    if (page.role === 'content' && entry.visual_type === 'none') errors.push(`content slide ${page.slide_index} cannot have visual_type none`)
    if (plan.policy === 'none' && IMAGE_TYPES.has(entry.visual_type)) errors.push(`slide ${page.slide_index} cannot use image under policy none`)
  }
  const content = pages.filter(page => page.role === 'content').map(page => ({ ...page, plan: byIndex.get(page.slide_index) })).filter(page => page.plan)
  if (plan.policy !== 'none' && content.length >= 4) {
    const imageCount = content.filter(page => IMAGE_TYPES.has(page.plan.visual_type)).length
    const divisor = plan.policy === 'balanced' ? 4 : 6
    const required = Math.ceil(content.length / divisor)
    if (imageCount < required) errors.push(`image cadence too sparse: expected at least ${required}, got ${imageCount}`)
    const maxGap = plan.policy === 'balanced' ? 3 : 5
    let gap = 0
    for (const page of content) {
      gap = IMAGE_TYPES.has(page.plan.visual_type) ? 0 : gap + 1
      if (gap > maxGap) { errors.push(`too many content slides without image near slide ${page.slide_index}`); break }
    }
    const chapters = new Map()
    for (const page of content) {
      if (!chapters.has(page.chapter)) chapters.set(page.chapter, [])
      chapters.get(page.chapter).push(page)
    }
    if (plan.policy === 'balanced') for (const [chapter, chapterPages] of chapters) {
      if (chapterPages.length >= 3 && !chapterPages.some(page => IMAGE_TYPES.has(page.plan.visual_type))) errors.push(`chapter ${chapter} has no image-led content slide`)
    }
  }
  let weakRun = 0
  for (const page of content) {
    weakRun = STRONG_VISUALS.has(page.plan.visual_type) ? 0 : weakRun + 1
    if (weakRun > 2) { errors.push(`three consecutive weak-visual content slides near slide ${page.slide_index}`); break }
  }
  const descriptions = entries.filter(entry => IMAGE_TYPES.has(entry.visual_type)).map(entry => entry.description.trim().toLowerCase())
  for (const duplicate of duplicateValues(descriptions)) errors.push(`duplicate image concept: ${duplicate}`)
  return errors
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])
if (isMain) {
  const [storyFile, designFile, planFile] = process.argv.slice(2)
  if (!storyFile || !designFile || !planFile) {
    console.error('usage: node check_visual_plan.mjs STORY.md DESIGN.md visual-plan.json')
    process.exit(1)
  }
  const errors = checkVisualPlan(await readFile(storyFile, 'utf8'), await readFile(designFile, 'utf8'), await readFile(planFile, 'utf8'))
  if (errors.length) { console.error(errors.join('\n')); process.exit(1) }
  console.log('visual_plan_ok')
}
