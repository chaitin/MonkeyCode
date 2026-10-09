import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { analyzeMarkup, effectiveRole, eligible, rankLayouts, resolveStyle } from './pick_layout.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const layouts = JSON.parse(await readFile(join(root, 'layouts/index.json'), 'utf8'))
const roles = ['cover', 'toc', 'transition', 'content', 'ending']
assert.equal(new Set(layouts.map(layout => layout.id)).size, layouts.length)
for (const layout of layouts) {
  assert.ok(roles.includes(layout.role), layout.id)
  const html = await readFile(join(root, layout.file), 'utf8')
  assert.match(html, new RegExp(`data-layout="${layout.id}"`))
  assert.match(html, /1920px/)
  assert.match(html, /1080px/)
  assert.doesNotMatch(html, /https?:|placeholder\.svg|tailwind|w-\[1440px\]/)
}

const content = layouts.filter(layout => layout.role === 'content')
const first = content[0].id
const twice = eligible(layouts, { role: 'content', used: [first, first, content[1].id] })
assert.ok(twice.every(layout => layout.id !== first))
assert.ok(twice.every(layout => layout.id !== content[1].id))
const adjacent = eligible(layouts, { role: 'content', used: [first] })
assert.ok(adjacent.every(layout => layout.id !== first))
assert.equal(eligible(layouts, { role: 'missing' }).length, 0)
assert.equal(resolveStyle('视觉风格「麦肯锡风格」：深色结论先行'), 'business')
assert.equal(resolveStyle('black-gold'), 'black-gold')
assert.equal(resolveStyle('不存在的风格'), '')
const prepared = JSON.parse(await readFile(join(root, 'layouts/prepared/index.json'), 'utf8'))
const business = eligible(prepared, { role: 'content', style: '商务' })
assert.ok(business.length > 0)
assert.ok(business.every(layout => layout.style === 'business'))
assert.ok(business.every(layout => layout.id.startsWith('prepared/content/')))
assert.equal(effectiveRole({ id: 'prepared/decorative/business/2028', role: 'content' }), '')
assert.equal(effectiveRole({ id: 'prepared/content/business/1531', role: 'content' }), 'content')
const ranked = rankLayouts([
  { id: 'cards', markup: '<div class="grid grid-cols-3"><h3>A</h3><h3>B</h3><h3>C</h3></div>' },
  { id: 'timeline', markup: '<div class="timeline"><h3>里程碑</h3><p>2024</p><p>2025</p></div>' },
], { intent: 'timeline', density: 'light', items: 2, image: 'none' })
assert.equal(ranked[0].id, 'timeline')
const imageFeatures = analyzeMarkup('<div class="grid grid-cols-2"><img src="x"><div><h2>标题</h2></div></div>')
assert.equal(imageFeatures.imagePosition, 'left')
console.log(`pick_layout ok ${layouts.length}`)
