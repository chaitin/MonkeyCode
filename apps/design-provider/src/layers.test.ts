import assert from 'node:assert/strict'
import test from 'node:test'
import * as acp from '@agentclientprotocol/sdk'
import { canvasLayerPrompt, runLayerAgent, type LayerTarget, type RuntimeRequest } from './layers.ts'
import { DesignSessions } from './sessions.ts'

const target: LayerTarget = { sourcePath: '/workspace/source.png', replaceNodeId: 'node-1', x: 10, y: 20, width: 300, height: 200 }

test('layer agent must review and merge a draft before generation', () => {
  const prompt = canvasLayerPrompt(target)
  const draft = prompt.indexOf('候选图层的草案')
  const review = prompt.indexOf('逐项复核并合并草案')
  const generate = prompt.indexOf('mcp__monkeyai-media__media_extract_layers')
  assert.ok(draft >= 0 && review > draft && generate > review)
  assert.match(prompt, /是否会把这些可见像素作为一个整体选择、移动、隐藏或设样式/)
  assert.match(prompt, /颜色、纹理、材质、边界或语义名称不同本身都不是拆层依据/)
  assert.match(prompt, /不得用步骤 2 的原始草案调用工具/)
  assert.match(prompt, /replace_anchor=true/)
})

test('run-once layer agent keeps draft review and generation in one turn', async () => {
  const calls: Array<{ method: string; params: any }> = []
  const request: RuntimeRequest = async <T>(method: string, params: unknown): Promise<T> => {
    calls.push({ method, params })
    if (method === acp.methods.agent.session.new) return { sessionId: 'layer-agent-1' } as T
    return { stopReason: 'end_turn' } as T
  }
  const sessions = new DesignSessions(async () => ({ cwd: '/workspace', model: 'vision-model', supportsImages: true, capabilities: { design: {} } }))
  const progress: string[] = []
  await runLayerAgent({
    request,
    sessions,
    context: { sessionId: 'parent-1', cwd: '/workspace', payload: {}, supportsImages: true },
    target,
    progress: value => progress.push(value.stage),
  })

  const prompts = calls.filter(call => call.method === acp.methods.agent.session.prompt)
  assert.equal(prompts.length, 1)
  assert.match(prompts[0]!.params.prompt[0].text, /不得跳过草案复核直接生成/)
  assert.deepEqual(progress, ['identifying'])
})
