import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Keep the desktop's copy of the engine's model capability catalog tied to the engine it ships with:
 * thinking fields drive the thinking menu, capacities and image support prefill new model entries.
 * The same table is embedded in the Go runtime (apps/runtime/internal/models); both copies are written
 * together and `pnpm test:runtime-go` fails when they drift apart.
 */
export const ENGINE_MODEL_COPIES = ['packages/protocol/src/engine-models.json', 'apps/runtime/internal/models/engine-models.json']

export function syncEngineModels(source, root, revision) {
  const sourceModels = JSON.parse(readFileSync(join(source, 'internal/provider/models.json'), 'utf8'))
  const pick = (value, keys) => Object.fromEntries(keys.filter(key => value[key] !== undefined).map(key => [key, value[key]]))
  const thinking = ['thinking_control', 'thinking_efforts']
  const models = Object.fromEntries(Object.entries(sourceModels).map(([key, value]) => {
    if (key.startsWith('model:') && /[\[\]\\]/.test(key)) throw new Error('Unsupported model capability pattern: ' + key)
    return [key, {
      ...pick(value, ['context_window', 'max_output', 'supports_images', ...thinking]),
      ...(value.protocols ? { protocols: Object.fromEntries(Object.entries(value.protocols).map(([protocol, caps]) => [protocol, pick(caps, thinking)])) } : {}),
    }]
  }))
  const content = JSON.stringify({ revision, models }, null, 2) + '\n'
  for (const copy of ENGINE_MODEL_COPIES) {
    const output = join(root, copy)
    let previous = ''
    try { previous = readFileSync(output, 'utf8') } catch {}
    if (previous !== content) writeFileSync(output, content)
  }
}
