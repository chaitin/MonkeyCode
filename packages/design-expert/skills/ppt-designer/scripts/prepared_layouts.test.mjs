import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'layouts', 'prepared')
const index = JSON.parse(await readFile(join(root, 'index.json'), 'utf8'))
assert.equal(index.length, 660)
assert.equal(new Set(index.map(layout => layout.id)).size, index.length)
const roleCounts = Object.fromEntries([...new Set(index.map(layout => layout.role))].map(role => [role, index.filter(layout => layout.role === role).length]))
assert.deepEqual(roleCounts, { content: 190, cover: 140, decorative: 30, ending: 108, functional: 18, title: 27, toc: 84, transition: 63 })
for (const layout of index) {
  assert.equal(layout.role, layout.id.split('/')[1], layout.id)
  assert.match(layout.file, /\.html$/)
  const html = await readFile(join(root, layout.file), 'utf8')
  assert.match(html, /data-layout="prepared-/)
  assert.match(html, /data-ppt-slide/)
  assert.match(html, /width:1440px;height:810px/)
  assert.match(html, /transform:scale\(1\.3333333333\)/)
  assert.doesNotMatch(html, /(?:src|href)=["']https?:\/\//i)
  assert.doesNotMatch(html, /<script/i)
  assert.doesNotMatch(html, /justify-content:\s*between/)
  assert.doesNotMatch(html, /width:\s*1\/2/)
  const style = html.match(/<style>([\s\S]*?)<\/style>/i)?.[1] ?? ''
  if (style.includes('.bg-gradient-to-r')) assert.match(style, /--tw-gradient-stops/)
  assert.doesNotMatch(style, /\.bg-gradient-to-r\{background-image:linear-gradient\(135deg,#f8fafc,#e2e8f0\)/)
  const classes = new Set([...html.matchAll(/class="([^"]+)"/g)].flatMap(match => match[1].split(/\s+/).filter(Boolean)))
  const ignored = new Set(['group', 'peer', 'cover-wrapper', 'white/30', 'indigo-400', 'purple-400', 'gray-900', 'border-gradient-to-r'])
  const present = name => {
    const escaped = name.replace(/[^a-zA-Z0-9_-]/g, ch => '\\' + ch)
    return [escaped, escaped.replaceAll('\\,', '\\2c '), escaped.replaceAll('\\,', '\\2c')].some(token => style.includes('.' + token))
  }
  const missing = [...classes].filter(name => !ignored.has(name) && !name.includes('--') && !present(name) && /^(?:[a-z-]+:)*(?:from|to|via|text|bg|border)-/.test(name))
  assert.deepEqual(missing, [], `${layout.file} missing ${missing.join(' ')}`)
}
console.log(`prepared_layouts ok ${index.length}`)
