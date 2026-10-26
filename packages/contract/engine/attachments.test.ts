import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { codeCall, liveRuntime, newSession, requireEngine, toolNames, type ModelMessage } from './harness.ts'

// 附件到真引擎：选中的文件复制进工作区后以路径交给引擎（正文不展开），引擎的 Read 工具能读到它；
// 图片走引擎自己的图片管线，模型收到的是 data URL；历史里附件卡片的名字是原名。

test('picked files reach the real engine as paths and images go through its native image pipeline', { timeout: 120_000 }, async (t) => {
  if (!requireEngine(t)) return
  const marker = 'attachment-roundtrip-7f821 这是附件里的内容'
  const live = await liveRuntime(t, {
    supportsVision: true,
    turn: (body) => {
      const ref = JSON.stringify(body.messages).match(/\[文件\] (\.monkeyai\/uploads\/[^\\\s"]+)/)?.[1]
      assert.deepEqual(toolNames(body), ['ExecuteCode'], 'new sessions follow the engine default tool mode')
      if (ref && !body.messages.some((message) => message.role === 'tool')) return [codeCall({ name: 'Read', arguments: { file_path: ref } })]
      return 'Attachment received.'
    },
  })
  const file = join(live.rt.root, '会议 notes #100%.md')
  writeFileSync(file, marker)
  const { sessionId } = await newSession(live.page, live.rt)
  await live.page.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'Read the attached file.' }, { type: 'resource_link', name: basename(file), uri: pathToFileURL(file).href }] })
  const first = live.model.requests[0]!
  assert.ok(JSON.stringify(first.messages).includes('[文件] .monkeyai/uploads/'), 'the attachment is referenced by its copied path')
  assert.ok(!JSON.stringify(first.messages).includes(marker), 'file contents are not expanded into the prompt')
  const toolMessages = live.model.requests.flatMap((request) => request.messages.filter((message) => message.role === 'tool'))
  assert.ok(JSON.stringify(toolMessages).includes(marker), 'the engine Read tool can read the copied attachment')

  const imageName = '【哲风壁纸】望着天空-章若楠 #1.jpg'
  const image = join(live.rt.root, imageName)
  // .jpg 名字下放 PNG 字节：引擎要按真实格式识别
  writeFileSync(image, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64'))
  const before = live.model.requests.length
  await live.page.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'Describe this image.' }, { type: 'resource_link', name: imageName, uri: pathToFileURL(image).href }] })
  const blocks = live.model.requests.slice(before).flatMap((request) => request.messages.flatMap((message: ModelMessage) => (Array.isArray(message.content) ? message.content as { type: string; image_url?: { url: string } }[] : [])))
  assert.ok(blocks.some((block) => block.type === 'image_url' && block.image_url?.url.startsWith('data:image/png;base64,')), 'the model receives image data through the engine image pipeline')

  const history = await live.page.request<{ messages: { parts: { type: string; name?: string }[] }[] }>('_monkeyai/session/messages', { sessionId })
  const files = history.messages.flatMap((message) => message.parts.filter((part) => part.type === 'file'))
  assert.deepEqual(files.map((part) => part.name), [basename(file), imageName])
  assert.deepEqual(live.model.errors, [])
})
