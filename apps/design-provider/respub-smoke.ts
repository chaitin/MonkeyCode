/**
 * [INPUT]: 依赖调试配置、统一资源客户端与物化函数。
 * [OUTPUT]: 提供不启动 Electron/runtime 的 respub 真实验证入口：按 kind 取一个样本并校验。
 * [POS]: 线上资源的联调脚本；只打印阶段与结果，不打印 secret、token 或媒体地址。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DesignResourceKind } from '@monkeyai/protocol'
import { readDesignDebugConfig } from './src/config.ts'
import { createDesignTransport } from './src/catalog/transport.ts'
import { createResourceClient } from './src/catalog/resource-client.ts'
import { materializeDesignSystem, materializeVisualStyle } from './src/catalog/design-resources.ts'

const USAGE = '用法：node apps/design-provider/respub-smoke.ts <style|design-system|template|direction|taxonomy>'

async function main(): Promise<void> {
  const target = (process.argv[2] ?? '').trim()
  if (!target) {
    console.error(USAGE)
    process.exit(2)
  }
  const debug = readDesignDebugConfig({ allowed: true })
  if (!debug) {
    console.error('未启用调试：请设置 MONKEYAI_DESIGN_RESPUB_BASEURL 与 MONKEYAI_DESIGN_RESPUB_JWT_SECRET')
    process.exit(2)
  }
  const transport = createDesignTransport({
    request: async () => { throw new Error('runtime unavailable: this script talks to respub directly') },
    endpoint: () => null,
    debug,
  })
  const client = createResourceClient(transport)
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-respub-smoke-'))
  try {
    console.log(`base=${debug.baseUrl}`)
    if (target === 'taxonomy') {
      const taxonomy = await client.taxonomy('respub')
      console.log(`ok taxonomy modes=${taxonomy.modes.length} categories=${taxonomy.categories.length}`)
      return
    }
    const kind: DesignResourceKind = target === 'style' ? 'style' : target === 'design-system' ? 'design-system' : target === 'direction' ? 'direction' : 'template'
    console.log(`list ${kind}`)
    const items = await client.list('respub', kind, { page: 1, pageSize: 1 })
    const first = items[0]
    if (!first) throw new Error(`no ${kind} resources`)
    console.log(`detail ${kind} id=${first.ref.id}`)
    const detail = await client.detail('respub', kind, first.ref.id, first.ref.digest)
    if (kind === 'template') {
      if (!detail.downloadable) {
        console.log('ok template prompt-only')
        return
      }
      const archive = await client.download('respub', detail.ref)
      console.log(`ok template zip bytes=${archive.bytes.byteLength} etag=${archive.etag ? 'present' : 'missing'}`)
      return
    }
    if (kind === 'style') {
      const resource = await materializeVisualStyle(root, detail.ref, client)
      console.log(`ok style files=${resource.files.join(',')}`)
      return
    }
    if (kind === 'design-system') {
      const resource = await materializeDesignSystem(root, detail.ref, client)
      console.log(`ok design-system files=${resource.files.length}`)
      return
    }
    console.log(`ok direction id=${detail.ref.id}`)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

void main().catch(error => {
  // 只打印失败分类与消息；错误对象里不含 token（transport 从不把 token 放进错误）
  console.error(`失败：${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})
