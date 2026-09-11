import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { importSkill, skillMeta } from '../engines/ohmyagent/config.ts'

/** Exercise the same import path as the desktop; leave only the account's resource package. */
export function installSkill(profileDir: string, markdown: string, assets: Record<string, string> = {}) {
  const source = mkdtempSync(join(tmpdir(), 'monkeyai-skill-source-'))
  try {
    for (const [name, content] of Object.entries({ ...assets, 'SKILL.md': markdown })) {
      const path = join(source, name)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, content)
    }
    return importSkill(profileDir, source).find(skill => skill.name === skillMeta(markdown).name)!
  } finally { rmSync(source, { recursive: true, force: true }) }
}
