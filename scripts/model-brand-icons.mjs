#!/usr/bin/env node
// 把用到的品牌图标从 @lobehub/icons-static-svg 抽成内联字符串。
//
// 为什么不直接 import .svg：前端的几个测试各自用自制的模块加载器直接跑 .tsx，
// Node 会把 .svg 当 JS 解析。生成成普通 TS 模块、并在引用处带上 .ts 扩展名后，
// Vite、Node 直接加载源码、以及那两套测试加载器都不需要特殊处理。
// 官方的 @lobehub/icons 是 React 组件版，必需 peer 里有 antd 和 @lobehub/ui，
// 与本项目的 Base UI + Tailwind 冲突，因此只取同一套图标的静态 SVG。
//
//   node scripts/model-brand-icons.mjs
//
// 增删品牌改下面的 ICONS，然后重新运行；输出文件随代码提交。

import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 图标名 → 包里的文件名。有彩色版的一律用彩色版。 */
const ICONS = {
  baichuan: 'baichuan-color',
  claude: 'claude-color',
  cohere: 'cohere-color',
  deepseek: 'deepseek-color',
  doubao: 'doubao-color',
  gemini: 'gemini-color',
  grok: 'grok',
  hunyuan: 'hunyuan-color',
  internlm: 'internlm-color',
  kimi: 'kimi-color',
  meta: 'meta-color',
  minimax: 'minimax-color',
  mistral: 'mistral-color',
  openai: 'openai',
  qwen: 'qwen-color',
  spark: 'spark-color',
  stepfun: 'stepfun-color',
  wenxin: 'wenxin-color',
  yi: 'yi-color',
  zhipu: 'zhipu-color',
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(join(root, 'apps/web/package.json'))
const iconsDir = join(dirname(require.resolve('@lobehub/icons-static-svg/package.json')), 'icons')
const { version } = JSON.parse(readFileSync(join(iconsDir, '..', 'package.json'), 'utf8'))

const entries = Object.entries(ICONS).map(([name, file]) => {
  const svg = readFileSync(join(iconsDir, file + '.svg'), 'utf8').trim().replace(/\s*\n\s*/g, '')
  if (!svg.startsWith('<svg') || !svg.endsWith('</svg>')) throw new Error('Unexpected SVG content: ' + file)
  if (/<script|javascript:/i.test(svg)) throw new Error('Refusing to inline a script-bearing SVG: ' + file)
  return `  ${name}: ${JSON.stringify(svg)},`
})

const output = join(root, 'apps/web/src/shared/model-brand-icons.ts')
const content = [
  '// 由 scripts/model-brand-icons.mjs 生成，不要手改。',
  `// 图标来自 @lobehub/icons-static-svg@${version}（MIT）。增删品牌改脚本里的 ICONS 再重新生成。`,
  '',
  'export const MODEL_BRAND_ICONS: Record<string, string> = {',
  ...entries,
  '}',
  '',
].join('\n')

let previous = ''
try { previous = readFileSync(output, 'utf8') } catch {}
if (previous !== content) {
  writeFileSync(output, content)
  console.log(`更新 ${output}（${entries.length} 个图标，来自 @lobehub/icons-static-svg@${version}）`)
} else {
  console.log('图标无变化')
}
