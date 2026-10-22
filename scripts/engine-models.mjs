// [INPUT]: 依赖锁定引擎的模型能力表、源码修订和两端生成文件。
// [OUTPUT]: 同步 Web 与 Go 的模型能力，保留内容相同的 CRLF 检出。
// [POS]: 引擎构建的模型契约生成步骤，不执行模型调用。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Keep the desktop's copy of the engine's model capability catalog tied to the engine it ships with:
 * thinking fields drive the thinking menu, capacities and image support prefill new model entries.
 * The same table is embedded in the Go runtime (apps/runtime/internal/models); both copies are written
 * together and `pnpm test:runtime-go` fails when they drift apart.
 */
export const ENGINE_MODEL_COPIES = ['packages/protocol/src/engine-models.json', 'apps/runtime/internal/models/engine-models.json']

// Windows 的 core.autocrlf 会在检出时把 LF 换成 CRLF，和仓库里的 LF 内容逐字节不同。
// 只比换行就重写的话，发行门禁的 git status --porcelain 会把干净的工作区判成有改动，打包直接中止。
const normalizeNewlines = text => text.replaceAll('\r\n', '\n')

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
    // 内容一致的 CRLF 检出保持原样，避免把「只有换行不同」重写成未提交改动。
    if (normalizeNewlines(previous) !== content) writeFileSync(output, content)
  }
}
