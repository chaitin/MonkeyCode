import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DesignResourceRef } from '@monkeyai/protocol'
import stylesJson from './design-styles.json' with { type: 'json' }
import systemsJson from './design-systems.json' with { type: 'json' }
import packagesJson from './design-system-packages.json' with { type: 'json' }

interface VisualStyle {
  id: string
  context: string
  slug: string
  title: string
  description: string
  variant: string
  category: string
}

interface DesignSystem {
  id: string
  name: string
  description: string
  digest: string
}

interface DesignSystemPackage {
  digest: string
  files: Record<'DESIGN.md' | 'tokens.css' | 'components.html', string>
}

export interface PreparedDesignResource {
  id: string
  path: string
  files: string[]
}

const styles = stylesJson as VisualStyle[]
const systems = systemsJson as DesignSystem[]
const packages = packagesJson as Record<string, DesignSystemPackage>

function catalogRef(kind: 'style' | 'design-system', id: string, digest: string): DesignResourceRef {
  return { kind, id, version: `catalog-${digest.slice(7, 19)}`, digest }
}

export function bundledStyleRef(id: string): DesignResourceRef | undefined {
  const style = styles.find(item => item.id === id)
  if (!style) return undefined
  const digest = `sha256:${createHash('sha256').update(JSON.stringify(style)).digest('hex')}`
  return catalogRef('style', id, digest)
}

export function bundledDesignSystemRef(id: string): DesignResourceRef | undefined {
  const system = systems.find(item => item.id === id)
  return system ? catalogRef('design-system', id, system.digest) : undefined
}

function sameRef(actual: DesignResourceRef, expected: DesignResourceRef | undefined): boolean {
  return Boolean(expected && actual.kind === expected.kind && actual.id === expected.id && actual.version === expected.version && actual.digest === expected.digest)
}

function safeResourceDirectory(root: string, kind: 'styles' | 'design-systems', id: string): string {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) throw new Error(`invalid_${kind.replace('-', '_')}_id`)
  const directory = join(root, 'resources', kind, id)
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  return directory
}

export function materializeVisualStyle(root: string, ref: DesignResourceRef): PreparedDesignResource {
  const expected = bundledStyleRef(ref.id)
  if (!sameRef(ref, expected)) throw new Error('selected_visual_style_is_not_in_the_bundled_catalog_or_has_changed')
  const style = styles.find(item => item.id === ref.id)!
  const directory = safeResourceDirectory(root, 'styles', ref.id)
  const body = `# Selected Visual Style: ${style.title}\n\n- ID: \`${style.id}\`\n- Context: \`${style.context}\`\n- Category: \`${style.category}\`\n- Variant: \`${style.variant}\`\n- Direction: ${style.description}\n\n## Usage contract\n\nThis is the user-selected visual direction. Before creating the artifact, turn it into concrete project rules for color, typography, spacing, composition, imagery, decoration, motion, and explicit avoidances. Record those decisions in the project's \`DESIGN.md\` and keep them stable across every page or screen. Do not treat the catalog preview as an asset.\n\nIf a design system is also selected, its \`DESIGN.md\`, \`tokens.css\`, and \`components.html\` provide the concrete brand primitives; this visual style controls composition, mood, and expression without replacing those primitives.\n`
  writeFileSync(join(directory, 'STYLE.md'), body, { mode: 0o600 })
  return { id: ref.id, path: `resources/styles/${ref.id}`, files: ['STYLE.md'] }
}

export function materializeDesignSystem(root: string, ref: DesignResourceRef): PreparedDesignResource {
  const expected = bundledDesignSystemRef(ref.id)
  const bundle = packages[ref.id]
  if (!sameRef(ref, expected) || !bundle || bundle.digest !== ref.digest) throw new Error('selected_design_system_is_not_in_the_bundled_catalog_or_has_changed')
  const directory = safeResourceDirectory(root, 'design-systems', ref.id)
  const files = ['DESIGN.md', 'tokens.css', 'components.html'] as const
  for (const name of files) writeFileSync(join(directory, name), bundle.files[name], { mode: 0o600 })
  return { id: ref.id, path: `resources/design-systems/${ref.id}`, files: [...files] }
}
