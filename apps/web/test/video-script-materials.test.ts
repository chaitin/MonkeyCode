/**
 * [INPUT]: 使用已保存的脚本标记、附件正文、素材路径及提交角色。
 * [OUTPUT]: 验证提示词提取、时长、引用顺序及本地化所需的原因码。
 * [POS]: 脚本解析的纯逻辑回归。用户正文和路径独立于界面语言。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { scriptGenerationDuration, scriptReferenceBindings, scriptReferenceErrors, videoPromptWithTexts, videoScriptPrompt } from '../src/features/design-canvas/video-script-materials.ts'

const image = (id: string) => ({ id, title: id === 'cat' ? '三花猫' : id === 'room' ? '糖坊' : id, sourcePath: `.monkeyai/design/canvas/assets/images/${id}.png` })
const text = (content: string) => ({ id: 'shot', title: '分镜 01', content })
const ref = (id: string, purpose = '身份', order = 1) => `REF-${id}（顺序：${order}）· assets/images/${id}.png《${id}》（用途：${purpose}；控制：本镜；不得控制：其他状态）`

test('explicit execution body is extracted without sending management fields or altering ordinary text', () => {
  const content = `## 分镜 01\n- 时长：6 秒\n- 输入参考图：${ref('cat')}\n### 可复制提示词\n> 猫向右迈步。\n>\n> 环境声贯穿，不生成字幕。\n### 验收说明\n不要发送这个章节`
  assert.equal(videoScriptPrompt(content), '猫向右迈步。\n\n环境声贯穿，不生成字幕。')
  assert.equal(videoPromptWithTexts(' 补充说明 ', [text(content)]), '补充说明\n\n猫向右迈步。\n\n环境声贯穿，不生成字幕。')
  const plain = '## 分镜\n- 对白：原文完整保留\n### 冻结关键帧提示词\n静态起点'
  assert.equal(videoScriptPrompt(plain), plain)
  assert.equal(videoScriptPrompt('### 可复制提示词\n\n'), '### 可复制提示词\n\n', '空正文不能悄悄删除附件')
})

test('reference slots resolve by actual paths in declared order, not canvas order or titles', () => {
  const plan = scriptReferenceBindings([text(`- **输入参考图**：${ref('room', '地理')}；${ref('cat', '身份', 2)}`)], [image('cat'), image('room')])
  assert.equal(plan.declared, true)
  assert.deepEqual(plan.errors, [])
  assert.deepEqual(plan.bindings.map(binding => binding.image.id), ['room', 'cat'])
  const missing = scriptReferenceErrors(plan, 'reference_image_to_video', [{ role: 'reference_image', sourcePath: image('cat').sourcePath }])
  assert.deepEqual(missing, [{ key: 'unattached', title: '糖坊' }])
  assert.deepEqual(scriptReferenceErrors(plan, 'reference_image_to_video', plan.bindings.map(binding => ({ role: 'reference_image', sourcePath: binding.image.sourcePath }))), [])
  const reversed = [...plan.bindings].reverse().map(binding => ({ role: 'reference_image' as const, sourcePath: binding.image.sourcePath }))
  assert.equal(scriptReferenceErrors(plan, 'reference_image_to_video', reversed)[0]?.key, 'orderMismatch')
  assert.equal(scriptReferenceErrors(plan, 'reference_image_to_video', [...reversed.reverse(), { role: 'reference_image', sourcePath: image('unrelated').sourcePath }])[0]?.key, 'orderMismatch')
})

test('current canvas storyboard reference notation also resolves actual scene and role pictures', () => {
  const plan = scriptReferenceBindings([text('- **输入参考图**：REF-P1-A＝三花猫（用途：身份；assets/images/cat.png）· REF-L1＝糖坊（用途：地理；assets/images/room.png）\n\n### 冻结关键帧提示词\nassets/images/unrelated.png')], [image('cat'), image('room')])
  assert.deepEqual(plan.errors, [])
  assert.deepEqual(plan.bindings.map(binding => binding.image.id), ['cat', 'room'])
})

test('missing, ambiguous, planned and partial references never count as ready', () => {
  for (const content of [`- 输入参考图：${ref('missing')}`, `- 输入参考图：${ref('cat')}；待补参考图：糖坊`, '- 输入参考图：PLAN-SHOT-START（顺序：1）· SHOT-01《首帧》（用途：起始帧）', '- 输入参考图：无']) {
    assert.ok(scriptReferenceBindings([text(content)], [image('cat')]).errors.length > 0, content)
  }
  const duplicate = { ...image('cat'), id: 'other', sourcePath: '.monkeyai/design/other/assets/images/cat.png' }
  assert.equal(scriptReferenceBindings([text(`- 输入参考图：${ref('cat')}`)], [image('cat'), duplicate]).errors[0]?.key, 'ambiguous')
  const absolute = ref('cat').replace('assets/images/cat.png', image('cat').sourcePath)
  assert.deepEqual(scriptReferenceBindings([text(`- 输入参考图：${absolute}`)], [image('cat'), duplicate]).errors, [], '完整画布路径只匹配准确画布')
  assert.equal(scriptReferenceBindings([text('- 输入参考图：无（创作者已明确选择文生视频）')], []).declared, false)
  assert.equal(scriptReferenceBindings([text('普通说明，不声明参考')], []).declared, false)
})

test('first and last frame roles are checked exactly, with reference mode as an explicit combined route', () => {
  const plan = scriptReferenceBindings([text(`- 输入参考图：${ref('start', '起始帧')}；${ref('end', '结束帧', 2)}`)], [image('start'), image('end')])
  assert.deepEqual(plan.bindings.map(binding => binding.role), ['first_frame', 'last_frame'])
  const references = plan.bindings.map(binding => ({ role: binding.role, sourcePath: binding.image.sourcePath }))
  assert.deepEqual(scriptReferenceErrors(plan, 'first_last_to_video', references), [])
  assert.equal(scriptReferenceErrors(plan, 'first_last_to_video', [...references].reverse().map(reference => ({ ...reference, role: reference.role === 'first_frame' ? 'last_frame' : 'first_frame' }))).length, 2)
  assert.deepEqual(scriptReferenceErrors(plan, 'reference_image_to_video', references.map(reference => ({ ...reference, role: 'reference_image' }))), [])
})

test('reference declarations can span lines and do not consume later fields', () => {
  const content = `- 输入参考图：\n${ref('cat')}\n${ref('room', '地理', 2)}\n- 声音：assets/images/unrelated.png\n### 可复制提示词\n> 动作正文`
  const plan = scriptReferenceBindings([text(content)], [image('cat'), image('room')])
  assert.deepEqual(plan.errors, [])
  assert.equal(plan.bindings.length, 2)
})

test('explicit slot numbering controls request order and invalid numbering is reported', () => {
  const plan = scriptReferenceBindings([text(`- 输入参考图：${ref('cat', '身份', 2)}；${ref('room', '地理', 1)}`)], [image('cat'), image('room')])
  assert.deepEqual(plan.errors, [])
  assert.deepEqual(plan.bindings.map(binding => binding.image.id), ['room', 'cat'])
  for (const order of [1, 3]) assert.equal(scriptReferenceBindings([text(`- 输入参考图：${ref('cat')}；${ref('room', '地理', order)}`)], [image('cat'), image('room')]).errors[0]?.key, 'numbering')
})

test('only one declared task duration is accepted; independent shots are not silently summed', () => {
  assert.deepEqual(scriptGenerationDuration([text('- **时长**：10 秒')]), { duration: 10 })
  assert.deepEqual(scriptGenerationDuration([text('- 时长：6s')]), { duration: 6 })
  assert.deepEqual(scriptGenerationDuration([text('普通附件')]), {})
  assert.equal(scriptGenerationDuration([text('- 时长：待确认')]).error, 'durationMissing')
  assert.equal(scriptGenerationDuration([text('- 时长：5 秒'), { ...text('- 时长：5 秒'), id: 'other' }]).error, 'multipleShots')
  const multiple = '## 任务一\n### 可复制提示词\n> 镜头一\n## 任务二\n### 可复制提示词\n> 镜头二'
  assert.equal(videoScriptPrompt(multiple), multiple, '多个执行段不能只截取第一段')
  assert.equal(scriptGenerationDuration([text(multiple)]).error, 'multipleTasks')
})
