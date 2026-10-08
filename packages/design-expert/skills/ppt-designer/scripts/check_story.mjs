#!/usr/bin/env node
// A deck has logic only when one claim is supported by chapter claims, and each page title is itself a judgment.
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const judgment = /应该|必须|不是|而是|才能|因此|所以|不会|会|可以|不能|不在|高于|低于|不要|不如|已经|仍然|只是|因为|导致|意味着|先于|之后|才会|没法|无法/
const labelTitle = /^(公司介绍|产品介绍|市场分析|行业背景|竞争优势|解决方案|未来展望|背景介绍|项目背景|关于我们|概述|介绍|背景|分析|总结|展望|目录|谢谢)$/
const storyRoutes = new Map([
  ['报告/总结', '结果 → 证据 → 细节 → 后续步骤'],
  ['产品/销售', '痛点 → 解决方案 → 价值 → 证明 → 行动号召'],
  ['培训/教育', '基础 → 核心 → 进阶 → 实践'],
  ['路演/融资', '情境 → 冲突 → 问题 → 答案'],
  ['活动/宣传', '吸引 → 共鸣 → 高潮 → 行动'],
])

export function checkStory(markdown) {
  const errors = []
  const deckType = section(markdown, 'PPT 类型')
  const chapterFlow = section(markdown, '章节流程')
  if (!storyRoutes.has(deckType)) errors.push('PPT 类型必须是报告/总结、产品/销售、培训/教育、路演/融资或活动/宣传')
  if (storyRoutes.has(deckType) && chapterFlow !== storyRoutes.get(deckType)) {
    errors.push(`章节流程与 PPT 类型不匹配：${deckType}`)
  }
  const claim = section(markdown, '核心结论')
  if (!claim || claim.length < 12 || !judgment.test(claim)) {
    errors.push('核心结论必须是一句判断，不能是主题名')
  }
  const chapters = [...markdown.matchAll(/^##\s+(\d+)\.\s+(.+)$/gm)].map(match => ({
    number: Number(match[1]),
    title: match[2].trim(),
    body: bodyAfter(markdown, match.index, match[0].length),
  }))
  if (chapters.length < 2) errors.push('至少两个章节，每章是一句子结论')
  chapters.forEach((chapter, index) => {
    if (chapter.number !== index + 1) errors.push(`章节编号必须从 1 连续，发现 ${chapter.number}`)
    if (!judgment.test(chapter.title)) errors.push(`章节不是判断：${chapter.title}`)
    const proof = chapter.body.match(/证明：\s*(.+)/)?.[1]?.trim() ?? ''
    if (proof.length < 8) errors.push(`章节 ${chapter.number} 缺少「证明：」，要写它如何撑住核心结论`)
  })
  const pages = [...markdown.matchAll(/^- 页：(.+)$/gm)].map(match => match[1].split('|').map(part => part.trim()))
  if (!pages.length) errors.push('没有页面')
  const roles = []
  const seenTitles = new Set()
  for (const [title, role, narrative, claimText, evidence, implication, transition, visual, visualRole, antiPattern] of pages) {
    if (!title || !role || !narrative || !claimText || !evidence || !implication || !transition || !visual || !visualRole || !antiPattern) {
      errors.push(`页面字段不全（需要 title|role|narrative|claim|evidence|implication|transition|visual|visual_role|anti_pattern）：${title || '未命名'}`)
      continue
    }
    if (seenTitles.has(title)) errors.push(`页面标题重复：${title}`)
    seenTitles.add(title)
    roles.push({ title, role, narrative, claim: claimText, evidence, implication, transition, visual, visualRole, antiPattern })
    if (!['cover', 'toc', 'transition', 'content', 'ending'].includes(role)) errors.push(`未知角色：${role}`)
    if (!['hero', 'supporting', 'transition', 'valley'].includes(narrative)) errors.push(`未知叙事角色：${narrative}`)
    if (role === 'content' && (labelTitle.test(title) || !judgment.test(title))) {
      errors.push(`内容页标题是栏目名，不是判断：${title}`)
    }
    if (role === 'content' && !judgment.test(claimText.replace(/^判断：/, '').trim())) errors.push(`内容页 claim 不是判断：${title}`)
    if (role === 'content' && evidence.length < 12) errors.push(`内容页证据太薄：${title}`)
    if (role === 'content' && implication.length < 8) errors.push(`内容页缺少具体所以呢：${title}`)
    if (role === 'content' && /无|暂无|待补|占位/.test(evidence)) errors.push(`内容页不能用占位证据：${title}`)
    if (role === 'content' && /^(无|none|纯文字|text-only)$/i.test(visual)) errors.push(`内容页必须规划图片、图表、图示或表格：${title}`)
    if (role === 'content' && !['anchor', 'evidence', 'atmosphere'].includes(visualRole)) errors.push(`内容页 visual_role 必须是 anchor、evidence 或 atmosphere：${title}`)
    if (role !== 'ending' && transition.length < 4) errors.push(`页面缺少与前后页的逻辑关系：${title}`)
    if (role === 'transition' && !chapters.some(chapter => chapter.title === title)) {
      errors.push(`过渡页标题必须与章节逐字一致：${title}`)
    }
  }
  const contentCount = roles.filter(page => page.role === 'content').length
  const heroCount = roles.filter(page => page.narrative === 'hero').length
  if (contentCount >= 5 && heroCount / roles.length < 0.2) errors.push('高潮页少于总页数的 20%')
  for (let index = 2; index < roles.length; index += 1) {
    if (roles[index - 2].narrative === 'valley' && roles[index - 1].narrative === 'valley' && roles[index].narrative === 'valley') {
      errors.push(`连续三页低节奏：${roles[index - 2].title} / ${roles[index - 1].title} / ${roles[index].title}`)
    }
  }
  const transitions = roles.filter(page => page.role === 'transition')
  if (chapters.length && transitions.length !== chapters.length) {
    errors.push(`目录有 ${chapters.length} 章，过渡页却有 ${transitions.length} 页`)
  }
  if (!roles.some(page => page.role === 'cover') || !roles.some(page => page.role === 'ending')) {
    errors.push('缺少封面或结束页')
  }
  for (let index = 1; index < roles.length; index += 1) {
    if (roles[index].narrative === 'hero' && roles[index - 1].narrative === 'hero') {
      errors.push(`两个高潮页相邻：${roles[index - 1].title} / ${roles[index].title}`)
    }
  }
  return errors
}

function section(markdown, name) {
  const match = markdown.match(new RegExp(`^#\\s+${name}\\s*\\n([^\\n#]+)`, 'm'))
  return match?.[1]?.trim() ?? ''
}

function bodyAfter(markdown, index, length) {
  const rest = markdown.slice(index + length)
  const next = rest.search(/^##\s+/m)
  return next === -1 ? rest : rest.slice(0, next)
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])
if (isMain) {
  const file = process.argv[2]
  if (!file) {
    console.error('usage: node check_story.mjs STORY.md')
    process.exit(1)
  }
  const errors = checkStory(await readFile(file, 'utf8'))
  if (errors.length) {
    console.error(errors.join('\n'))
    process.exit(1)
  }
  console.log('story_ok')
}
