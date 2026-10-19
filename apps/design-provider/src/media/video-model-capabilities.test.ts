/** [INPUT]: 媒体服务与最新网关能力的 HTTP 替身。
 * [OUTPUT]: 验证 Seedance/Agnes 能力查询、参数错误反馈、默认值、参考图限额和缺少尺寸的 MP4 输出。
 * [POS]: 个人媒体模型从目录到实际调用的回归，不访问真实上游。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import type { VideoModelConfig } from '@monkeyai/protocol'
import { MediaService } from './media-service.ts'
import { readVideoDimensions } from './video-metadata.ts'
import { mediaTools } from './tools.ts'

function box(type: string, data: Buffer): Buffer {
  const header = Buffer.alloc(8)
  header.writeUInt32BE(data.length + 8)
  header.write(type, 4)
  return Buffer.concat([header, data])
}
function mp4() {
  const track = Buffer.alloc(84)
  track.writeUInt32BE(1920 * 65536, 76)
  track.writeUInt32BE(1080 * 65536, 80)
  return Buffer.concat([box('ftyp', Buffer.from('isom0000')), box('moov', box('trak', box('tkhd', track)))])
}
function seedance(): VideoModelConfig {
  return {
    modes: ['text_to_video', 'image_to_video', 'first_last_to_video', 'reference_image_to_video'],
    defaults: Object.fromEntries(['text_to_video', 'image_to_video', 'first_last_to_video', 'reference_image_to_video'].map(mode => [mode, { resolution: '720p', aspect_ratio: 'adaptive', duration_seconds: 6, generate_audio: true }])),
    params: [{ name: 'resolution', type: 'string', choices: ['480p', '720p', '1080p'] }, { name: 'aspect_ratio', type: 'string', choices: ['adaptive', '16:9', '9:16'] }, { name: 'duration_seconds', type: 'integer', min: 4, max: 30, step: 1 }, { name: 'generate_audio', type: 'boolean', choices: [true, false] }],
    param_rules: [{ when: { modes: ['image_to_video', 'first_last_to_video'] }, name: 'aspect_ratio', choices: ['adaptive'] }],
    references: [{ role: 'reference_image', max_count: 30, media_type: 'image', mime: ['image/png'], max_bytes: 10 << 20 }],
    reference_modes: [], prompt_max_characters: 2000, prompt_required_when: [{ modes: ['text_to_video'] }],
  }
}
function fixture(config = seedance(), missingDimensions = false, model = 'doubao-seedance-2-5-260628@personal') {
  const submissions: any[] = []
  let uploads = 0, downloads = 0
  const data = mp4()
  const service = new MediaService({
    resolveModel: () => null,
    resolveVideoModel: () => ({ id: 'personal', protocol: 'monkeyai_video', model, baseUrl: 'https://gateway.test/v1', apiKey: 'gateway-key', config }),
    readSource: () => ({ data: Buffer.from('png'), mimeType: 'image/png' }),
    saveArtifact: (_sessionId, input) => ({ sourcePath: 'generated.mp4', mimeType: 'video/mp4', size: input.data.length }),
    fetch: async (input, init) => {
      const path = new URL(String(input)).pathname
      if (path.endsWith('/inputs')) { uploads++; return Response.json({ file_id: 'input-' + uploads }) }
      if (path.endsWith('/generations')) {
        submissions.push(JSON.parse(String(init?.body)))
        return Response.json({ id: 'task', status: 'succeeded', output: { url: '/v1/video.mp4', mime_type: 'video/mp4', width: missingDimensions ? 0 : 1920, height: missingDimensions ? 0 : 1080, duration_ms: 30000, byte_size: data.length } })
      }
      downloads++
      return new Response(data, { headers: { 'content-type': 'video/mp4' } })
    },
  })
  return { service, submissions, counts: () => ({ uploads, downloads }) }
}

test('Seedance 2.5 submits 30 seconds and explicit audio false, using model defaults for omitted fields', async () => {
  const f = fixture()
  const result = await f.service.generateVideo('session', { prompt: '海边日落', mode: 'text_to_video', parameters: { duration_seconds: 30, generate_audio: false } })
  assert.deepEqual(result.generation_parameters, { model: 'personal', resolution: '720p', aspect_ratio: 'adaptive', duration_seconds: 30, generate_audio: false })
  assert.deepEqual(f.submissions[0].params, { resolution: '720p', aspect_ratio: 'adaptive', duration_seconds: 30, generate_audio: false })
  assert.equal(f.submissions[0].model, 'doubao-seedance-2-5-260628@personal')
  await assert.rejects(f.service.generateVideo('session', { prompt: '视频', mode: 'text_to_video', parameters: { duration_seconds: 31 } }), /invalid_media_video_duration/)
  await assert.rejects(f.service.generateVideo('session', { prompt: '视频', mode: 'text_to_video', parameters: { generate_audio: 'false' } }), /invalid_media_video_audio/)
  assert.equal(f.submissions.length, 1)
})

test('Agnes keeps case-sensitive resolutions and rejects unsupported model values before submitting', async () => {
  const config = seedance()
  config.modes = ['text_to_video']
  config.defaults = { text_to_video: { resolution: '720P', aspect_ratio: '16:9', duration_seconds: 6 } }
  config.params = config.params.filter(param => param.name !== 'generate_audio')
  config.params[0]!.choices = ['720P', '1080P', '1K', '2K']
  config.params[2]!.max = 12
  const f = fixture(config)
  for (const resolution of ['720P', '1080P', '1K', '2K']) await f.service.generateVideo('session', { prompt: '视频', mode: 'text_to_video', parameters: { resolution } })
  assert.deepEqual(f.submissions.map(item => item.params.resolution), ['720P', '1080P', '1K', '2K'])
  await assert.rejects(f.service.generateVideo('session', { prompt: '视频', mode: 'text_to_video', parameters: { resolution: '720p' } }), /unsupported_media_video_parameter_value:resolution/)
  await assert.rejects(f.service.generateVideo('session', { prompt: '视频', mode: 'text_to_video', parameters: { duration_seconds: 13 } }), /unsupported_media_video_parameter_value:duration_seconds/)
  assert.equal(f.submissions.length, 4)
})

for (const providerModel of ['agnes-video-2.5@personal', 'agnes-video-2.5-flash@personal']) {
  test(`${providerModel} reports capabilities on unsupported audio without submitting or silently dropping it`, async () => {
    const config = seedance()
    config.modes = ['text_to_video']
    config.defaults = { text_to_video: { resolution: '720P', aspect_ratio: '16:9', duration_seconds: 5 } }
    config.params = config.params.filter(param => param.name !== 'generate_audio')
    config.params[0]!.choices = ['720P']
    config.params[2]!.max = 12
    const f = fixture(config, false, providerModel)
    const handle = mediaTools({ media: f.service, session: () => 'session', canvasTarget: async () => { throw new Error('read-only query must not lock canvas') } })
    const context = { headers: {}, signal: new AbortController().signal, progress: async () => {} }
    const query = await handle('media_get_video_model', {}, context)
    assert.equal(query.isError, undefined)
    assert.deepEqual(query.structuredContent, { model: 'personal', provider_model: providerModel, video_config: config })
    assert.equal(f.submissions.length, 0)
    assert.equal((await handle('media_get_video_model', { anchor_node_id: 'video' }, context)).isError, true)
    for (const generate_audio of [true, false]) {
      const result = await handle('media_generate_video', { prompt: '雨点落入泥土，豆苗萌发', mode: 'text_to_video', parameters: { generate_audio } }, context)
      assert.equal(result.isError, true)
      assert.equal(result.content[0]?.type, 'text')
      assert.deepEqual(JSON.parse((result.content[0] as { text: string }).text), result.structuredContent)
      assert.equal(result.structuredContent?.error, 'unsupported_media_video_parameter:generate_audio')
      assert.equal(result.structuredContent?.submitted, false)
      assert.deepEqual(result.structuredContent?.video_config, config)
      assert.equal(result.structuredContent?.provider_model, providerModel)
      assert.doesNotMatch(JSON.stringify(result), /gateway-key|apiKey|baseUrl/)
    }
    assert.equal(f.submissions.length, 0)
    assert.deepEqual(f.counts(), { uploads: 0, downloads: 0 })
    const generated = await handle('media_generate_video', { model: 'personal', prompt: '雨点落入泥土，豆苗萌发', mode: 'text_to_video' }, context)
    assert.equal(generated.isError, undefined)
    assert.deepEqual(f.submissions[0].params, { resolution: '720P', aspect_ratio: '16:9', duration_seconds: 5 })
    assert.equal(Object.hasOwn(f.submissions[0].params, 'generate_audio'), false)
    assert.equal(f.submissions.length, 1, 'only an explicit corrected call may submit a generation')
  })
}

test('reference limits and optional prompts follow the selected model rather than the old nine-image limit', async () => {
  const f = fixture()
  const references = Array.from({ length: 30 }, (_, index) => ({ role: 'reference_image', source_path: `${index}.png` }))
  await f.service.generateVideo('session', { prompt: '', mode: 'reference_image_to_video', references })
  assert.equal(f.submissions[0].references.length, 30)
  assert.equal(f.submissions[0].prompt, '')
  assert.equal(f.counts().uploads, 30)
  await assert.rejects(f.service.generateVideo('session', { prompt: '', mode: 'text_to_video' }), /invalid_media_generate_video/)
  await assert.rejects(f.service.generateVideo('session', { prompt: '', mode: 'reference_image_to_video', references: [...references, references[0]] }), /invalid_media_video_references/)
  const limited = seedance()
  limited.references[0]!.max_count = 8
  const g = fixture(limited)
  await assert.rejects(g.service.generateVideo('session', { prompt: '视频', mode: 'reference_image_to_video', references: references.slice(0, 9) }), /invalid_media_video_references/)
  assert.equal(g.submissions.length, 0)
  assert.equal(g.counts().uploads, 0)
})

test('mode rules and integer steps cannot be bypassed by the generic parameter choices', async () => {
  const config = seedance()
  config.limits = { text_to_video: { duration_seconds: { min: 4, max: 20, step: 2 } } }
  const f = fixture(config)
  await assert.rejects(f.service.generateVideo('session', { prompt: '', mode: 'image_to_video', references: [{ role: 'first_frame', source_path: 'frame.png' }], parameters: { aspect_ratio: '16:9' } }), /unsupported_media_video_parameter_value:aspect_ratio/)
  await assert.rejects(f.service.generateVideo('session', { prompt: '视频', mode: 'text_to_video', parameters: { duration_seconds: 7 } }), /unsupported_media_video_parameter_value:duration_seconds/)
  assert.equal(f.submissions.length, 0)
})

test('video dimensions missing from the gateway are read from actual MP4 bytes without guessing', async () => {
  const f = fixture(seedance(), true)
  const result = await f.service.generateVideo('session', { prompt: '视频', mode: 'text_to_video' })
  assert.equal(result.width, 1920)
  assert.equal(result.height, 1080)
  assert.deepEqual(readVideoDimensions(mp4(), 'video/mp4'), { width: 1920, height: 1080 })
  assert.equal(readVideoDimensions(Buffer.from('corrupt'), 'video/mp4'), undefined)
  const broken = mp4()
  broken.writeUInt32BE(0xfffffff0, 0)
  assert.equal(readVideoDimensions(broken, 'video/mp4'), undefined)
  assert.equal(readVideoDimensions(mp4(), 'video/webm'), undefined)
})
