import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const expert = new URL('../../../packages/design-expert/', import.meta.url)
const read = (path: string) => readFileSync(new URL(path, expert), 'utf8')
interface Step {
  id: string
  skills: string[]
  instructions: string
  write_policy: string
  transitions: { manual: Record<string, string> }
}
interface Workflow {
  version: number
  write_policies: Record<string, { block_tools: string[]; allow_tools?: string[]; allow_tool_prefixes?: string[] }>
  routes: { id: string; steps: Step[] }[]
}
const workflow = (name: string): Workflow => JSON.parse(read(`skills/${name}/workflow.json`))
const storyboard = workflow('short-drama-storyboard-workflow')
const steps = (value: Workflow) => value.routes[0]!.steps
const step = (value: Workflow, id: string) => steps(value).find(step => step.id === id)!
const protocol = read('skills/short-drama-production-protocol/SKILL.md')
const compact = (value: string) => value.replace(/\s+/g, '')

test('storyboard workflow is the only registered production graph with isolated media access', () => {
  const manifest = JSON.parse(read('expert.json')) as { skills: { path: string }[] }
  const registered = new Set(manifest.skills.map(skill => skill.path.slice('skills/'.length)))
  assert.ok(!registered.has('short-drama-video-workflow'))
  for (const [name, definition] of [['short-drama-storyboard-workflow', storyboard]] as const) {
    assert.ok(registered.has(name))
    assert.equal(definition.version, 2)
    assert.equal(definition.routes.length, 1)
    assert.equal(steps(definition)[0]!.id, 'inspect')
    const ids = steps(definition).map(step => step.id)
    assert.equal(new Set(ids).size, ids.length)
    for (const entry of steps(definition)) {
      assert.ok(entry.skills.includes('short-drama-production-protocol'))
      for (const skill of entry.skills) assert.ok(registered.has(skill), `${name}: ${skill}`)
      assert.ok(definition.write_policies[entry.write_policy])
      for (const target of Object.values(entry.transitions.manual)) assert.ok(target === 'completed' || ids.includes(target), `${name}: ${target}`)
    }
    const policy = definition.write_policies.production!
    assert.ok(policy.block_tools.includes('Write'))
    assert.ok(policy.block_tools.includes('Edit'))
    assert.ok(!policy.allow_tool_prefixes?.some(prefix => 'mcp__monkeyai-media__media_generate_video'.startsWith(prefix)))
    assert.ok(!policy.allow_tools?.includes('mcp__monkeyai-media__media_generate_video'))
  }
  assert.equal(storyboard.routes[0]!.id, 'storyboard')
  assert.doesNotMatch(protocol.split('---')[1]!, /^visibility: internal\s*$/m, 'internal 技能只能由单一 owner 加载，共享协议必须可直接加载以处理已有视频操作')
})

test('storyboard workflow resumes manuscripts and terminates only at the saved and reviewed storyboard boundary', () => {
  const inspect = step(storyboard, 'inspect')
  assert.match(inspect.instructions, /create_storyboards带operation_id和精确expected_source_content/)
  assert.deepEqual(inspect.transitions.manual, { script: 'script', plan: 'plan', shots: 'shots', review: 'review', video_plan: 'video_plan', complete: 'deliver', paused: 'pause' })
  assert.deepEqual(step(storyboard, 'script').skills, ['short-drama-production-protocol', 'short-drama-write', 'short-drama-storyboard'])
  assert.ok(step(storyboard, 'plan').skills.includes('short-drama-assets'))
  assert.ok(step(storyboard, 'shots').skills.includes('short-drama-storyboard'))
  assert.match(step(storyboard, 'deliver').instructions, /read.*recovery.storyboard_complete.*缺失就返回 inspect/)
  assert.match(step(storyboard, 'deliver').instructions, /不检查视频入口/)
  assert.match(step(storyboard, 'deliver').instructions, /不创建视频任务、图片或工程/)
  assert.doesNotMatch(JSON.stringify(storyboard), /点击“制作视频”|storyboard_video_entry/)
  const specialists = steps(storyboard).flatMap(step => step.skills)
  assert.ok(!specialists.includes('short-drama-image-prompts'))
  assert.ok(!specialists.includes('short-drama-video-prompts'))
  assert.doesNotMatch(JSON.stringify(storyboard), /media_generate_|video_settings|payment|production-contract\.md/)
})

