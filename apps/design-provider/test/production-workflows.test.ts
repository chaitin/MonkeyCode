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
const film = workflow('short-drama-video-workflow')
const steps = (value: Workflow) => value.routes[0]!.steps
const step = (value: Workflow, id: string) => steps(value).find(step => step.id === id)!
const protocol = read('skills/short-drama-production-protocol/SKILL.md')
const compact = (value: string) => value.replace(/\s+/g, '')

test('both production workflows are registered v2 graphs with resolvable specialist skills and isolated media access', () => {
  const manifest = JSON.parse(read('expert.json')) as { skills: { path: string }[] }
  const registered = new Set(manifest.skills.map(skill => skill.path.slice('skills/'.length)))
  for (const [name, definition] of [['short-drama-storyboard-workflow', storyboard], ['short-drama-video-workflow', film]] as const) {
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
  assert.equal(film.routes[0]!.id, 'film')
  assert.doesNotMatch(protocol.split('---')[1]!, /^visibility: internal\s*$/m, 'internal 技能只能由单一 owner 加载，共享步骤技能必须可被两个 workflow 使用')
})

test('storyboard workflow resumes manuscripts and terminates only at the saved and reviewed storyboard boundary', () => {
  const inspect = step(storyboard, 'inspect')
  assert.match(inspect.instructions, /initialize.*不传目标时长或 stop_after.*可信按钮保存/)
  assert.deepEqual(inspect.transitions.manual, { script: 'script', plan: 'plan', shots: 'shots', review: 'review', complete: 'deliver', paused: 'pause' })
  assert.deepEqual(step(storyboard, 'script').skills, ['short-drama-production-protocol', 'short-drama-develop', 'short-drama-write'])
  assert.ok(step(storyboard, 'plan').skills.includes('short-drama-assets'))
  assert.ok(step(storyboard, 'shots').skills.includes('short-drama-storyboard'))
  assert.match(step(storyboard, 'deliver').instructions, /read.*recovery.storyboard_complete.*缺失就返回 inspect/)
  assert.match(step(storyboard, 'deliver').instructions, /storyboard_video_entry.ready=true/)
  assert.match(step(storyboard, 'deliver').instructions, /blocked_reason/)
  assert.match(step(storyboard, 'deliver').instructions, /本轮执行结束后/)
  assert.match(step(storyboard, 'deliver').instructions, /不能.*声称按钮已经可点/)
  assert.match(read('skills/short-drama-storyboard-workflow/SKILL.md'), /storyboard_video_entry.ready=true/)
  assert.match(step(storyboard, 'deliver').instructions, /不签发 advance 问答、不进入 film 或准备媒体/)
  const specialists = steps(storyboard).flatMap(step => step.skills)
  assert.ok(!specialists.includes('short-drama-image-prompts'))
  assert.ok(!specialists.includes('short-drama-video-prompts'))
  assert.doesNotMatch(JSON.stringify(storyboard), /media_generate_|video_settings|payment|production-contract\.md/)
})

test('script timing, immutable user targets and per-shot second-pass reviews survive the workflow migration', () => {
  const script = compact(step(storyboard, 'script').instructions)
  for (const pattern of [/先写完整剧本/, /recommend_duration/, /expected_revision/, /expected_source_content/, /timing.events/, /recommended_duration_ms/, /顺序事件累加、真实并行才重叠/, /推荐不小于内容时间线/, /不按字数除固定语速/, /缺用户目标时duration确认一次/, /已有可容纳完整内容的用户目标就沿用，不因推荐变化重问/, /targetDurationMs只由用户决定/, /不自动加速、删词或拆更多碎镜硬塞/, /不要为同步标题调用正文编辑工具/, /依据放折叠详情/, /advance问答确认采用/]) assert.match(script, pattern)
  const plan = compact(step(storyboard, 'plan').instructions)
  for (const pattern of [/不逐动作\/逐句机械拆镜/, /不是3秒硬下限/, /保留assets\/plan/, /稳定id、durationMs、连续order和dependsOn/]) assert.match(plan, pattern)
  const shots = compact(step(storyboard, 'shots').instructions)
  for (const pattern of [/唯一“时长：N秒”与durationMs一致/, /timing.events\(kind\/startMs\/endMs\/description\/basis\)/, /文本估计而非实测/, /每镜.*立即.*write.*原子保存/]) assert.match(shots, pattern)
  const review = compact(step(storyboard, 'review').instructions)
  for (const pattern of [/第二遍核算/, /review_timing\(expected_revision,expected_content,passed,notes\)/, /不能默认批量通过/, /分镜阶段等价元数据问题也用write/, /read再review_timing/, /不调用仅限film的repair_timing/, /合计必须符合目标，不漏镜/, /recovery.storyboard_complete/]) assert.match(review, pattern)
})

test('film workflow only consumes adopted storyboards and reuses confirmed host-bound settings', () => {
  const inspect = compact(step(film, 'inspect').instructions)
  assert.match(inspect, /直接canvas_production\(read\)，不initialize、不设置时长、不重建记录/)
  assert.match(inspect, /真实stage必须为film.*不询问是否采用分镜或自动回退创作/)
  assert.match(inspect, /先读取本技能references\/production-contract.md/)
  const specialists = steps(film).flatMap(step => step.skills)
  assert.ok(!specialists.includes('short-drama-write'))
  assert.ok(!specialists.includes('short-drama-storyboard'))
  const settings = compact(step(film, 'settings').instructions)
  for (const pattern of [/已确认有效设置直接复用/, /Host绑定已选图片模型\/默认参数及已确认视频设置/, /只在用户显式换型号或创作规划确需核对能力时读取read.media_models/, /media_get_video_model/, /不扫描本地配置或重复选型号/, /modelId\/aspectRatio\/resolution\/generateAudio/, /当前段startChoice.mode优先，不静默换配置/, /不猜默认或额外施加统一时长上限/]) assert.match(settings, pattern)
})

test('video plans retain exact shot coverage, real continuity references and bounded prompts', () => {
  const plan = compact(step(film, 'plan').instructions)
  for (const pattern of [/imageRole/, /image_to_video只用first_frame/, /reference_image_to_video唯一主图primary=true/, /first_last_to_video仅用于确认的精确结束画面或模型必要能力/, /计划尾帧仍不能冒充实片尾帧/, /image.reference.tailOfJobId/, /shotId\/sourceStartMs\/sourceEndMs.*恰好覆盖每镜一次/, /previousVideoJobId/, /startState\/endState/, /transitionIn\/transitionOut/, /前段完成到哪一步/, /本段只演后续剧情，不重演前段或抢演后段/, /实际剪辑出点/, /prompt≤2000字符/, /project依赖全部视频/]) assert.match(plan, pattern)
})

test('film planning budgets legal duration slots before grouping compatible neighboring shots', () => {
  const plan = compact(step(film, 'plan').instructions)
  assert.match(plan, /references\/video-task-grouping.md/)
  assert.match(plan, /先核算完整表演与两端剪辑余量，再匹配.*合法时长档位，最后尝试合并相邻同场/)
  for (const pattern of [/read.recovery.video_grouping/, /不预设每组镜数、不强行塞满、不默认一镜一生成/, /离散choices、step、limits与param_rules/, /未知不猜默认/, /单镜本身也放不下时暂停讨论/, /不改分镜、加速、删词或截掉必要余量/, /每段只写一份.*统一执行正文/, /不拼接多份完整分镜/, /首帧只写第一成员镜/, /同一次canvas_production\(plan\)原子登记/, /不另建编组文稿或额外确认问答/]) assert.match(plan, pattern)
  const grouping = compact(read('skills/short-drama-video-workflow/references/video-task-grouping.md'))
  for (const pattern of [/已有videojobs.*不以减少调用为由重新编组/, /duration_choices_seconds/, /空集合.*无解/, /两端.*合计默认2秒/, /不跨过中间镜头拼组/, /每次加入都重新匹配档位/, /只比较.*最大值不够|仅检查小于最大值不够/, /放不下.*保持独立|没有合法的联合预算.*保持独立/, /同一plan步骤.*一次保存/, /整段prompt.*2000字符/, /精炼仍放不下就缩小候选组/, /不截断、删对白或改镜长/, /不额外签发“是否采用编组”问答/]) assert.match(grouping, pattern)
})

test('native prompt specialists use one executable video prompt and one starting frame per generation group', () => {
  const videos = compact(read('skills/short-drama-video-prompts/SKILL.md'))
  const images = compact(read('skills/short-drama-image-prompts/SKILL.md'))
  for (const pattern of [/交付单位是videojob/, /video-task-grouping.md/, /每段只写一份统一执行正文/, /不为每个MOTION条目自动新建视频任务/]) assert.match(videos, pattern)
  for (const pattern of [/首帧只对应第一成员镜的冻结起点/, /不为每个成员分镜默认登记一张首帧/, /已验收尾帧直接复用，无首帧路线不补图/]) assert.match(images, pattern)
})

test('segment workflow combines explicit authorizations, preserves actual review and unknown-task recovery', () => {
  const segment = compact(step(film, 'segment').instructions)
  for (const pattern of [/Host先建独立片段组→segment_start/, /image_review选择“采用并生成本段视频”.*“只采用，暂不生成”后暂停.*run→视频落盘后停止→用户在本段卡片“确认此片段”验收/, /用户可选任意其他片段/, /不要求前段采用、其他片段完成或整片封口/, /选择同时授权选项明确展示的本段生成任务/, /已合并授权不再重复payment/, /直接视频跳过生图和首帧验收/, /只执行execution.run_job_ids\/resume_job_ids/, /不预建未来素材或重复确认已有许可/, /payment_required=false表示无需新授权/, /生成确认只讲内容和参数，不询问积分或未知费用/, /不能凭计划断言合格/, /肢体数量、关节连接、左右、比例/, /抽帧不等于完整播放验收/, /其他未验收视频不阻塞本段/, /保留原图、新建修订任务并重新确认/, /最终使用区间出点的真实尾帧/, /不自动准备其他段或compose/, /retry_rejected.*不代替任意片段修订/, /仍未知即paused，不sleep、换模型或新POST/]) assert.match(segment, pattern)
  const inspect = compact(step(film, 'inspect').instructions)
  for (const pattern of [/repair_video_strategy保留project、members及已接单请求/, /repair_timing只修等价镜长元数据，再review_timing/, /保留剧情、授权和任务ID，不回退重建/, /每次用户继续仅查询execution.reconcile_job_ids原任务一次/, /unassigned_generation_tasks保留核对/, /blocked_tasks/]) assert.match(inspect, pattern)
  assert.equal(step(film, 'compose'), undefined, '装配只由卡片执行，不保留无法使用的Agent步骤')
  assert.match(step(film, 'inspect').instructions, /整片装配由末段卡片“预览整片”直接完成/)
  assert.match(segment, /recovery.segment_card存在就outcome=paused结束本轮/)
  assert.match(segment, /不prepare_confirmation\(video_review\)或用AskUserQuestion代替卡片/)
  assert.match(compact(protocol), /accept_segment\/continue_segment\/preview_film仅可信UI调用/)
  assert.match(compact(step(film, 'inspect').instructions), /recovery.segment_card存在时优先outcome=paused/)
  assert.match(compact(step(film, 'deliver').instructions), /工程保存不等于MP4导出/)
})

test('shared confirmation and persistence rules do not manufacture user decisions or duplicate native plans', () => {
  const shared = compact(protocol)
  for (const pattern of [/required_arguments.*只传arguments与补齐字段/, /AskUserQuestion原样传questions/, /界面先保存真实回答再返回/, /回答后read继续/, /取消、拒绝、暂缓或修改要求.*不循环重问/, /不能调用answer_confirmation\/advance\/approve\/set_duration/, /两个独立的强制用户确认点/, /分镜采用只由分镜组“生成视频”按钮/, /TaskList.*TaskGet.*TaskCreate.*TaskUpdate/, /metadata.production_root_id\/stage/, /计划完成不等于媒体完成/, /expected_revision/, /expected_source_content/, /expected_content/, /冲突先重读/, /remove_job_ids不删除真实素材/]) assert.match(shared, pattern)
})

test('pausing ends only the current execution and allows the same workflow to start again', () => {
  for (const definition of [storyboard, film]) {
    for (const entry of steps(definition).filter(step => step.id !== 'pause')) assert.equal(entry.transitions.manual.paused, 'pause')
    assert.equal(step(definition, 'pause').transitions.manual.ended, 'completed', 'cancelled would permanently reject same-root invocation in OMA')
    assert.match(step(definition, 'pause').instructions, /不改制作记录或 Plan 完成状态/)
  }
  assert.match(protocol, /Workflow 执行结束不是制作完成/)
})
