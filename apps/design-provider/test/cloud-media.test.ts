/**
 * [INPUT]: 依赖整图设计能力、真实 runtime 与验证会话模型的图片网关替身。
 * [OUTPUT]: 验证普通会话只预加载图片工具，产物写入工作区。
 * [POS]: 云电脑普通对话的媒体回归，与设计专家的画布验收互补。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { GATEWAY_KEY, PNG_DATA_URL, startDesign } from './harness.ts'

test('ordinary cloud chat generates an image in its workspace with the selected model', async t => {
  const image = Buffer.from(PNG_DATA_URL.split(',')[1]!, 'base64')
  const calls: string[] = []
  const f = await startDesign(t, {
    imagesOnly: true,
    fetch: async (input, init) => {
      assert.equal(new Headers(init?.headers).get('x-api-key'), GATEWAY_KEY)
      const path = new URL(String(input)).pathname
      if (path === '/v1/images/generations') {
        calls.push(JSON.parse(String(init?.body)).model)
        return Response.json({ id: 'flat', status: 'succeeded', outputs: [{ url: '/v1/result.png', mime_type: 'image/png' }] })
      }
      assert.equal(path, '/v1/result.png')
      return new Response(image, { headers: { 'content-type': 'image/png' } })
    },
  })
  const client = f.client('cloud-media')
  await client.init()
  const id = await client.newSession({ capabilities: { design: { profile: 'media' } }, mediaModels: { image: 'image-model' } })
  assert.deepEqual(f.created(id)?.preload_tools, ['mcp__monkeyai-media__media_edit_image', 'mcp__monkeyai-media__media_generate_image', 'mcp__monkeyai-media__media_get_image_model'])
  const generated = await f.agentTool<{ source_path: string; model: string }>(id, 'monkeyai-media', 'media_generate_image', { prompt: 'Test image', parameters: {} })
  assert.ok(!generated.isError, generated.text)
  assert.equal(generated.result?.model, 'image-model')
  assert.deepEqual(calls, ['image-router@image-model'])
  assert.ok(existsSync(join(f.workspace, generated.result!.source_path)))
  assert.equal(existsSync(join(f.workspace, '.monkeyai/design')), false)
})
