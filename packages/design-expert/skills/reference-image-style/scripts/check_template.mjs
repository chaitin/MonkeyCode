import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isText = value => typeof value === 'string' && value.trim().length > 0
const isTextList = value => Array.isArray(value) && value.every(isText)

export function validateStyleTemplate(value) {
  const errors = []
  if (!isObject(value)) return ['模板必须是 JSON 对象']
  if (value.schema_version !== 1) errors.push('schema_version 必须为 1')
  if (!isText(value.name)) errors.push('name 不能为空')
  if (!isTextList(value.source_images) || value.source_images.length === 0) errors.push('source_images 至少包含一个已读取的图片路径')
  const style = value.style_profile
  if (!isObject(style)) {
    errors.push('style_profile 必须是对象')
  } else {
    for (const field of ['medium', 'rendering', 'lines', 'lighting', 'texture', 'shapes', 'detail_density']) {
      if (style[field] !== null && !isText(style[field])) errors.push('style_profile.' + field + ' 必须是非空字符串或 null')
    }
    if (!isTextList(style.palette)) errors.push('style_profile.palette 必须是字符串数组')
  }
  for (const field of ['composition_profile', 'text_style', 'excluded_content', 'negative_constraints', 'uncertainties']) {
    if (!isTextList(value[field])) errors.push(field + ' 必须是字符串数组')
  }
  if (!isText(value.prompt_template)) {
    errors.push('prompt_template 不能为空')
  } else {
    const prompt = value.prompt_template
    const slots = [...prompt.matchAll(/\{\{([^{}]*)\}\}/g)].map(match => match[1])
    if (slots.filter(slot => slot === 'subject').length !== 1) errors.push('prompt_template 必须且只能包含一次 {{subject}}')
    if (slots.some(slot => !['subject', 'scene', 'text', 'brand'].includes(slot))) errors.push('prompt_template 包含未知占位符')
    if (/[{}]/.test(prompt.replace(/\{\{(?:subject|scene|text|brand)\}\}/g, ''))) errors.push('prompt_template 包含未闭合或无效占位符')
  }
  if (!Array.isArray(value.evidence) || value.evidence.length === 0 || value.evidence.some(item => !isObject(item) || !isText(item.trait) || !isText(item.observation))) errors.push('evidence 至少包含一组 trait 与 observation')
  if (value.validation_status !== 'analysis_only') errors.push('validation_status 必须为 analysis_only，不代表生图验证')
  return errors
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (!process.argv[2]) throw new Error('用法：node check_template.mjs <模板路径>')
    const errors = validateStyleTemplate(JSON.parse(await readFile(process.argv[2], 'utf8')))
    if (errors.length) throw new Error(errors.join('\n'))
    console.log('style_template_ok')
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
