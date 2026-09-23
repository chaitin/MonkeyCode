import assert from 'node:assert/strict'
import test from 'node:test'
import { generateGrokImage, MediaProviderError } from './media-mcp.ts'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z9rIAAAAASUVORK5CYII='
const config = { id: 'grok-test', protocol: 'grok', baseUrl: 'https://api.x.ai/v1/', apiKey: 'secret', model: 'grok-imagine-image-2.0', timeoutMs: 1000 }

test('Grok adapter translates common parameters and requests base64 generation', async () => {
  let url = '', authorization = '', body: Record<string, unknown> = {}
  const result = await generateGrokImage(
    config,
    { prompt: 'A product hero', parameters: { size: '2K', ratio: '16:9', quality: 'medium' } },
    async (input, init) => {
      url = String(input)
      authorization = new Headers(init?.headers).get('authorization') ?? ''
      body = JSON.parse(String(init?.body)) as Record<string, unknown>
      return Response.json({ data: [{ b64_json: png, mime_type: 'image/png' }] })
    },
  )
  assert.equal(url, 'https://api.x.ai/v1/images/generations')
  assert.equal(authorization, 'Bearer secret')
  assert.deepEqual(body, { model: 'grok-imagine-image-2.0', prompt: 'A product hero', response_format: 'b64_json', aspect_ratio: '16:9', resolution: '2k', quality: 'medium' })
  assert.equal(result.mimeType, 'image/png')
})

test('Grok adapter uses JSON image edits with a data URL', async () => {
  let url = '', body: { image?: { url?: string } } = {}
  await generateGrokImage(
    config,
    { prompt: 'Remove the background', parameters: { resolution: '1k' }, images: [{ data: Buffer.from(png, 'base64'), mimeType: 'image/png' }] },
    async (input, init) => {
      url = String(input)
      body = JSON.parse(String(init?.body))
      return Response.json({ data: [{ b64_json: png }] })
    },
  )
  assert.equal(url, 'https://api.x.ai/v1/images/edits')
  assert.match(body.image?.url ?? '', /^data:image\/png;base64,/)
})

test('Grok adapter rejects unsupported resolution before making a request', async () => {
  let called = false
  await assert.rejects(
    generateGrokImage(config, { prompt: 'A cat', parameters: { size: '4K' } }, async () => { called = true; return Response.json({}) }),
    (error: unknown) => error instanceof MediaProviderError && error.message === 'unsupported_media_image_size',
  )
  assert.equal(called, false)
})

test('Grok provider errors preserve the upstream message without exposing credentials', async () => {
  await assert.rejects(
    generateGrokImage({ ...config, apiKey: 'do-not-leak' }, { prompt: 'A cat', parameters: {} }, async () => Response.json({ error: { message: 'model not available' } }, { status: 400 })),
    (error: unknown) => error instanceof MediaProviderError && error.message === 'media_provider_error_400: model not available' && !error.message.includes('do-not-leak'),
  )
})

test('Grok provider errors preserve a string error body', async () => {
  await assert.rejects(
    generateGrokImage(config, { prompt: 'A cat', parameters: {} }, async () => Response.json({ error: 'content policy rejected the request' }, { status: 400 })),
    (error: unknown) => error instanceof MediaProviderError && error.message === 'media_provider_error_400: content policy rejected the request',
  )
})
