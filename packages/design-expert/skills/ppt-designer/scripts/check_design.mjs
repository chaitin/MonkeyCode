#!/usr/bin/env node
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export function checkDesign(markdown) {
  const errors = []
  const colors = section(markdown, '色板')
  const hex = colors.match(/#[0-9A-Fa-f]{6}\b/g) ?? []
  if (hex.length < 4 || hex.length > 6) errors.push('色板必须是 4 到 6 个 hex，包含页面背景和文本色')
  if (!/背景\s+#[0-9A-Fa-f]{6}\b/.test(colors) || !/文本\s+#[0-9A-Fa-f]{6}\b/.test(colors)) errors.push('色板必须写明背景色和文本色')
  const fonts = section(markdown, '字体')
  if (!/标题\s+\S+/.test(fonts) || !/正文\s+\S+/.test(fonts)) errors.push('字体必须写明标题和正文')
  const components = section(markdown, '组件')
  if (!/圆角\s+(?:0|\d+(?:px)?|无|小|中|大)/.test(components) || !/阴影\s+(?:无|轻|中|重)/.test(components)) errors.push('组件必须写明全套统一的圆角和阴影')
  const density = section(markdown, '密度')
  if (!/精炼|汇报|完整/.test(density)) errors.push('密度必须是精炼、汇报或完整')
  const images = section(markdown, '配图')
  if (!/风格\s+(摄影|插画|无)/.test(images)) errors.push('配图风格必须是摄影、插画或无')
  const branch = section(markdown, '分支')
  if (!/咨询|学术|红金|通用/.test(branch)) errors.push('分支必须是咨询、学术、红金或通用')
  return errors
}

export function checkTemplateDesign(markdown) {
  const errors = checkDesign(markdown)
  const required = ['来源', '字号层级', '画布与留白', '版式规律', '图表与表格', '图片处理', '重复装饰', '避免项', '不确定项']
  for (const name of required) {
    if (!section(markdown, name).trim()) errors.push(`模板学习结果必须包含非空的「${name}」章节`)
  }
  return errors
}

function section(markdown, name) {
  const match = markdown.match(new RegExp(`(?:^|\\n)#\\s+${name}\\s*\\n([\\s\\S]*?)(?=\\n#\\s+|$)`))
  return match?.[1] ?? ''
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])
if (isMain) {
  const file = process.argv.slice(2).find(argument => !argument.startsWith('--'))
  if (!file) {
    console.error('usage: node check_design.mjs DESIGN.md [--template]')
    process.exit(1)
  }
  const markdown = await readFile(file, 'utf8')
  const errors = process.argv.includes('--template') ? checkTemplateDesign(markdown) : checkDesign(markdown)
  if (errors.length) {
    console.error(errors.join('\n'))
    process.exit(1)
  }
  console.log('design_ok')
}
