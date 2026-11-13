/**
 * [INPUT]: 依赖媒体配置查询与图片状态快照。
 * [OUTPUT]: 验证模型配置和本地能力分离，查询无上传或生成副作用。
 * [POS]: 媒体能力查询的工具契约回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { imageProcessing } from './image-processing.ts'
import { MediaService } from './media-service.ts'
import { mediaTools } from './tools.ts'
import type { ResolvedMediaModel } from './types.ts'

function fixture() {
  const wide = { qualities: ['1K', '4K'], aspect_ratios: ['1:1', '16:9'], default_quality: '1K', default_aspect_ratio: '1:1', allowed_aspect_ratios: { '1K': ['1:1', '16:9'], '4K': ['1:1'] } }
  const portrait = { qualities: ['2K'], aspect_ratios: ['3:2', '2:3'], default_quality: '2K', default_aspect_ratio: '2:3', allowed_aspect_ratios: { '2K': ['3:2', '2:3'] } }
  const model = (id: string, config?: ResolvedMediaModel['config']): ResolvedMediaModel => ({
    id, protocol: 'monkeyai_image', model: 'provider-image', baseUrl: 'https://gateway.test/v1', apiKey: 'private-key', headers: { Authorization: 'secret' }, config,
  })
  const selected = new Map<string, ResolvedMediaModel | null>([['a', model('wide', wide)], ['b', model('portrait', portrait)], ['legacy', model('legacy')]])
  const calls: Array<[string, string | undefined]> = []
  let effects = 0
  const forbidden = () => { effects++; throw new Error('只读查询不得生成、上传、保存、读取素材或锁画布') }
  const media = new MediaService({
    resolveModel: (sessionId, modelId) => { calls.push([sessionId, modelId]); return selected.get(sessionId) ?? null },
    readSource: forbidden,
    saveArtifact: forbidden,
    fetch: async () => forbidden(),
  })
  const handle = mediaTools({ media, session: headers => String(headers['x-monkeyai-session-id']), canvasTarget: async () => forbidden() })
  const query = (session: string, args: Record<string, unknown> = {}) => handle('media_get_image_model', args, {
    headers: { 'x-monkeyai-session-id': session }, signal: new AbortController().signal, progress: async () => {},
  })
  return { query, selected, calls, wide, portrait, model, effects: () => effects }
}

test('比例提问读取各会话实际选择的模型，切换后立即返回新能力且不产生媒体副作用', async () => {
  const f = fixture()
  const first = await f.query('a')
  assert.notEqual(first.isError, true)
  assert.deepEqual(first.structuredContent, { model: 'wide', image_config: f.wide, features: { imageProcessing: imageProcessing.snapshot() } })
  assert.deepEqual((await f.query('b')).structuredContent, { model: 'portrait', image_config: f.portrait, features: { imageProcessing: imageProcessing.snapshot() } })
  f.selected.set('a', f.model('switched', f.portrait))
  const switched = await f.query('a')
  assert.deepEqual(switched.structuredContent, { model: 'switched', image_config: f.portrait, features: { imageProcessing: imageProcessing.snapshot() } })
  assert.deepEqual(f.calls, [['a', undefined], ['b', undefined], ['a', undefined]])
  assert.doesNotMatch(JSON.stringify([first, switched]), /private-key|Authorization|apiKey|baseUrl|gateway\.test/)
  assert.equal(f.effects(), 0)
})

test('图片能力查询不允许另选模型、输出目标或生成参数，拒绝后没有解析或媒体副作用', async () => {
  const f = fixture()
  for (const args of [{ model: 'other' }, { anchor_node_id: 'image' }, { anchor_node_id: null }, { parameters: { aspect_ratio: '3:1' } }, { prompt: '生成横幅' }]) {
    const result = await f.query('a', args)
    assert.equal(result.isError, true)
    assert.match(JSON.stringify(result), /invalid_media_image_model_query/)
  }
  assert.deepEqual(f.calls, [])
  assert.equal(f.effects(), 0)
})

test('模型能力缺失或模型未配置时不编造比例、不回落到其他会话或产生生成费用', async () => {
  const f = fixture()
  assert.deepEqual((await f.query('legacy')).structuredContent, { model: 'legacy', image_config: null, features: { imageProcessing: imageProcessing.snapshot() } })
  const missing = await f.query('missing')
  assert.equal(missing.isError, true)
  assert.match(JSON.stringify(missing), /media_model_not_configured/)
  assert.deepEqual(f.calls, [['legacy', undefined], ['missing', undefined]])
  assert.equal(f.effects(), 0)
})
