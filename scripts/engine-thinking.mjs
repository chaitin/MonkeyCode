import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Keep the desktop's choice list tied to the capability catalog embedded in its engine. */
export function syncEngineThinking(source, root, revision) {
  const sourceModels = JSON.parse(readFileSync(join(source, 'internal/provider/models.json'), 'utf8'))
  const fields = value => Object.fromEntries(['thinking_control', 'thinking_efforts'].filter(key => value[key] !== undefined).map(key => [key, value[key]]))
  const models = Object.fromEntries(Object.entries(sourceModels).map(([key, value]) => {
    if (key.startsWith('model:') && /[\[\]\\]/.test(key)) throw new Error('Unsupported model capability pattern: ' + key)
    return [key, { ...fields(value), ...(value.protocols ? { protocols: Object.fromEntries(Object.entries(value.protocols).map(([protocol, caps]) => [protocol, fields(caps)])) } : {}) }]
  }))
  const output = join(root, 'packages/protocol/src/engine-thinking.json')
  const content = JSON.stringify({ revision, models }, null, 2) + '\n'
  let previous = ''
  try { previous = readFileSync(output, 'utf8') } catch {}
  if (previous !== content) writeFileSync(output, content)
}