test('script timing, immutable user targets and per-shot second-pass reviews survive the workflow migration', () => {
  const script = compact(step(storyboard, 'script').instructions)
  for (const pattern of [/写完整可表演剧本/, /recommend_duration/, /expected_source_content/, /真实并行才重叠/, /不按字速或分镜合计估时/, /缺目标按duration原生问答确认一次/, /已有可行目标沿用/, /不删词\/加速\/拆碎镜/, /script_review/, /adoptedContent冻结下游输入/]) assert.match(script, pattern)
  const plan = compact(step(storyboard, 'plan').instructions)
  for (const pattern of [/不逐动作\/逐句机械拆镜/, /不是3秒硬下限/, /不writeplan/, /稳定镜头id、durationMs、连续order和dependsOn=\[assets\]/]) assert.match(plan, pattern)
  const shots = compact(step(storyboard, 'shots').instructions)
  for (const pattern of [/唯一“时长：N秒”与durationMs一致/, /timing.events\(kind\/startMs\/endMs\/description\/basis\)/, /不冒充实测/, /每镜.*write.*保存/]) assert.match(shots, pattern)
  const review = compact(step(storyboard, 'review').instructions)
  for (const pattern of [/第二遍核算完整正文/, /review_timing带expected_revision、expected_content、passed、notes/, /不能默认批量通过/, /本分镜操作write并重新复核/, /不修改任何视频操作的只读输入/, /remove_job_ids原子移除/, /原剧本的推荐不是硬下限/, /recovery.storyboard_complete/]) assert.match(review, pattern)
})

test('existing video operations use the shared protocol without activating a workflow', () => {
  const shared = compact(protocol)
  assert.match(shared, /仅恢复已有视频操作时，直接按.*真实状态执行，不启动视频workflow/)
  assert.match(shared, /references\/production-contract.md/)
  assert.match(shared, /references\/video-task-grouping.md/)
  assert.match(shared, /选中方案要求修改、生成图片或视频时.*直接使用通用媒体工具，不启动短剧创作workflow/)
  assert.match(shared, /不要求创建旧视频制作记录.*不新增费用确认或强制逐段验收阶段/)
  const contract = read('rules/text-whiteboard-contract.md')
  assert.match(contract, /生成媒体直接使用.*media_generate_image.*media_edit_image.*media_generate_video.*不启动短剧或视频 workflow/)
  assert.match(contract, /先读取所选节点最新正文.*不因文稿角色、分组或旧制作记录限制用途/)
  assert.doesNotMatch(contract, /short-drama-video-workflow/)
})

test('new generation follows user scope without a second payment or legacy review stage', () => {
  const contract = read('rules/text-whiteboard-contract.md')
  assert.match(contract, /这只约束本次写方案的范围，不限制用户后续如何使用方案/)
  assert.match(contract, /用户明确要求生成时直接执行，不新增固定的费用确认、逐段参数确认或强制验收阶段/)
  assert.match(contract, /文稿 ID 只作 `placement_node_id`，不能当作图片或视频的 `anchor_node_id`/)
  assert.doesNotMatch(contract, /付费媒体授权仍分离|通过 AskUserQuestion 集中确认后才实际生成/)
  const continuity = read('skills/short-drama-storyboard/references/short-drama-continuity.md')
  assert.match(continuity, /用户要求「生成镜头并组装」时，按本次明确范围直接生成并装配/)
  assert.doesNotMatch(continuity, /付费调用前仍集中展示|先展示本批准确图片数量、模型、参考与参数并确认/)
})

