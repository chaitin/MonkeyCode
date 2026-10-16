import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { TextCanvasNode } from '@monkeyai/protocol'
import { assetVisualAction, fitTextOverview, nextTextAction, textSourceChanged, textWorkflowPrompt } from '../src/features/design-canvas/text-workflow.ts'
import { blankContainerPlacement } from '../src/features/design-canvas/container-placement.ts'
import { fitView } from '../src/features/design-canvas/navigation-geometry.ts'

const note: TextCanvasNode = { id: 'text-1', type: 'text', x: 0, y: 0, width: 280, height: 180, zIndex: 0, content: '猫咪侦探', contentFormat: 'markdown', textRole: 'note', fontFamily: 'Arial', fontSize: 14, fontWeight: 400, color: '#111111', textAlign: 'left', lineHeight: 1.6, letterSpacing: 0 }

test('new whiteboards match image dimensions at every zoom without magnifying notebook text', () => {
  const viewport = { width: 1200, height: 900 }
  for (const scale of [0.01, 0.05, 0.29, 0.5, 1, 2, 3.61, 4]) {
    const input = { origin: { x: 500, y: 300 }, viewport, offset: { x: 0, y: 0 }, scale }
    const rect = blankContainerPlacement({ ...input, kind: 'text' })
    assert.deepEqual(rect, blankContainerPlacement({ ...input, kind: 'image' }))
  }
  const view = fitTextOverview([note], [note], viewport, {}, fitView([note], viewport))
  assert.equal(view.scale, 1)
  const old = { ...note, fontSize: 32, width: 360, height: 120 }
  assert.equal(fitTextOverview([old], [old], viewport, {}, fitView([old], viewport)).scale * old.fontSize, 14)
  const video = { id: 'v', type: 'video' as const, x: 0, y: 0, width: 244, height: 244, zIndex: 0, source: '', empty: true as const }
  const original = fitView([video], viewport)
  assert.equal(fitTextOverview([video], [video], viewport, {}, original), original)
})

test('script actions stop at each confirmation and refer to current canvas content', () => {
  assert.equal(nextTextAction(note), 'outline')
  assert.equal(nextTextAction({ ...note, textRole: 'outline' }), 'script')
  assert.equal(nextTextAction({ ...note, textRole: 'script' }), 'assets')
  assert.equal(nextTextAction({ ...note, textRole: 'assets' }), 'storyboard')
  assert.equal(nextTextAction({ ...note, textRole: 'storyboard' }), undefined)
  assert.equal(nextTextAction({ ...note, textRole: 'note' }), 'outline')
  assert.equal(assetVisualAction({ ...note, textRole: 'assets' }), 'visuals')
  assert.equal(assetVisualAction({ ...note, textRole: 'script' }), undefined)
  assert.equal(assetVisualAction(note), undefined)
  for (const action of ['outline', 'script', 'assets', 'storyboard'] as const) {
    const prompt = textWorkflowPrompt(note, action)
    assert.match(prompt, /text-1/)
    assert.match(prompt, /读取该节点最新正文/)
    assert.match(prompt, /不生成图片、视频、配音或音乐/)
    assert.doesNotMatch(prompt, /猫咪侦探/, '不把旧正文当成新的事实来源')
  }
  assert.match(textWorkflowPrompt(note, 'outline'), /等我确认后再写完整剧本/)
  assert.match(textWorkflowPrompt(note, 'storyboard'), /sourceNodeId.*sourceContent/)
  assert.match(textWorkflowPrompt(note, 'storyboard'), /source_node_id=原剧本ID/)
  assert.match(textWorkflowPrompt(note, 'storyboard'), /省略 width\/height.*沿用原剧本的容器尺寸和字号/)
  assert.doesNotMatch(textWorkflowPrompt(note, 'storyboard'), /新建紧凑文本卡片/)
})

test('visual settings come between the script and the storyboard, and only confirmed assets get images', () => {
  const script = textWorkflowPrompt({ ...note, textRole: 'script' }, 'assets')
  assert.match(script, /short-drama-assets/)
  assert.match(script, /按人物、造型、地点、道具分节/)
  assert.match(script, /识别锚点必须可见、可生成、可比较/)
  assert.match(script, /不写图片提示词，不生成媒体/)
  assert.match(script, /textRole=assets/)
  assert.match(script, /sourceNodeId=原剧本ID/)
  assert.match(script, /完成后停下，等我确认再生成角色图和场景图/)
  const visuals = textWorkflowPrompt({ ...note, textRole: 'assets' }, 'visuals')
  assert.match(visuals, /media_generate_image/)
  assert.match(visuals, /canvas_create_image/)
  assert.match(visuals, /每个有识别锚点的角色一张角色板/)
  assert.match(visuals, /显式传 x\/y.*不与已有节点重叠/)
  assert.match(visuals, /不虚构设定没有的身份、服装、品牌或文字/)
  assert.match(visuals, /不生成视频、配音或音乐/)
  assert.doesNotMatch(visuals, /只创作文稿/, '资产出图是已确认的媒体生成，不再套用纯文稿边界')
  const storyboard = textWorkflowPrompt({ ...note, textRole: 'assets' }, 'storyboard')
  assert.match(storyboard, /沿它的 sourceNodeId 找到本次要拆分镜的原剧本/)
  assert.doesNotMatch(storyboard, /缺少的视觉设定列为待确认/)
})

