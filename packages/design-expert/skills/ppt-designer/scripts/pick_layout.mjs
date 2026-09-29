#!/usr/bin/env node
// Pick a prepared slide layout. Style templates do not choose composition.
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const skillRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const localIndex = join(skillRoot, 'layouts/index.json')
const preparedIndex = join(skillRoot, 'layouts/prepared/index.json')

export function eligible(layouts, { role, used = [], exclude = [] }) {
  const counts = new Map()
  for (const id of used) counts.set(id, (counts.get(id) ?? 0) + 1)
  const last = used.at(-1)
  const blocked = new Set(exclude)
  const sameRole = layouts.filter(layout => layout.role === role)
  const prepared = sameRole.filter(layout => layout.id.startsWith('prepared/'))
  const pool = prepared.length ? prepared : sameRole
  const fresh = pool.filter(layout => layout.id !== last && (counts.get(layout.id) ?? 0) < 2 && !blocked.has(layout.id))
  if (fresh.length) return fresh
  return pool.filter(layout => layout.id !== last && !blocked.has(layout.id))
}

function arg(name) {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : ''
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])
if (isMain) {
const role = arg('--role')
const used = arg('--used').split(',').map(item => item.trim()).filter(Boolean)
const exclude = arg('--exclude').split(',').map(item => item.trim()).filter(Boolean)
if (!role) {
  console.error('usage: node pick_layout.mjs --role cover|toc|transition|content|ending [--used id,id] [--exclude id,id]')
  process.exit(1)
}

const indexes = [
  { file: localIndex, base: join(skillRoot, 'layouts') },
  { file: preparedIndex, base: join(skillRoot, 'layouts/prepared') },
].map(async item => { try { return (JSON.parse(await readFile(item.file, 'utf8'))).map(layout => ({ ...layout, file: join(item.base, layout.file) })) } catch { return [] } })
const layouts = (await Promise.all(indexes)).flat()
const pool = eligible(layouts, { role, used, exclude })
if (!pool.length) {
  console.error(`no_layout_for_role:${role}`)
  process.exit(1)
}
const layout = pool[Math.floor(Math.random() * pool.length)]
console.log(JSON.stringify(layout))
}
