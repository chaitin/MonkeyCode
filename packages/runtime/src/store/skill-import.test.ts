import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { discoverSkillImports, inspectSkillImports } from './skill-import.ts'
import { createSkillPackage, readSkillPackage } from './skill-package.ts'
import { readZip } from './zip.ts'

test('multiple ZIPs and a parent folder expand to unique skill packages with their assets intact', (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'monkeyai-skill-import-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const parent = join(root, '技能合集'), first = join(parent, 'first'), second = join(parent, 'second')
  mkdirSync(join(first, 'references', 'nested'), { recursive: true })
  mkdirSync(second, { recursive: true })
  mkdirSync(join(parent, 'notes'), { recursive: true })
  writeFileSync(join(first, 'SKILL.md'), '---\nname: first\ndescription: First skill\n---\nFirst body')
  writeFileSync(join(first, 'references', 'nested', 'SKILL.md'), 'Internal reference, not a separate import')
  writeFileSync(join(second, 'SKILL.md'), '---\nname: second\ndescription: Second skill\n---\nSecond body')
  const archives = ['third.zip', 'fourth.zip'].map((name, index) => {
    const path = join(root, name)
    writeFileSync(path, createSkillPackage({ name: 'archive-' + index, description: name, content: 'Archive body' }))
    return path
  })
  const sources = discoverSkillImports([parent, first, pathToFileURL(first).href, ...archives, archives[0]])
  assert.deepEqual(sources.map((source) => source.path), [first, second, ...archives])
  assert.ok(sources.every((source) => !source.error))
  const files = readZip(readSkillPackage(sources[0].path))
  assert.deepEqual(files.map((file) => file.name).sort(), ['SKILL.md', 'references/nested/SKILL.md'])
  assert.match(files.find((file) => file.name === 'SKILL.md')!.data.toString(), /First body/)
})

test('a directly selected skill stays one package, and discovery errors do not discard other selections', (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'monkeyai-skill-import-errors-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const skill = join(root, 'skill'), empty = join(root, 'empty'), missing = join(root, 'missing')
  mkdirSync(join(skill, 'references', 'step'), { recursive: true })
  mkdirSync(empty)
  writeFileSync(join(skill, 'SKILL.md'), 'Root skill')
  writeFileSync(join(skill, 'references', 'step', 'SKILL.md'), 'Nested reference')
  const sources = discoverSkillImports([empty, missing, skill])
  assert.equal(sources.length, 3)
  assert.equal(sources[0].error, 'skill_import_no_skills')
  assert.ok(sources[1].error?.includes('ENOENT'))
  assert.deepEqual(sources[2], { path: skill, name: 'skill' })
  assert.deepEqual(discoverSkillImports([]), [])
  assert.ok(discoverSkillImports(['relative/path'])[0].error)
})

test('parent discovery reports symbolic links without following them or suppressing valid skills', (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'monkeyai-skill-import-links-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const parent = join(root, 'collection'), skill = join(parent, 'real'), linked = join(parent, 'linked')
  mkdirSync(skill, { recursive: true })
  writeFileSync(join(skill, 'SKILL.md'), 'Skill')
  symlinkSync(skill, linked, process.platform === 'win32' ? 'junction' : 'dir')
  const sources = discoverSkillImports([parent, linked])
  assert.equal(sources.length, 2)
  assert.match(sources.find((source) => source.path === linked)!.error!, /symbolic links/)
  assert.deepEqual(sources.find((source) => source.path === skill), { path: skill, name: 'real' })
})

test('preview parses actual skill metadata, including multiline YAML, and reports invalid packages independently', (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'monkeyai-skill-preview-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const folder = join(root, 'different-folder-name'), invalid = join(root, 'invalid')
  mkdirSync(join(folder, 'scripts'), { recursive: true })
  mkdirSync(invalid)
  writeFileSync(join(folder, 'SKILL.md'), '---\r\nname: "actual-skill"\r\ndescription: >-\r\n  First line\r\n  second line\r\n---\r\nInstructions')
  writeFileSync(join(folder, 'scripts', 'run.sh'), 'echo example')
  writeFileSync(join(invalid, 'SKILL.md'), '---\nname: [invalid\n---\nInstructions')
  const archive = join(root, 'package.zip')
  writeFileSync(archive, createSkillPackage({ name: 'archive-skill', description: 'From ZIP', content: 'Instructions' }))
  const [parsed, bad, zipped] = inspectSkillImports([folder, invalid, archive])
  assert.deepEqual(parsed, { path: folder, name: 'different-folder-name', skillName: 'actual-skill', description: 'First line second line', fileCount: 2 })
  assert.equal(bad.error, 'skill_import_invalid_manifest')
  assert.deepEqual(zipped, { path: archive, name: 'package.zip', skillName: 'archive-skill', description: 'From ZIP', fileCount: 1 })
})

test('preview catches invalid skill names and missing descriptions before upload', (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'monkeyai-skill-preview-validation-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const [name, metadata, error] of [
    ['bad-name', 'name: "../other"\ndescription: Example', 'skill_import_invalid_name'],
    ['spaced-name', 'name: " example "\ndescription: Example', 'skill_import_invalid_name'],
    ['no-description', 'name: example', 'skill_import_missing_description'],
    ['no-frontmatter', null, 'skill_import_invalid_manifest'],
  ]) {
    const folder = join(root, name!)
    mkdirSync(folder)
    writeFileSync(join(folder, 'SKILL.md'), metadata ? `---\n${metadata}\n---\nInstructions` : 'Instructions')
    assert.equal(inspectSkillImports([folder])[0].error, error)
  }
})

test('preview rejects multiple manifests and unsupported frontmatter delimiters before server upload', (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'monkeyai-skill-preview-structure-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'child'))
  const content = '---\nname: example\ndescription: Example\n---\nInstructions'
  writeFileSync(join(root, 'SKILL.md'), content)
  writeFileSync(join(root, 'child', 'SKILL.md'), content)
  assert.equal(inspectSkillImports([root])[0].error, 'skill_import_multiple_manifests')
  rmSync(join(root, 'child', 'SKILL.md'))
  for (const markdown of ['\uFEFF' + content, content.replace('\n---\nInstructions', '\n...\nInstructions')]) {
    writeFileSync(join(root, 'SKILL.md'), markdown)
    assert.equal(inspectSkillImports([root])[0].error, 'skill_import_invalid_manifest')
  }
})
