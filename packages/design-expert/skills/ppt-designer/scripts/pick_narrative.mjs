import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const catalog = join(dirname(fileURLToPath(import.meta.url)), '../narratives/index.json')

function headings(steps) {
  return steps.flatMap(step => step.kind === 'heading' ? [step.example] : step.steps ? headings(step.steps) : [])
}

export async function listNarratives() {
  const entries = JSON.parse(await readFile(catalog, 'utf8'))
  return entries.map(({ id, category, steps }) => ({ id, category, headings: headings(steps).slice(0, 6) }))
}

export async function getNarrative(id) {
  const entries = JSON.parse(await readFile(catalog, 'utf8'))
  return entries.find(entry => entry.id === id)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const index = process.argv.indexOf('--id')
  if (index === -1 && !process.argv.includes('--list')) {
    console.error('usage: node pick_narrative.mjs --list | --id TEMPLATE_ID')
    process.exitCode = 1
  } else {
    const value = index >= 0 ? await getNarrative(process.argv[index + 1]) : await listNarratives()
    if (!value) {
      console.error('unknown_narrative_id')
      process.exitCode = 1
    } else {
      console.log(JSON.stringify(value, null, 2))
    }
  }
}
