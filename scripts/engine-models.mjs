// [INPUT]: 依赖锁定引擎的模型能力表、源码修订和两端生成文件。
// [OUTPUT]: syncEngineModels 同步两份模型表；checkPinnedEngineModels 只读校验并返回锁定修订。
// [POS]: 引擎构建、发版前检查和 CI 共用同一生成规则，忽略检出时的换行差异。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveEngineSource } from './engine-source.mjs'
import { isMain } from './is-main.mjs'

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

function compareEngineModels(source, root, revision) {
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
  const stale = ENGINE_MODEL_COPIES.filter(copy => {
    try {
      return normalizeNewlines(readFileSync(join(root, copy), 'utf8')) !== content
    } catch (error) {
      if (error.code === 'ENOENT') return true
      throw error
    }
  })
  return { content, stale }
}

export function syncEngineModels(source, root, revision) {
  const { content, stale } = compareEngineModels(source, root, revision)
  for (const copy of stale) writeFileSync(join(root, copy), content)
}

export function checkPinnedEngineModels(root) {
  const { directory, revision } = resolveEngineSource(root)
  const { stale } = compareEngineModels(directory, root, revision)
  if (stale.length) {
    throw new Error(`模型表与锁定引擎 ${revision} 不一致：\n  ${stale.join('\n  ')}\n运行 pnpm engine 同步模型表，将改动提交到 main 后重试。`)
  }
  return revision
}

if (isMain(import.meta.url)) {
  try {
    console.log(checkPinnedEngineModels(fileURLToPath(new URL('../', import.meta.url))))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
