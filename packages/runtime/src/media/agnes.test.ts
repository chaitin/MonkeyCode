import assert from 'node:assert/strict'
import test from 'node:test'
import { generateAgnesImage, MediaProviderError } from './media-mcp.ts'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z9rIAAAAASUVORK5CYII='

test('Agnes adapter translates dynamic model configuration and returns validated image bytes', async () => {
  let url = '', authorization = '', body: Record<string, unknown> = {}
  const result = await generateAgnesImage(
    { id: 'agnes-test', protocol: 'agnes', baseUrl: 'https://agnes.test/v1/', apiKey: 'secret', model: 'agnes-image-2.5-flash', timeoutMs: 1000 },
    { prompt: 'A product hero', parameters: { size: '2K', ratio: '16:9' } },
    async (input, init) => {
      url = String(input)
      authorization = new Headers(init?.headers).get('authorization') ?? ''
      body = JSON.parse(String(init?.body)) as Record<string, unknown>
      return Response.json({ data: [{ b64_json: png, revised_prompt: 'A refined product hero' }] })
    },
  )
  assert.equal(url, 'https://agnes.test/v1/images/generations')
  assert.equal(authorization, 'Bearer secret')
  assert.equal(body.model, 'agnes-image-2.5-flash')
  assert.equal(body.ratio, '16:9')
  assert.equal(body.return_base64, true)
  assert.equal(result.mimeType, 'image/png')
  assert.equal(result.revisedPrompt, 'A refined product hero')
  assert.equal(result.data.subarray(1, 4).toString('ascii'), 'PNG')
})

test('Agnes adapter sends reference images for image editing', async () => {
  let body: { return_base64?: boolean; extra_body?: { image?: string[]; input_fidelity?: string } } = {}
  await generateAgnesImage(
    { id: 'agnes-test', protocol: 'agnes', baseUrl: 'https://agnes.test/v1', apiKey: 'secret', model: 'agnes-image-2.5-flash' },
    { prompt: 'Remove the background', parameters: { input_fidelity: 'high' }, images: [{ data: Buffer.from(png, 'base64'), mimeType: 'image/png' }] },
    async (_input, init) => { body = JSON.parse(String(init?.body)); return Response.json({ data: [{ b64_json: png }] }) },
  )
  assert.equal(body.return_base64, false)
  assert.match(body.extra_body?.image?.[0] ?? '', /^data:image\/png;base64,/)
  assert.equal(body.extra_body?.input_fidelity, 'high')
})

test('Agnes 2.0 rejects tier sizes and ratios before making a request', async () => {
  let called = false
  await assert.rejects(
    generateAgnesImage(
      { id: 'agnes-test', protocol: 'agnes', baseUrl: 'https://agnes.test/v1', apiKey: 'secret', model: 'agnes-image-2.0-flash' },
      { prompt: 'A cat', parameters: { size: '2K' } },
      async () => { called = true; return Response.json({}) },
    ),
    (error: unknown) => error instanceof MediaProviderError && error.message === 'unsupported_media_image_size',
  )
  assert.equal(called, false)
})

test('Agnes errors do not expose credentials or response bodies', async () => {
  await assert.rejects(
    generateAgnesImage(
      { id: 'agnes-test', protocol: 'agnes', baseUrl: 'https://agnes.test/v1', apiKey: 'do-not-leak', model: 'agnes-image-2.5-flash' },
      { prompt: 'A cat', parameters: {} },
      async () => new Response('secret upstream body', { status: 500 }),
    ),
    (error: unknown) => error instanceof MediaProviderError && error.message === 'media_provider_error_500' && !error.message.includes('do-not-leak') && !error.message.includes('secret upstream body'),
  )
})
