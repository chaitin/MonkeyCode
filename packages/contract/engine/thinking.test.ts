/**
 * [INPUT]: 依赖真实执行设备、引擎、可更新模型目录和本地模型网关。
 * [OUTPUT]: 验证目录外的偏好可以保存、继承、切换，并到达模型请求。
 * [POS]: 思考强度从 ACP 到网关的兼容性回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { jsonFile, MODEL_ID } from '../src/control-plane.ts'
import { liveRuntime, newSession, prompt, requireEngine } from './harness.ts'

test('目录只推荐 high 或默认关闭时，显式档位仍可保存并送达网关', async t => {
  if (!requireEngine(t)) return
  const { cp, rt, page, model } = await liveRuntime(t, { turn: () => 'OK' })
  const catalog = async (enabled: boolean) => {
    cp.resources.files['/api/v1/models'] = jsonFile({
      version: enabled ? 'high-only' : 'disabled',
      model_gateway: { base_url: model.url, authentication: 'api_key' },
      models: [{
        id: MODEL_ID, model: 'deepseek-flash', display_name: 'Flash', protocol: 'openai_chat_completions',
        ownership_type: 'user', user: { id: 'owner', name: 'Owner' }, credit_multiplier: 1,
        context_window_tokens: 128000, max_output_tokens: 1000, supports_vision: false,
        supports_reasoning: enabled, ...(enabled && { reasoning: { supported_efforts: ['high'], default_effort: 'high' } }),
      }],
    })
    await page.request('_monkeyai/config/sync', {})
  }
  await catalog(true)
  const medium = { enabled: true, effort: 'medium' }
  const save = (thinking: typeof medium | null) => page.request('_monkeyai/preferences/model-thinking/set', { model: MODEL_ID, thinking })
  assert.deepEqual(await save(medium), { model: MODEL_ID, thinking: medium })
  const { sessionId } = await newSession(page, rt)
  const send = async (id: string, effort: string) => {
    await prompt(page, id, 'Reply OK.')
    assert.deepEqual(model.requests.at(-1)?.reasoning_effort, effort)
  }
  await send(sessionId, 'medium')
  await page.request('_monkeyai/session/thinking/set', { sessionId, thinking: { enabled: true, effort: 'max' } })
  await send(sessionId, 'max')
  await save(null)
  await page.request('_monkeyai/session/thinking/set', { sessionId, thinking: null })
  await send(sessionId, 'high')

  await catalog(false)
  assert.deepEqual(await save(medium), { model: MODEL_ID, thinking: medium })
  await send((await newSession(page, rt)).sessionId, 'medium')
})
