#!/usr/bin/env node
// Rebuild layouts/prepared/*.html styles with Tailwind 3.
// The page HTML keeps its class names; this replaces the hand-written CSS that dropped colors and gradients.
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const skillRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const preparedRoot = join(skillRoot, 'layouts/prepared')
const tailwindRoot = resolve(process.env.PPT_TAILWIND_ROOT ?? '/tmp/ppt-tailwind')
const requireFromTailwind = createRequire(join(tailwindRoot, 'package.json'))
const postcss = requireFromTailwind('postcss')
const tailwindcss = requireFromTailwind('tailwindcss')

const customCss = `
.clip-hexagon,.clip-path-hexagon{clip-path:polygon(50% 0%,100% 25%,100% 75%,50% 100%,0% 75%,0% 25%)}
.clip-path-trapezoid{clip-path:polygon(10% 0,100% 0,90% 100%,0 100%)}
.clip-star{clip-path:polygon(50% 0%,61% 35%,98% 35%,68% 57%,79% 91%,50% 70%,21% 91%,32% 57%,2% 35%,39% 35%)}
.clip-polygon{clip-path:polygon(0 0,100% 0,100% 80%,0 100%)}
.geometric-bg{background-image:linear-gradient(45deg,#8b5cf6 25%,transparent 25%),linear-gradient(-45deg,#8b5cf6 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#8b5cf6 75%),linear-gradient(-45deg,transparent 75%,#8b5cf6 75%);background-size:20px 20px;background-position:0 0,0 10px,10px -10px,-10px 0;opacity:.1}
.glass-effect{background:rgba(255,255,255,.1);backdrop-filter:blur(10px);border:1px solid rgba(255,255,255,.2)}
.gradient-text{background:linear-gradient(135deg,#667eea 0%,#764ba2 100%);-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent}
.hand-drawn{position:relative}
.hand-drawn::after{content:"";position:absolute;left:0;right:0;bottom:-8px;height:3px;background:linear-gradient(90deg,transparent 0%,#6b7280 2%,#6b7280 98%,transparent 100%);border-radius:2px;opacity:.6}
.writing-mode-vertical,.writing-mode-vertical-rl,.writing-vertical{writing-mode:vertical-rl}
.category-label{font-size:11px;color:#6b7280;text-transform:uppercase;font-weight:600;margin-top:15px;margin-bottom:15px;padding-left:5px;border-left:3px solid #3b82f6}
.elements-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:20px}
.element-item{aspect-ratio:1;display:flex;align-items:center;justify-content:center;background:#f9fafb;border-radius:12px;border:1px solid #e5e7eb;padding:15px}
`.trim()

const canvasCss = `html,body{margin:0;width:1920px;height:1080px;overflow:hidden;background:#fff;font-family:"PingFang SC","Hiragino Sans GB","Noto Sans SC","Source Han Sans SC","Microsoft YaHei",sans-serif}`

async function htmlFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) files.push(...await htmlFiles(path))
    else if (entry.name.endsWith('.html')) files.push(path)
  }
  return files
}

const spacingExtras = {
  13: '3.25rem', 15: '3.75rem', 18: '4.5rem', 22: '5.5rem', 26: '6.5rem', 27: '6.75rem',
  30: '7.5rem', 54: '13.5rem', 90: '22.5rem', 108: '27rem', '2/5': '40%', '3/5': '60%',
}

function classExtractor(content) {
  return [...content.matchAll(/class="([^"]+)"/g)].flatMap(match => match[1].split(/\s+/).filter(Boolean))
}

export async function compileSlideCss(markup) {
  const result = await postcss([tailwindcss({
    content: [{ raw: markup, extension: 'html' }],
    safelist: classExtractor(markup),
    corePlugins: { preflight: true },
    theme: {
      extend: {
        fontFamily: {
          sans: ['"PingFang SC"', '"Noto Sans SC"', '"Source Han Sans SC"', '"Microsoft YaHei"', 'ui-sans-serif', 'system-ui', 'sans-serif'],
          serif: ['"Songti SC"', '"Noto Serif SC"', '"Source Han Serif SC"', 'ui-serif', 'serif'],
        },
        spacing: spacingExtras,
        borderWidth: { 3: '3px', 5: '5px', 6: '6px', 16: '16px' },
        opacity: { 3: '0.03', 6: '0.06', 8: '0.08', 9: '0.09', 12: '0.12', 18: '0.18', 22: '0.22', 28: '0.28' },
        rotate: { 8: '8deg', 15: '15deg', 30: '30deg' },
        perspective: { 1000: '1000px' },
        colors: { brown: { 100: '#e7d3b0', 500: '#8b5a2b' } },
        backgroundImage: {
          'gradient-radial': 'radial-gradient(circle, var(--tw-gradient-stops))',
        },
        keyframes: {
          float: { '0%, 100%': { transform: 'translateY(0)' }, '50%': { transform: 'translateY(-12px)' } },
          twinkle: { '0%, 100%': { opacity: '0.3' }, '50%': { opacity: '1' } },
        },
        animation: {
          'spin-slow': 'spin 8s linear infinite',
          float: 'float 6s ease-in-out infinite',
          'float-slow': 'float 10s ease-in-out infinite',
          twinkle: 'twinkle 2s ease-in-out infinite',
          'twinkle-slow': 'twinkle 4s ease-in-out infinite',
          sparkle: 'twinkle 1.5s ease-in-out infinite',
          'sparkle-slow': 'twinkle 3s ease-in-out infinite',
        },
      },
    },
  })]).process('@tailwind base;@tailwind utilities;', { from: undefined })
  return `${canvasCss}${result.css}${customCss}`
}

function rewrite(html, css) {
  if (!html.includes('<style>') || !html.includes('</style>') || !html.includes('<main')) {
    throw new Error('prepared_html_missing_style_or_main')
  }
  return html.replace(/<style>[\s\S]*?<\/style>/, `<style>\n${css}\n</style>`)
}

async function mapPool(items, limit, worker) {
  const results = new Array(items.length)
  let cursor = 0
  async function run() {
    while (cursor < items.length) {
      const index = cursor++
      results[index] = await worker(items[index], index)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run))
  return results
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])
if (isMain) {
  const files = await htmlFiles(preparedRoot)
  const missing = []
  await mapPool(files, 6, async file => {
    const html = await readFile(file, 'utf8')
    const inner = html.match(/<main\b[^>]*>[\s\S]*<\/main>/i)?.[0] ?? html
    const css = await compileSlideCss(inner)
    await writeFile(file, rewrite(html, css))
    if (!css.includes('--tw-gradient-stops') && /bg-gradient-to-/.test(inner)) missing.push(file)
  })
  if (missing.length) {
    console.error(`gradient_css_missing ${missing.length}`)
    process.exit(1)
  }
  console.log(`compiled ${files.length} prepared layouts`)
}
