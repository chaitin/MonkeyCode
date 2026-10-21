import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBundledResources, bundledDesignSystemRef, bundledStyleRef } from '../src/catalog/bundled-resources.ts'
import { materializeDesignSystem, materializeVisualStyle } from '../src/catalog/design-resources.ts'
import { designCatalogSource, loadDesignCatalog } from '../src/catalog/catalog.ts'

const bundled = createBundledResources()

test('内置资源提供 96 个风格与 152 个系统，模板与方向明确不可用', async () => {
  const styles = await bundled.list('respub', 'style', {})
  const systems = await bundled.list('respub', 'design-system', {})
  assert.equal(styles.length, 96)
  assert.equal(systems.length, 152)
  assert.equal(styles[0]?.previewUrl?.startsWith('/design-styles/'), true)
  await assert.rejects(bundled.list('respub', 'template', {}), /design_not_configured/)
  await assert.rejects(bundled.list('respub', 'direction', {}), /design_not_configured/)
  assert.deepEqual(await bundled.available(), { respub: false, monkeyai: false, bundled: true })
})

test('内置 ref 沿用 catalog-<digest12> 版本，可被旧会话命中', async () => {
  const style = bundledStyleRef('prototype-swiss-minimal')!
  assert.match(style.version, /^catalog-[a-f0-9]{12}$/)
  assert.equal(style.digest, `sha256:${style.digest.slice(7)}`)
  const system = bundledDesignSystemRef('apple')!
  assert.match(system.version, /^catalog-[a-f0-9]{12}$/)
  assert.equal(bundledStyleRef('missing'), undefined)
})

test('内置风格与系统可完整物化到工作区', async t => {
  const root = mkdtempSync(join(tmpdir(), 'bundled-materialize-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const style = await materializeVisualStyle(root, bundledStyleRef('prototype-swiss-minimal')!, bundled)
  assert.match(readFileSync(join(root, style.path, 'STYLE.md'), 'utf8'), /Swiss minimal/)
  const system = await materializeDesignSystem(root, bundledDesignSystemRef('apple')!, bundled)
  assert.deepEqual(system.files.sort(), ['DESIGN.md', 'components.html', 'tokens.css'])
  assert.match(readFileSync(join(root, system.path, 'tokens.css'), 'utf8'), /:root/)
})

test('内置来源下模板区报未配置，风格与系统仍然返回', async () => {
  const catalog = await loadDesignCatalog(designCatalogSource(bundled, 'bundled', bundled), [], { designType: 'prototype' })
  assert.deepEqual(catalog.templates, [])
  assert.equal(catalog.designSystems.length, 152)
  assert.equal(catalog.error, 'design_not_configured')
})
