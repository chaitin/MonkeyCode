import assert from 'node:assert/strict'
import test from 'node:test'
import { generatedMediaPath, publishGeneratedMedia, subscribeGeneratedMedia } from '../src/features/sessions/media-preview.ts'

const completed = (name: string, rawOutput: unknown) => ({
  sessionUpdate: 'tool_call_update' as const,
  toolCallId: 'media-1',
  status: 'completed' as const,
  name,
  rawOutput,
})

test('successful image generation exposes its workspace preview path', () => {
  const path = '.monkeyai/media/generated/12345678-1234-1234-1234-123456789abc.png'
  assert.equal(generatedMediaPath(completed('mcp__monkeyai-media__media_generate_image', JSON.stringify({ source_path: path }))), path)
  assert.equal(generatedMediaPath(completed('mcp__monkeyai-media__media_edit_image', { source_path: path })), path)
})

test('media preview ignores unrelated tools and unsafe or failed output', () => {
  assert.equal(generatedMediaPath(completed('Read', JSON.stringify({ source_path: '.monkeyai/media/generated/a.png' }))), undefined)
  assert.equal(generatedMediaPath(completed('mcp__monkeyai-media__media_generate_image', JSON.stringify({ source_path: '../outside.png' }))), undefined)
  assert.equal(generatedMediaPath({ ...completed('mcp__monkeyai-media__media_generate_image', '{}'), status: 'failed' }), undefined)
})

test('completed media calls notify the active preview subscriber once', () => {
  const seen: Array<[string, string]> = []
  const unsubscribe = subscribeGeneratedMedia((sessionId, path) => seen.push([sessionId, path]))
  const path = '.monkeyai/media/generated/result.webp'
  publishGeneratedMedia('session-1', completed('media_generate_image', JSON.stringify({ source_path: path })))
  unsubscribe()
  publishGeneratedMedia('session-1', completed('media_generate_image', JSON.stringify({ source_path: path })))
  assert.deepEqual(seen, [['session-1', path]])
})