test('shared video grouping keeps legal duration slots and exact shot coverage', () => {
  const grouping = compact(read('skills/short-drama-production-protocol/references/video-task-grouping.md'))
  for (const pattern of [/已有videojobs.*不以减少调用为由重新编组/, /duration_choices_seconds/, /空集合.*无解/, /两端.*合计默认2秒/, /不跨过中间镜头拼组/, /每次加入都重新匹配档位/, /只比较.*最大值不够|仅检查小于最大值不够/, /放不下.*保持独立|没有合法的联合预算.*保持独立/, /同一plan步骤.*一次保存/, /整段prompt.*2000字符/, /精炼仍放不下就缩小候选组/, /不截断、删对白或改镜长/, /不额外签发“是否采用编组”问答/]) assert.match(grouping, pattern)
})

test('native prompt specialists use one executable video prompt and one starting frame per generation group', () => {
  const videos = compact(read('skills/short-drama-video-prompts/SKILL.md'))
  const images = compact(read('skills/short-drama-image-prompts/SKILL.md'))
  for (const pattern of [/交付单位是videojob/, /video-task-grouping.md/, /每段只写一份统一执行正文/, /不为每个MOTION条目自动新建视频任务/]) assert.match(videos, pattern)
  for (const pattern of [/首帧只对应第一成员镜的冻结起点/, /不为每个成员分镜默认登记一张首帧/, /已验收尾帧直接复用，无首帧路线不补图/]) assert.match(images, pattern)
})

test('shared video contract preserves authorization, revisions and original-task recovery', () => {
  const contract = compact(read('skills/short-drama-production-protocol/references/production-contract.md'))
  for (const pattern of [/原样调用.*AskUserQuestion/, /unknown每次用户继续只查原任务一次，不新提交/, /稿件确认、普通图片采用不能被当成生成授权/, /默认只改目标片段并保留其他段/, /resume_version.*查询原ID/, /已有视频结果读取后停止，不自动续作或装配/, /不制造新的采用记录或尾帧/]) assert.match(contract, pattern)
  assert.match(compact(protocol), /Agent不调用answer_confirmation\/approve\/set_duration\/select_segment冒充用户/)
  assert.match(compact(protocol), /工程保存不等于MP4导出/)
})

test('shared confirmation and persistence rules preserve decisions without projecting production into session plans', () => {
  const shared = compact(protocol)
  assert.match(shared, /不投影固定三阶段TaskPlan/)
  for (const text of [protocol, JSON.stringify(storyboard), read('rules/text-whiteboard-contract.md')]) {
    assert.doesNotMatch(text, /agent_plan|TaskList|TaskGet|TaskCreate|TaskUpdate|同步原生 Task Plan/)
  }
  for (const pattern of [/required_arguments.*不是工具参数.*arguments加真实所需字段/, /原样AskUserQuestion/, /Host先可信保存真实回答再返回/, /回答后read继续/, /取消、拒绝、暂缓或自定义修改.*不循环重问/, /Agent不调用answer_confirmation\/approve\/set_duration/, /此工具不负责新媒体生成；生成图片或视频使用通用媒体工具/, /expected_revision/, /expected_source_content/, /expected_content/, /并发冲突重读/, /remove_job_ids不删除实际媒体/]) assert.match(shared, pattern)
})

test('duration changes use one host-bound decision instead of a separate tradeoff question followed by confirmation', () => {
  const shared = compact(protocol)
  assert.match(shared, /时长延长与内容取舍只用.*prepare_confirmation\(confirmation_kind=duration\).*同一道题/)
  assert.match(shared, /由Host一次保存.*不另拟.*普通问题后再问一次/)
  assert.match(shared, /目标已保存且可容纳内容就继续，不再确认相同目标/)
})

test('pausing ends only the current execution and allows the same workflow to start again', () => {
  for (const definition of [storyboard]) {
    for (const entry of steps(definition).filter(step => step.id !== 'pause')) assert.equal(entry.transitions.manual.paused, 'pause')
    assert.equal(step(definition, 'pause').transitions.manual.ended, 'completed', 'cancelled would permanently reject same-root invocation in OMA')
    assert.match(step(definition, 'pause').instructions, /保留真实文稿、快照、分组和任务|不改制作记录/)
  }
  assert.match(protocol, /结束本次执行，不删除记录/)
})
