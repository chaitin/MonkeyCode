import { mkdirSync, writeFileSync } from 'node:fs'
import { contractFiles } from '../src/contract-files.ts'

const dir = new URL('../generated/', import.meta.url)
mkdirSync(dir, { recursive: true })
for (const [name, text] of Object.entries(contractFiles())) {
  writeFileSync(new URL(name, dir), text)
  console.log('wrote generated/' + name)
}
