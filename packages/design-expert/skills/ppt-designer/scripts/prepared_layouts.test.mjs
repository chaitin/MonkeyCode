import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'layouts', 'prepared')
const index = JSON.parse(await readFile(join(root, 'index.json'), 'utf8'))
assert.equal(index.length, 660)
assert.equal(new Set(index.map(layout => layout.id)).size, index.length)
for (const layout of index) {
  assert.match(layout.file, /\.html$/)
  const html = await readFile(join(root, layout.file), 'utf8')
  assert.match(html, /data-layout="prepared-/)
  assert.match(html, /data-ppt-slide/)
  assert.match(html, /width:1440px;height:810px/)
  assert.match(html, /transform:scale\(1\.3333333333\)/)
  assert.doesNotMatch(html, /(?:src|href)=["']https?:\/\//i)
  assert.doesNotMatch(html, /<script/i)
}
console.log(`prepared_layouts ok ${index.length}`)
