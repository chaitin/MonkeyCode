import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { eligible } from './pick_layout.mjs'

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
console.log(`pick_layout ok ${layouts.length}`)
