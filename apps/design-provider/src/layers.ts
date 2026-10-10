/**
 * [INPUT]: 依赖设计会话、画布上下文与 ACP 请求。
 * [OUTPUT]: 提供临时图层 Agent 的执行入口。
 * [POS]: 临时会话归属到发起任务的设计会话。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import * as acp from '@agentclientprotocol/sdk'
import type { DesignContext, DesignSessions, LayerProgress } from './sessions.ts'

// 自动分层：在 runtime 里开一个一次性会话（docs/RUNTIME-ARCHITECTURE.md 4.5），让 Agent 看图、规划图层、
// 调 media_extract_layers 抠出来，再调 canvas_create_layer_group 写回画布。一次性会话只装设计能力的 layer-agent 配置，
// 不写记录、不进列表，跑完一轮 runtime 自己删掉。它的工具调用带着自己的会话 ID，经 DesignSessions 换成主会话。

export interface LayerTarget { sourcePath: string; replaceNodeId: string; x: number; y: number; width: number; height: number; prompt?: string }

export type RuntimeRequest = <T>(method: string, params: unknown) => Promise<T>

export function canvasLayerPrompt(input: LayerTarget): string {
  const requirement = input.prompt?.trim() ? `\n\n用户对本次分层的要求：${JSON.stringify(input.prompt.trim())}。规划和复核图层时必须优先遵守此要求，特别是用户指定的图层数量与内容；若与图片实际内容冲突，选择最接近且可执行的方案。` : ''
  return `你正在执行一次隔离的画布图层分离任务，不要询问用户，也不要输出解释。不要调用 Skill、SkillSearch、Workflow 或其他工具。媒体分层和画布写回工具已经预加载，可以直接调用。${requirement}\n\n必须严格按顺序完成以下步骤，不得跳过草案复核直接生成：\n1. 使用 Read 查看图片 ${JSON.stringify(input.sourcePath)}。\n2. 在内部形成 1 到 10 个候选图层的草案，按从底到顶排序。每层包含中文 name、可执行的 description、kind（background/object/text/effect）和 0~1 归一化 bounds。此草案不得直接传给任何工具。\n3. 在调用生成工具前，逐项复核并合并草案。只使用一个通用判断标准：用户是否会把这些可见像素作为一个整体选择、移动、隐藏或设样式。合并任何拆开后会破坏共同视觉身份或预期整体变换的条目；只有确实具有独立操作价值的内容才保留为单独图层。颜色、纹理、材质、边界或语义名称不同本身都不是拆层依据。确保所有可见非背景内容恰好归属一次，并重新计算名称、包含/排除描述、顺序和完整 bounds。优先更少、更可靠的图层；普通可编辑文字不要单独做栅格图层。\n4. 只能将步骤 3 复核合并后的图层清单传给 mcp__monkeyai-media__media_extract_layers；source_path 必须是 ${JSON.stringify(input.sourcePath)}，不得省略 layers，也不得用步骤 2 的原始草案调用工具。\n5. 从工具结果中仅保留带 source_path 的成功图层，调用 mcp__monkeyai-canvas__canvas_create_layer_group；将 name 映射为 title，并传入 anchor_node_id=${JSON.stringify(input.replaceNodeId)}、replace_anchor=true、x=${input.x}、y=${input.y}、width=${input.width}、height=${input.height}。\n6. 只有 canvas_create_layer_group 成功后任务才算完成；不得只输出文字后结束。任何工具失败都直接结束，不要尝试其他工具。`
}

export async function runLayerAgent(input: { request: RuntimeRequest; sessions: DesignSessions; context: DesignContext; target: LayerTarget; progress: LayerProgress }): Promise<void> {
  const { request, sessions, context } = input
  // 能力进程重启后还没收到生命周期请求时 context 里没有这项：问 runtime，不能拿文本模型白跑一轮
  if ((context.supportsImages ?? await sessions.supportsImages(context.sessionId)) === false) throw new Error('当前会话模型不支持图片识别，请切换到支持视觉的模型后再分层')
  const model = await sessions.model(context.sessionId)
  if (!model) throw new Error('当前会话没有可用的模型')
  const created = await request<acp.NewSessionResponse>(acp.methods.agent.session.new, {
    cwd: context.cwd,
    mcpServers: [],
    _meta: { runOnce: true, parentSessionId: context.sessionId, model, mode: 'bypassPermissions', capabilities: { design: { ...context.payload, profile: 'layer-agent' } } },
  })
  const release = sessions.delegate(created.sessionId, context.sessionId, input.progress)
  try {
    input.progress({ stage: 'identifying' })
    const result = await request<acp.PromptResponse>(acp.methods.agent.session.prompt, { sessionId: created.sessionId, prompt: [{ type: 'text', text: canvasLayerPrompt(input.target) }] })
    if (result.stopReason !== 'end_turn') throw new Error(`图层识别 Agent 未正常完成（${result.stopReason}）`)
  } finally {
    release()
  }
}
