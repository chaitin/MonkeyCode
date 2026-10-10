/**
 * [INPUT]: 依赖设计会话、画布上下文与 ACP 请求。
 * [OUTPUT]: 提供临时消除背景 Agent 的执行入口。
 * [POS]: 临时会话归属到发起任务的设计会话。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import * as acp from '@agentclientprotocol/sdk'
import type { DesignContext, DesignSessions, LayerProgress } from './sessions.ts'
import type { RuntimeRequest } from './layers.ts'

// 消除背景：在 runtime 里开一个一次性会话，让 Agent 看图判断背景类型，必要时先调 media_remove_background
// 把主体放到纯白背景上，再自己写代码把白色背景转成透明。图像接口不能保证输出 PNG，所以透明只能由
// Agent 针对这张图算出，不同背景类型的算法可以不同。Agent 只产出文件，写回画布由调用方原位替换目标容器。
// 一次性会话不写记录、不进列表，跑完一轮 runtime 自己删掉。

export interface BackgroundTarget {
  sourcePath: string
  /** 最终透明 PNG 的工作区相对路径；Agent 必须恰好写到这个位置 */
  outputPath: string
  /** 用户指定要保留的主体；空则由模型自行判断主要前景 */
  subject?: string
}

export function canvasBackgroundPrompt(input: BackgroundTarget): string {
  const subject = input.subject?.trim()
  const subjectRule = subject
    ? `用户指定只保留这个主体：${JSON.stringify(subject)}。其余前景也当成背景去掉。调用 media_remove_background 时必须把这段描述原样作为 prompt 传入。`
    : '用户没有指定主体：保留完整的主要前景。调用 media_remove_background 时不要传 prompt。'
  return `你正在执行一次隔离的画布「消除背景」任务，不要询问用户，也不要输出解释。不要调用 Skill、SkillSearch、Workflow 或其他工具。媒体隔离工具已经预加载，可以直接调用；你还可以使用 Read、Write 和 Bash 在工作区里写并运行脚本。\n\n目标：把 ${JSON.stringify(input.sourcePath)} 的主体分离出来，输出一张背景真正透明（带 Alpha 通道）的 PNG，恰好写到 ${JSON.stringify(input.outputPath)}。${subjectRule}\n\n先判断背景类型，不同背景的去除方式不同，判断结果决定后面的做法：\n1. 用 Read 查看 ${JSON.stringify(input.sourcePath)}。\n2. 纯色底、单主体、边界闭合：跳过模型，直接在第 4 步写代码从原图去底。\n3. 渐变、彩色或照片背景：先调用 mcp__monkeyai-media__media_remove_background，source_path 传 ${JSON.stringify(input.sourcePath)}，得到主体位于纯白背景上的结果，再对该结果去白。第一次结果不合格时可以调整 prompt 重试一次。\n4. 用 Write 在工作区写一个脚本并用 Bash 运行，产出透明 PNG。优先用工作区已安装的图像库（先试 node -e "require.resolve('sharp')"）；没有可用库时用 Node 内置 zlib 直接读写 PNG，不要因为缺少库就放弃。脚本必须满足：\n   - 从图像四边向内做泛洪填充，只吃掉与边框连通的近白像素，保留被深色轮廓包裹的内部白色（高光）。\n   - 清理与主体不连通的细小噪点，避免透明区留下孤立色点。\n   - 对二值蒙版做亚像素羽化得到 Alpha，让边缘放大时不出现阶梯。\n   - 去白边：把主体内部颜色沿边界向外扩散后再套 Alpha，否则半透明像素仍带白色，会形成白圈。\n   不得用全局颜色阈值直接删除所有近白像素。半透明、发丝、烟雾、玻璃、羽毛这类主体不能简单阈值处理：必须估算 Alpha，做不到就结束并说明失败，不要用色键硬凑。\n5. 校验产物：确实带 Alpha（既有透明像素，也保留不透明主体），主体没有被吃光或整块消失。\n6. 多主体时保留与边框连通的背景区域，不要把主体之间的区域或与主体相连的部分当成背景删除。\n7. 只有 ${JSON.stringify(input.outputPath)} 上的产物通过校验，才算完成；最终透明 PNG 必须恰好写在这个路径，不要调用任何画布工具。\n任何工具失败都直接结束，不要尝试其他路径或换成其他工具。`
}

export async function runBackgroundAgent(input: { request: RuntimeRequest; sessions: DesignSessions; context: DesignContext; target: BackgroundTarget; progress: LayerProgress }): Promise<void> {
  const { request, sessions, context } = input
  // 能力进程重启后还没收到生命周期请求时 context 里没有这项：问 runtime，不能拿文本模型白跑一轮
  if ((context.supportsImages ?? await sessions.supportsImages(context.sessionId)) === false) throw new Error('当前会话模型不支持图片识别，请切换到支持视觉的模型后再消除背景')
  const model = await sessions.model(context.sessionId)
  if (!model) throw new Error('当前会话没有可用的模型')
  const created = await request<acp.NewSessionResponse>(acp.methods.agent.session.new, {
    cwd: context.cwd,
    mcpServers: [],
    _meta: { runOnce: true, parentSessionId: context.sessionId, model, mode: 'bypassPermissions', capabilities: { design: { ...context.payload, profile: 'background-agent' } } },
  })
  const release = sessions.delegate(created.sessionId, context.sessionId, input.progress)
  try {
    input.progress({ stage: 'identifying' })
    const result = await request<acp.PromptResponse>(acp.methods.agent.session.prompt, { sessionId: created.sessionId, prompt: [{ type: 'text', text: canvasBackgroundPrompt(input.target) }] })
    if (result.stopReason !== 'end_turn') throw new Error(`消除背景 Agent 未正常完成（${result.stopReason}）`)
  } finally {
    release()
  }
}