test('storyboards use one container per shot and reuse only the matching source and shot', () => {
  const prompt = textWorkflowPrompt({ ...note, textRole: 'script' }, 'storyboard')
  assert.match(prompt, /每个镜头一个独立文本容器/)
  assert.match(prompt, /禁止把多个镜头合并写进同一个容器/)
  assert.match(prompt, /标题包含明确镜号/)
  assert.match(prompt, /sourceNodeId=原剧本ID 且镜号相同.*复用已有单镜节点/)
  assert.match(prompt, /不能只凭来源相同就反复覆盖同一节点/)
  assert.match(prompt, /旧的合并分镜稿仅作拆分参考，保留不覆盖/)
  assert.match(prompt, /缺失的镜头逐个调用 canvas_create_text/)
  assert.match(prompt, /按镜号从左到右、从上到下网格排列.*不重叠/)
  assert.match(prompt, /对每个镜头节点分别用 canvas_update_node/)
  assert.doesNotMatch(prompt, /复用引用该剧本的已有分镜节点；/)
})

test('script requests plan complete video segments within four to fifteen seconds', () => {
  const prompt = textWorkflowPrompt({ ...note, textRole: 'outline' }, 'script')
  assert.match(prompt, /每段视频 4–15 秒，整数/)
  assert.match(prompt, /完整对白、动作、停顿和反应/)
  assert.match(prompt, /具体模型合法档位的交集/)
  assert.match(prompt, /短内容合并.*语义与可见状态闭合处留拆段点/)
  assert.match(prompt, /不靠加速台词、截词或默认生成后裁取短镜补救/)
  assert.match(prompt, /各段预算合计满足整片目标/)
  assert.match(prompt, /场景和整集可以跨多段.*不提前输出正式分镜/)
  assert.match(prompt, /完成后停下，等我确认再做视觉设定/)
})

test('storyboard requests use one duration for planning, prompts and generation', () => {
  const prompt = textWorkflowPrompt({ ...note, textRole: 'script' }, 'storyboard')
  assert.match(prompt, /每镜 4–15 秒，整数/)
  assert.match(prompt, /分镜、视频提示词与单镜生成请求必须使用同一时长/)
  assert.match(prompt, /短于 4 秒先合并同场相关内容，超过 15 秒先拆分/)
  assert.match(prompt, /不默认生成后裁取短镜来绕过规划/)
  assert.match(prompt, /具体模型、模式、分辨率和合法时长档位并取交集/)
  assert.match(prompt, /不能只检查 min\/max/)
  assert.match(prompt, /生成时长待确认、不可提交/)
  assert.match(prompt, /每镜只写一个「时长」，不提供特殊裁取例外/)
  assert.match(prompt, /旧稿出现两套秒数时先回到分镜统一并取得确认/)
  assert.match(prompt, /完整对白、必要动作和终点必须在本镜时长内完成/)
  assert.doesNotMatch(prompt, /剪辑区间|区分成片时长与生成时长|生成素材时长合计/)
  assert.match(prompt, /短镜不一律补长.*超上限按可见状态闭合点拆分/)
  assert.match(prompt, /不机械地一句台词一镜，不设固定分镜数量/)
  assert.match(prompt, /目标总时长、分镜数、分镜时长合计、生成任务数和待确认项/)
  assert.match(prompt, /各镜合计满足整片目标/)
  assert.match(prompt, /未确认编组时只给候选任务数/)
  assert.doesNotMatch(prompt, /Grok|MiniMax|Agnes|Seedance/, '入口不复制容易过期的模型时长表')
})

test('upstream changes mark downstream drafts without mutating their content', () => {
  const storyboard = { ...note, id: 'boards', textRole: 'storyboard' as const, content: '镜头1', sourceNodeId: note.id, sourceContent: note.content }
  assert.equal(textSourceChanged(storyboard, [note, storyboard]), false)
  assert.equal(textSourceChanged(storyboard, [{ ...note, content: '新的剧本' }, storyboard]), true)
  assert.equal(textSourceChanged(storyboard, [storyboard]), true)
  assert.equal(storyboard.content, '镜头1')
  assert.equal(textSourceChanged(note, [note]), false)
})
