import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { getNarrative, listNarratives } from './pick_narrative.mjs'

const root = fileURLToPath(new URL('../narratives/', import.meta.url))

function examples(steps) {
  return steps.flatMap(step => step.example ? [step.example] : examples(step.steps ?? []))
}

test('all 190 narrative templates are distinct and contain no HTML/CSS', async () => {
  const entries = JSON.parse(await readFile(join(root, 'index.json'), 'utf8'))
  assert.equal(entries.length, 190)
  assert.equal(new Set(entries.map(entry => entry.id)).size, 190)
  assert.equal(new Set(entries.map(entry => entry.category)).size, 10)
  for (const entry of entries) {
    assert.ok(entry.steps.length, entry.id)
    assert.ok(examples(entry.steps).length, entry.id)
    const visit = steps => steps.forEach(step => {
      assert.deepEqual(Object.keys(step).sort(), Object.keys(step).filter(key => ['kind', 'example', 'steps'].includes(key)).sort(), entry.id)
      if (step.steps) visit(step.steps)
    })
    visit(entry.steps)
  }
  assert.equal((await listNarratives()).length, 190)
})

test('case narrative retains the background → solution → result order', async () => {
  const entry = await getNarrative('1537')
  assert.equal(entry.category, 'business')
  const parts = examples(entry.steps)
  assert.ok(parts.indexOf('项目背景') < parts.indexOf('解决方案'))
  assert.ok(parts.indexOf('解决方案') < parts.indexOf('效率提升'))
  assert.equal(await getNarrative('missing'), undefined)
})
