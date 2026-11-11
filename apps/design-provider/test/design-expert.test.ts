import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DESIGN_CANVAS_TOOLS, type ExpertSummary } from '@monkeyai/protocol'
import { BUILTIN_DESIGN_EXPERT_ID } from '../src/capability.ts'
import { EXPERT_DIR, startDesign } from './harness.ts'

test('storyboard video-plan workflow preserves the requested job on inspection and all subsequent reads', () => {
  const workflow = JSON.parse(readFileSync(join(EXPERT_DIR, 'skills/short-drama-storyboard-workflow/workflow.json'), 'utf8'))
  const steps = workflow.routes.find((route: any) => route.id === 'storyboard').steps
  const inspect = steps.find((step: any) => step.id === 'inspect').instructions
  const plan = steps.find((step: any) => step.id === 'video_plan').instructions
  assert.match(inspect, /所有canvas_production\(read\).*root_id与job_id/)
  assert.match(inspect, /不能省略job_id或改选其他待办/)
  assert.match(plan, /read,root_id,job_id/)
  assert.match(plan, /重读、冲突恢复及保存后的验证read也必须携带同一job_id/)
})

test('video workflow is removed while storyboard and shared protocol remain available', () => {
  const manifest = JSON.parse(readFileSync(join(EXPERT_DIR, 'expert.json'), 'utf8'))
  assert.ok(!manifest.skills.some((skill: { path: string }) => skill.path === 'skills/short-drama-video-workflow'))
  for (const file of ['SKILL.md', 'workflow.json']) assert.equal(existsSync(join(EXPERT_DIR, 'skills/short-drama-video-workflow', file)), false)
  for (const path of ['rules/text-whiteboard-contract.md', 'skills/short-drama-production-protocol/SKILL.md', 'skills/short-drama-storyboard-workflow/SKILL.md', 'skills/short-drama-storyboard-workflow/workflow.json']) {
    const text = readFileSync(join(EXPERT_DIR, path), 'utf8')
    assert.doesNotMatch(text, /\bcreate_video\b|recovery\.storyboard_input|storyboard_video_entry/)
  }
})

test('video-plan continuation uses the storyboard workflow and ends after the requested manuscript', () => {
  const workflow = JSON.parse(readFileSync(join(EXPERT_DIR, 'skills/short-drama-storyboard-workflow/workflow.json'), 'utf8'))
  const route = workflow.routes.find((route: any) => route.id === 'storyboard')
  const inspect = route.steps.find((step: any) => step.id === 'inspect')
  assert.equal(inspect.transitions.manual.video_plan, 'video_plan')
  assert.match(inspect.instructions, /recovery\.video_plan.*优先outcome=video_plan/)
  const plan = route.steps.find((step: any) => step.id === 'video_plan')
  assert.ok(plan)
  assert.match(plan.instructions, /完整执行提示词/)
  assert.match(plan.instructions, /expected_content.*并发修改/)
  assert.match(plan.instructions, /保存后read.*outcome=saved结束Workflow及本轮/)
  assert.match(plan.instructions, /不创建视频操作、不创建图片\/视频任务/)
  assert.match(plan.instructions, /不调用run/)
  assert.equal(plan.transitions.manual.saved, 'completed')
  assert.equal(plan.transitions.manual.paused, 'pause')
})

test('bundled expert separates deployment identity from design responsibilities and technical identifiers', () => {
  const prompt = readFileSync(join(EXPERT_DIR, 'prompt.md'), 'utf8')
  assert.match(prompt, /^# Design Expert\n/)
  assert.match(prompt, /产品名称与所属团队名称以运行时提供的 Product identity 为准/)
  assert.match(prompt, /不改写工具标识或用户作品的品牌/)
  assert.match(prompt, /资深数字产品设计师/)
  assert.match(prompt, /mcp__monkey_browser__browser_tabs/)
})

test('PPT skill root comes from the successful bundled Skill result, not a task-file field', () => {
  for (const path of ['prompt.md', 'skills/ppt-designer/SKILL.md']) {
    const text = readFileSync(join(EXPERT_DIR, path), 'utf8')
    assert.match(text, /该次成功结果中当前专家包内置 `ppt-designer` 的 `Skill directory \(absolute\)` \/ `skill_root`/, path)
    assert.match(text, /不是用户模板目录或其他同名技能路径/, path)
    assert.match(text, /`DESIGN_TASK\.md` 不需要重复提供技能目录字段/, path)
    assert.match(text, /不得因任务文件未重复声明目录而阻塞或取消工作流/, path)
    assert.doesNotMatch(text, /Host-provided PPT designer skill root/, path)
    assert.match(text, /停止并报告加载失败|加载失败时停止并报告失败/, path)
    assert.match(text, /不要.*回退到路径搜索/, path)
  }
})

test('standalone media contracts do not require invented output or placement nodes', () => {
  const canvas = readFileSync(join(EXPERT_DIR, 'rules/canvas-contract.md'), 'utf8')
  assert.match(canvas, /空画布、只有文件参考.*anchor_node_id.*省略或传 `null`/)
  assert.match(canvas, /不为生图预建占位容器/)
  assert.match(canvas, /已生成的文件直接复用，不因导入失败而重新生图/)
  assert.match(canvas, /锁定目标不得通过移除目标参数绕过/)
  const text = readFileSync(join(EXPERT_DIR, 'rules/text-whiteboard-contract.md'), 'utf8')
  assert.match(text, /placement_node_id=本轮触发文稿ID.*空画布、没有来源文稿或只有本地参考图时省略或传 `null`/)
})

test('poster typography techniques are optional and never replace the independent image background', () => {
  const poster = readFileSync(join(EXPERT_DIR, 'skills/poster-design/SKILL.md'), 'utf8')
  const fonts = readFileSync(join(EXPERT_DIR, 'skills/poster-design/references/builtin-fonts.md'), 'utf8')
  for (const name of [
    'MiSans VF', 'Noto Serif SC', 'Smiley Sans', 'Alimama DongFangDaKai', 'LXGW WenKai Lite',
    'ZCOOL KuaiLe', 'ZCOOL QingKe HuangYou', 'ZCOOL XiaoWei', 'LXGW Marker Gothic',
    'Ma Shan Zheng', 'Liu Jian Mao Cao', 'Zhi Mang Xing', 'Long Cang', 'Bebas Neue', 'Anton',
    'Oswald', 'Archivo Black', 'Righteous', 'Bangers', 'Abril Fatface', 'Playfair Display',
    'DM Serif Display', 'Pacifico', 'Lobster', 'Caveat',
  ]) assert.ok(fonts.includes(`\`${name}\``), name)
  assert.match(fonts, /主标题按主题选择内置字体，辅助信息优先可读，并检查实际渲染是否生效；不是每张强行使用艺术字体/)
  assert.match(fonts, /日期、地点、价格、说明和行动信息优先使用 `MiSans VF` 等清晰字族/)
  assert.match(fonts, /这些字体不作为中文标题的字族/)
  assert.match(fonts, /只检查 CSS 声明或 `document.fonts.check\(\)`/)
  assert.match(fonts, /核验通过不等于排版好看/)
  assert.match(fonts, /日期、地点、价格、说明和行动信息/)
  assert.match(poster, /主标题按主题、品牌、底图和真实文案选择可用的精确 `font-family`/)
  assert.match(poster, /不是每张强行使用艺术字体/)
  assert.match(poster, /不以 CSS 字体名冒充生效/)
  for (const technique of ['旋转排布', '字号对比与放大', '局部色彩强调', '色块承托', '框线组织']) {
    assert.ok(poster.includes(`| ${technique} |`), technique)
  }
  assert.match(poster, /不允许纯文字海报.*不能用整页 CSS 色块代替图片底图/)
  assert.match(poster, /无字检查必须成立/)
  assert.match(poster, /不是固定模板.*不是每张海报的必做清单/)
  assert.match(poster, /可完全不使用.*不要求每张选择一个主导手法/)
  assert.match(poster, /transform: rotate.*旋转文字组而不是整张海报或画布节点/)
  assert.match(poster, /时间、地点、价格等必要事实保持常规方向/)
  assert.match(poster, /不为套用排版手法强行改变底图构图/)
  assert.match(poster, /默认只在 HTML\/CSS 文字层落实.*不因此重新生成已经成立的底图/)
  assert.match(poster, /未采用的技巧出现.*不以装饰数量/)
  assert.match(poster, /效果没有改善时撤回该效果/)
  assert.match(poster, /缩略预览中主题识别与层级清楚.*目标观看尺寸的必要事实可读/)
  assert.match(poster, /独立前景图层或准确遮罩.*不能把底图嵌回 HTML.*把文字烘焙进图片/s)
  assert.match(poster, /能力不足时.*询问用户.*不自行降级/)
  assert.match(poster, /媒体 Provider 不可用.*停止制作.*不交付纯文字替代品/)
  assert.doesNotMatch(poster, /poster_mode|posterMode|text_only/)
  const typography = readFileSync(join(EXPERT_DIR, 'skills/craft-typography/SKILL.md'), 'utf8')
  assert.match(typography, /references\/builtin-fonts\.md/)
  assert.match(typography, /主标题按主题、品牌、语言和实际标题选择内置字族/)
})

test('logo reference analysis asks once when unspecified and continues after no-reference answers without cancelling', () => {
  const workflow = JSON.parse(readFileSync(join(EXPERT_DIR, 'skills/canvas-workflow/workflow.json'), 'utf8')) as {
    routes: Array<{ id: string; steps: Array<{ id: string; instructions: string; transitions: { manual: Record<string, string> } }> }>
  }
  const logo = workflow.routes.find(route => route.id === 'logo')!
  const analysis = logo.steps.find(step => step.id === 'analyze-logo-reference')!
  assert.deepEqual(analysis.transitions.manual, {
    ready: 'inspect-canvas', no_reference: 'inspect-canvas', reference_unreadable: 'analyze-logo-reference', cancelled: 'cancelled',
  })
  assert.match(analysis.instructions, /未附图且未明确.*AskUserQuestion.*询问一次.*没有参考图，直接设计.*有参考图，我来提供/)
  assert.match(analysis.instructions, /等待真实回答.*同一轮继续.*不得.*正文.*结束/)
  assert.match(analysis.instructions, /用户明确没有参考图.*立即开始.*不重复询问.*outcome=no_reference/)
  assert.match(analysis.instructions, /有参考图，我来提供.*等待.*实际.*图片.*不.*无参考/)
  assert.match(analysis.instructions, /无法读取已提供的图片时.*outcome=reference_unreadable.*停留.*cancelled.*用户明确取消/)
  for (const skill of ['canvas-workflow', 'logo-design']) {
    const text = readFileSync(join(EXPERT_DIR, `skills/${skill}/SKILL.md`), 'utf8')
    assert.match(text, /AskUserQuestion.*询问一次/)
    assert.match(text, /没有参考图，直接设计.*同一轮继续/)
    assert.match(text, /已提供.*明确.*立即开始.*不重复询问/)
  }
  for (const outcome of ['no_reference', 'ready'] as const) {
    let stepId: string = analysis.transitions.manual[outcome]
    for (const [expected, decision] of [
      ['inspect-canvas', 'explore'], ['search-logo-templates', 'ready'], ['plan-directions', 'ready'], ['create-concept-artifact', 'html_created'],
    ]) {
      assert.equal(stepId, expected, `${outcome} must reach the real concept-generation path`)
      stepId = logo.steps.find(step => step.id === stepId)!.transitions.manual[decision]
    }
    assert.equal(stepId, 'build-concepts', 'the next operation generates actual bitmap choices, not a text-only request to choose')
  }
  assert.equal(analysis.transitions.manual.reference_unreadable, analysis.id, 'an unreadable supplied image remains retryable')
  assert.equal(analysis.transitions.manual.cancelled, 'cancelled', 'explicit cancellation remains terminal')
  const imageMethods = readFileSync(join(EXPERT_DIR, 'skills/image-production/SKILL.md'), 'utf8')
  assert.match(imageMethods, /必要参考读取失败不得猜测/, 'a supplied reference must actually be read')
})

test('logo selection explicitly offers every candidate plus reroll instead of hiding reroll in Other', () => {
  const workflow = JSON.parse(readFileSync(join(EXPERT_DIR, 'skills/canvas-workflow/workflow.json'), 'utf8')) as {
    routes: Array<{ id: string; steps: Array<{ id: string; instructions: string; transitions: { manual: Record<string, string> } }> }>
  }
  const selection = workflow.routes.find(route => route.id === 'logo')!.steps.find(step => step.id === 'select-direction')!
  assert.match(selection.instructions, /AskUserQuestion.*全部方案.*独立.*换一批/)
  assert.match(selection.instructions, /四案.*5 个.*六案.*7 个/)
  assert.match(selection.instructions, /2–4.*不适用.*不得.*其他/)
  assert.match(selection.instructions, /换一批.*reroll_templates.*reroll_fallback/)
  assert.equal(selection.transitions.manual.reroll_templates, 'search-logo-templates')
  assert.equal(selection.transitions.manual.reroll_fallback, 'plan-fallback-directions')
  const logo = readFileSync(join(EXPERT_DIR, 'skills/logo-design/SKILL.md'), 'utf8')
  assert.match(logo, /AskUserQuestion.*全部方案.*换一批.*5 个.*7 个/)
  assert.match(logo, /不得.*其他.*换批/)
  const contract = readFileSync(join(EXPERT_DIR, 'rules/text-whiteboard-contract.md'), 'utf8')
  assert.match(contract, /2–4.*仅.*文稿.*不适用.*Logo/)
  assert.match(contract, /Logo.*全部方案.*换一批.*5 个.*7 个.*其他/)
})
test('image creation shares flat, layered and reference paths without duplicated review loops', () => {
  const workflow = JSON.parse(readFileSync(join(EXPERT_DIR, 'skills/canvas-workflow/workflow.json'), 'utf8')) as {
    routes: Array<{ id: string; steps: Array<{ id: string; skills?: string[]; instructions: string; transitions: { manual: Record<string, string> } }> }>
  }
  const route = workflow.routes.find(item => item.id === 'image')!
  assert.ok(route)
  assert.ok(workflow.routes.some(item => item.id === 'poster'))
  assert.ok(workflow.routes.some(item => item.id === 'greeting-card'))
  const step = (id: string) => route.steps.find(item => item.id === id)!
  assert.match(step('understand').instructions, /未明确交付方式时，必须用 AskUserQuestion 问一次.*可编辑图.*整图生成/)
  assert.equal(step('resolve-subject').transitions.manual.ready, 'create-artifact')
  assert.deepEqual(step('create-artifact').transitions.manual, { unverified: 'deliver', committed: 'review-round-1', cancelled: 'cancelled', method_unavailable: 'create-artifact' })
  assert.match(step('create-artifact').instructions, /flat.*直接生成或编辑整图.*不查找或适配外部技能/)
  assert.match(readFileSync(join(EXPERT_DIR, 'skills/image-production/SKILL.md'), 'utf8'), /已有 HTML 容器.*复用真实 node.id 与 artifact_path.*passThrough=true/)
  const imageMethods = readFileSync(join(EXPERT_DIR, 'skills/image-production/SKILL.md'), 'utf8')
  assert.match(imageMethods, /canvas_create_image.*独立 image 节点/)
  assert.match(imageMethods, /canvas_create_html.*pass_through=true/)
  assert.match(readFileSync(join(EXPERT_DIR, 'skills/image-production/SKILL.md'), 'utf8'), /根背景必须透明.*不得引用底图 source_path.*不得调用 canvas_add_artifact_asset 复制底图/)
  const posterMethods = readFileSync(join(EXPERT_DIR, 'skills/poster-design/SKILL.md'), 'utf8')
  assert.match(posterMethods, /可完全不使用.*不要求每张选择一个主导手法/)
  for (const round of [1, 2, 3]) {
    const review = step(`review-round-${round}`)
    assert.deepEqual(review.skills, ['design-review'])
    assert.match(review.instructions, /layered.*include_node_ids/)
    assert.match(review.instructions, new RegExp(`round=${round}`))
    assert.equal(review.transitions.manual.unverified, 'deliver')
  }
  assert.match(step('revise-1').instructions, /旋转.*只修改.*HTML\/CSS 文字层/)
  assert.match(step('deliver').instructions, /layered.*独立底图.*透明文字层.*真实合成预览/)
})

test('poster display typography and expressive color do not relax interface readability rules', () => {
  const typography = readFileSync(join(EXPERT_DIR, 'skills/craft-typography/SKILL.md'), 'utf8')
  const color = readFileSync(join(EXPERT_DIR, 'skills/craft-color/SKILL.md'), 'utf8')
  assert.match(typography, /网页和常规阅读文字的基线.*不是海报展示字的硬限制/)
  assert.match(typography, /不要机械套用网页正文像素、固定字号比例或常规 CJK 标题行距/)
  assert.match(typography, /必要事实仍须在目标观看尺寸清晰可读/)
  assert.match(typography, /正文通常 15–18px/)
  assert.match(color, /表现型海报.*不强制中性色占多数/)
  assert.match(color, /文字对比度要求不降低.*网页界面的配色纪律不因此放宽/)
  assert.match(color, /正文与背景至少 4\.5:1.*大文本.*至少 3:1/)
  const canvas = readFileSync(join(EXPERT_DIR, 'skills/canvas-workflow/SKILL.md'), 'utf8')
  assert.match(readFileSync(join(EXPERT_DIR, 'skills/image-production/SKILL.md'), 'utf8'), /flat：.*直接生成完整图片/)
  assert.match(canvas, /layered 必须保留独立底图和透明真实文字层/)
  assert.doesNotMatch(canvas, /poster_mode|text_only/)
})

test('storyboard planning merges fragments, budgets full performance and declares bounded editing handles', () => {
  const duration = readFileSync(join(EXPERT_DIR, 'skills/short-drama-storyboard/references/video-duration-contract.md'), 'utf8')
  for (const pattern of [
    /先合并无意义碎镜/,
    /看见→伸手→拿起→转身/,
    /每个保留的切点须有信息、情绪、视角或节奏变化的理由/,
    /重估核心表演时长/,
    /起势、完整动作\/逐字对白、必要停顿、反应和自然交接/,
    /两端合计默认预留 \*\*2 秒\*\*/,
    /合计 \*\*2–4 秒\*\*/,
    /不是两端各加 2–4 秒，也不是每个成员分镜分别加/,
    /分别写秒数、具体可见内容和依据/,
    /不新增剧情、重复台词或新增独立动作/,
    /不用发呆、定格、黑场、慢动作或空白占时/,
    /候选素材总时长 = 成片使用时长 \+ 两端素材余量/,
    /核心 6 秒.*候选素材共 8 秒.*素材 1–7 秒/,
    /production_shot_unbudgeted_time/,
    /本节不新增档位选择策略/,
    /本轮不新增跨段动作重叠策略/,
    /未经确认不修改已提交任务/,
  ]) assert.match(duration, pattern)
  for (const path of [
    'rules/text-whiteboard-contract.md',
    'skills/short-drama-storyboard/SKILL.md',
    'skills/short-drama-storyboard/references/short-drama-continuity.md',
    'skills/short-drama-video-prompts/SKILL.md',
    'skills/short-drama-produce/SKILL.md',
  ]) {
    const entry = readFileSync(join(EXPERT_DIR, path), 'utf8')
    assert.match(entry, /两端合计默认 2 秒/, path)
    assert.match(entry, /4 秒/, path)
    assert.match(entry, /不新增.*剧情/, path)
    assert.match(entry, /余量.*不.*计入成片/, path)
  }
})

test('duration contracts defer confirmation until a complete script and distinguish metadata from rewrites', () => {
  const contract = readFileSync(join(EXPERT_DIR, 'rules/text-whiteboard-contract.md'), 'utf8')
  const duration = readFileSync(join(EXPERT_DIR, 'skills/short-drama-storyboard/references/video-duration-contract.md'), 'utf8')
  for (const entry of [contract, duration]) {
    assert.match(entry, /内部.*暂估|初估只作内部/)
    assert.match(entry, /确认一次/)
    assert.match(entry, /折叠详情|详细依据折叠/)
    assert.match(entry, /Host.*原子同步/)
    assert.match(entry, /不使估时或.*快照失效|不使估时或已确认剧本失效/)
  }
})

test('bundled design expert translations reach both the picker and the active session', async t => {
  const f = await startDesign(t)
  const client = f.client('localized-expert')
  await client.init()
  const manifest = JSON.parse(readFileSync(join(EXPERT_DIR, 'expert.json'), 'utf8'))
  const view = await client.agent.request<{ expertSummaries: ExpertSummary[] }>('_monkeyai/config/get', {})
  const expert = view.expertSummaries.find(item => item.id === BUILTIN_DESIGN_EXPERT_ID)
  assert.ok(expert)
  assert.equal(expert.name, manifest.name)
  assert.deepEqual(expert.name_i18n, { 'zh-CN': '设计专家', 'en-US': 'Design Expert' })
  assert.deepEqual(expert.description_i18n, manifest.description_i18n)
  const sessionId = await client.newSession({ capabilities: { design: { templateRef: null, designSystemRef: null, mediaModelId: null } } })
  const state = await client.agent.request<{ expert: ExpertSummary }>('_monkeyai/session/resources', { sessionId })
  assert.equal(state.expert.id, expert.id)
  assert.deepEqual(state.expert.name_i18n, expert.name_i18n)
  assert.deepEqual(state.expert.description_i18n, expert.description_i18n)
})

// 内置设计专家（packages/design-expert）：设计能力在清单的 provides.experts 里交给 runtime，runtime 校验后发布进专家目录。
// 这里起真 runtime 让它发布，核对设置视图里的专家摘要与发布出来的包。

test('bundled design expert compiles with reference, logo, poster, and greeting-card workflows and Craft skills', async t => {
  const f = await startDesign(t)
  // 设置视图里的专家摘要：技能与可调用性（visibility: internal 的技能只做上下文，不可调用）
  const client = f.client('expert-view')
  await client.init()
  const view = await client.agent.request<{ expertSummaries: { id: string; skills: { name: string; invokable?: boolean }[] }[] }>('_monkeyai/config/get', {})
  const expert = view.expertSummaries.find(item => item.id === BUILTIN_DESIGN_EXPERT_ID)
  assert.ok(expert, 'the design expert is published and ready')
  assert.ok(expert.skills.some(skill => skill.name === 'canvas-workflow'))
  assert.ok(expert.skills.some(skill => skill.name === 'short-drama-storyboard-workflow' && skill.invokable !== false))
  assert.ok(!expert.skills.some(skill => skill.name === 'short-drama-video-workflow'))
  assert.ok(expert.skills.some(skill => skill.name === 'short-drama-production-protocol' && skill.invokable !== false), '共享步骤技能不能带互斥的 internal owner')
  assert.ok(expert.skills.some(skill => skill.name === 'reference-image-style' && skill.invokable !== false))
  assert.ok(expert.skills.some(skill => skill.name === 'image-style-generation' && skill.invokable !== false))
  assert.ok(expert.skills.some(skill => skill.name === 'poster-design'))
  assert.ok(expert.skills.some(skill => skill.name === 'logo-design'))
  assert.ok(expert.skills.some(skill => skill.name === 'image-generation' && skill.invokable !== false))
  assert.ok(expert.skills.some(skill => skill.name === 'ppt-designer' && skill.invokable !== false))
  assert.ok(expert.skills.some(skill => skill.name === 'greeting-card-design'))
  assert.ok(expert.skills.some(skill => skill.name === 'craft-typography' && skill.invokable === false))

  // runtime 把能力带来的专家发布在 experts/team/local/<id>/<版本>
  const published = join(f.profileDir, 'runtime', 'ohmyagent', 'experts', 'team', 'local', BUILTIN_DESIGN_EXPERT_ID)
  const versions = readdirSync(published).filter(name => existsSync(join(published, name, 'expert.json')))
  assert.equal(versions.length, 1, `one published version under ${published}`)
  const expertPath = join(published, versions[0]!)
  const manifest = JSON.parse(readFileSync(join(expertPath, 'expert.json'), 'utf8')) as { id: string; skills: Array<{ path: string }>; builtin_tools: { whitelist: string[]; blacklist: string[] } }
  assert.equal(manifest.id, BUILTIN_DESIGN_EXPERT_ID)
  assert.ok(manifest.builtin_tools.whitelist.length === 0 || manifest.builtin_tools.whitelist.includes('AskUserQuestion'), '专家允许结构化提问工具')
  assert.ok(!manifest.builtin_tools.blacklist.includes('AskUserQuestion'), '专家不得禁用创作确认工具')
  assert.ok(manifest.skills.some(skill => skill.path === 'skills/canvas-workflow'))
  for (const name of ['short-drama-storyboard-workflow']) {
    assert.ok(manifest.skills.some(skill => skill.path === `skills/${name}`))
    assert.deepEqual(JSON.parse(readFileSync(join(expertPath, 'skills', name, 'workflow.json'), 'utf8')), JSON.parse(readFileSync(join(EXPERT_DIR, 'skills', name, 'workflow.json'), 'utf8')))
  }
  assert.ok(!manifest.skills.some(skill => skill.path === 'skills/short-drama-video-workflow'))
  assert.equal(existsSync(join(expertPath, 'skills/short-drama-video-workflow/SKILL.md')), false)
  assert.equal(existsSync(join(expertPath, 'skills/short-drama-video-workflow/workflow.json')), false)
  assert.ok(manifest.skills.some(skill => skill.path === 'skills/logo-design'))
  for (const name of ['short-drama', 'short-drama-develop', 'short-drama-write', 'short-drama-assets', 'short-drama-storyboard', 'short-drama-produce']) {
    assert.ok(manifest.skills.some(skill => skill.path === `skills/${name}`))
    assert.match(readFileSync(join(expertPath, 'skills', name, 'SKILL.md'), 'utf8'), /MonkeyAI 内置适配/)
    assert.match(readFileSync(join(expertPath, 'skills', name, 'LICENSE'), 'utf8'), /MIT License/)
    assert.equal(existsSync(join(expertPath, 'skills', name, 'scripts')), false)
  }
  const textContract = readFileSync(join(expertPath, 'rules', 'text-whiteboard-contract.md'), 'utf8')
  const videoContract = readFileSync(join(expertPath, 'skills/short-drama-production-protocol/references/production-contract.md'), 'utf8')
  assert.match(textContract, /唯一可编辑事实来源/)
  assert.match(textContract, /canvas_create_text/)
  assert.match(textContract, /sourceContent/)
  assert.match(textContract, /不自动覆盖下游/)
  assert.match(textContract, /用户明确确认后才/)
  assert.match(textContract, /每个镜头一个独立文本容器/)
  assert.match(textContract, /禁止把多个镜头合并写进同一个容器/)
  assert.match(textContract, /sourceNodeId=原剧本ID.*镜号相同.*复用/)
  assert.match(textContract, /缺失的镜头逐个调用 `canvas_create_text`/)
  assert.match(textContract, /想法 → 故事方案 → 剧本 → 视觉设定 → 分镜/)
  assert.match(textContract, /用户明确确认剧本后才 `short-drama-assets` 拆视觉设定/)
  assert.match(textContract, /不写图片提示词，不生成媒体/)
  assert.match(textContract, /逐个 `media_generate_image` 生成后用 `canvas_create_image` 写到该视觉设定容器右侧/)
  assert.match(textContract, /用户明确确认视觉设定后才 `short-drama-storyboard` 拆分镜/)
  assert.match(textContract, /视觉依据取自画布上已确认的视觉设定节点及其角色图、场景图/)
  assert.match(textContract, /确认本身不等于媒体生产授权/)
  assert.match(textContract, /角色动机、结尾含义.*必须调用 `AskUserQuestion`.*不能只在正文末尾.*同一轮调用工具并等待返回/, '关键创作选择通过工具确认，不埋在正文中')
  assert.match(textContract, /未得到回答前不应用未决修改.*不推进.*不生成媒体/, '未获回答不得执行依赖动作')
  assert.match(textContract, /合并进一次调用.*最多 4 个问题.*每题 2–4 个.*互斥.*允许用户自由输入/, '集中询问并保留自由回答能力')
  assert.match(textContract, /确认采用当前稿.*需要修改.*暂不确认/, '稿件采用有明确的确认、修改和暂缓选项')
  assert.match(textContract, /不把采用稿件与授权出图、生成视频.*捆绑/, '稿件确认与媒体授权分离')
  assert.match(textContract, /取消或未回答.*保留当前稿件.*不把沉默当同意/, '取消不能被视作采用稿件')
  assert.match(textContract, /用户本轮已经明确.*不重复弹窗/, '明确的用户指令不重复确认')
  assert.match(textContract, /一般完成汇报、可选建议或画布状态观察.*必答问题/, '一般说明不触发无谓弹窗')
  assert.match(textContract, /仅当 `AskUserQuestion` 确实不可用或调用失败时.*说明原因.*仍然停止依赖动作/, '提问工具失败时不越过确认')
  const storyboardSkill = readFileSync(join(expertPath, 'skills', 'short-drama-storyboard', 'SKILL.md'), 'utf8')
  assert.match(storyboardSkill, /每个镜头一个独立文本容器/)
  assert.match(storyboardSkill, /新建每镜都传 `source_node_id=原剧本ID`/)
  assert.match(storyboardSkill, /整集 `分镜.md` 和多镜生产容器.*不改变这一画布交付规则/)
  const durationContractPath = 'skills/short-drama-storyboard/references/video-duration-contract.md'
  const durationContract = readFileSync(join(expertPath, durationContractPath), 'utf8')
  const videoPromptSkill = readFileSync(join(expertPath, 'skills/short-drama-video-prompts/SKILL.md'), 'utf8')
  const modelProfile = readFileSync(join(expertPath, 'skills/short-drama-video-prompts/references/target-model-profile.md'), 'utf8')
  const scriptSkill = readFileSync(join(expertPath, 'skills/short-drama-write/SKILL.md'), 'utf8')
  for (const entry of [textContract, storyboardSkill, videoPromptSkill]) {
    assert.match(entry, /分镜与视频输入字数预算/, '分镜和视频提示词共用完整附件字数预算')
    assert.match(entry, /完整.*正文默认最多 1500 字符/, '限制完整正文，不只限制提示词段落')
    assert.ok(entry.includes('min(1500, floor(L * 0.75))'), '更小的模型上限同步收紧并保留输入余量')
    assert.match(entry, /本地代码.*JavaScript `String\.length`.*实际计数/, '写回前实际计数而非模型估算')
    assert.match(entry, /不静默截断|不自动截断/, '不得通过截断已确认文稿满足预算')
  }
  assert.match(textContract, /video_config\.prompt_max_characters.*prompt\.maxLength.*较小值/, '取目录与工具上限的交集')
  assert.match(textContract, /至少保留 500 字符/, '2000 字符输入预留补充说明空间')
  assert.match(textContract, /UTF-16 代码单元/, '计数与当前客户端一致')
  assert.ok(textContract.includes('用 `\\n\\n` 连接后重新计数'), '总输入计入附件之间的分隔符')
  assert.match(textContract, /所有附件合计与补充说明必须不超过 L/, '多份合法附件仍需校验总长度')
  assert.match(textContract, /已有长稿不自动改写/, '生成预算不破坏已有文稿')
  for (const entry of [textContract, scriptSkill, storyboardSkill, videoPromptSkill, modelProfile]) {
    assert.match(entry, /video-duration-contract\.md/, '剧本、分镜与视频提示词共享同一时长契约')
    assert.match(entry, /合法档位|合法时长档位|工具.*合法/, '每个创作阶段服从当前能力，不恢复旧流程统一时长边界')
  }
  assert.match(durationContract, /不额外施加统一 4–15 秒边界/)
  assert.match(durationContract, /镜头、任务和成片片段不是同一单位，不默认一镜一生成/)
  assert.match(durationContract, /供应商对应版本能力、当前网关模型配置和调用工具约束的交集/)
  assert.match(durationContract, /交集为空时停止/)
  assert.match(durationContract, /底层允许某个秒数不代表当前选定供应商支持/)
  assert.match(durationContract, /不再以模型最低输出时长规定每个剪辑镜头的下限/)
  assert.match(durationContract, /各镜时长合计必须等于已接受的整片目标/)
  for (const entry of [textContract, durationContract]) {
    assert.match(entry, /targetDurationMs/)
    assert.match(entry, /timing\.events/)
    assert.match(entry, /review_timing/)
    assert.doesNotMatch(entry, /repair_timing|production_timing_repair_required/)
    assert.match(entry, /供应商任务 ID/)
    assert.match(entry, /文本估计/)
    assert.match(entry, /复核.*绑定.*正文/)
    assert.match(entry, /不能.*反推|不.*反推/)
  }
  assert.match(storyboardSkill, /第二遍|单独 review_timing/)
  assert.match(textContract, /分镜 Workflow 与文稿的自由使用/)
  assert.match(textContract, /旧制作记录仅在用户明确要求查询原任务时按真实记录处理，不成为新生成的前置条件/)
  assert.match(textContract, /失败或状态未知不得盲目重提导致重复计费/)
  for (const pattern of [/recovery.submitted_tasks/, /resume_task/, /不新提交/, /不自动重试/, /不能替换提示词、模型、参数或参考/, /旧参数、首尾帧、生成确认和修订问题不再签发或接受回答/]) assert.match(videoContract, pattern)
  assert.match(scriptSkill, /不是把整集或每个场景限制为单次请求时长/)
  assert.match(scriptSkill, /不提前生成正式分镜/)
  assert.match(scriptSkill, /用户现成剧本若无法满足，先说明冲突，不静默删改原文/)
  assert.match(durationContract, /供应商对应版本能力、当前网关模型配置和调用工具约束的交集/)
  assert.match(durationContract, /choices.*离散档位.*6 \/ 10.*7 秒也不合法/)
  assert.match(durationContract, /模式级约束覆盖模型通用值/)
  assert.match(durationContract, /grok-imagine-video-1\.5.*1–15 秒/)
  assert.match(durationContract, /旧版.*参考图模式最多 10 秒/)
  assert.match(durationContract, /MiniMax-H3`.*4–15 秒，整数/)
  assert.match(durationContract, /MiniMax-H3-Max`.*5–15 秒，整数/)
  assert.match(durationContract, /seedance-2\.0.*4–15 秒/)
  assert.match(durationContract, /seedance-2\.5.*4–30 秒/)
  assert.match(durationContract, /Agnes.*未确认，不填猜测值/)
  assert.match(durationContract, /duration_seconds.*1–30 的整数/)
  assert.match(durationContract, /agnes-video-2\.5.*4–12 秒，整数/)
  assert.match(durationContract, /duration=-1.*不得原样传入当前工具/)
  assert.match(durationContract, /生成时长待确认、不可提交/)
  assert.match(durationContract, /只有计划明确列出素材入出点与工程落点并经确认时/)
  assert.match(durationContract, /不能在生成后临时用裁切删除关键动作、台词、反应或改变已确认镜长/)
  assert.match(durationContract, /任务时长严格等于成员时长之和/)
  assert.match(durationContract, /目标总时长、分镜数、分镜时长合计、生成任务数、待确认项/)
  assert.match(videoPromptSkill, /生成时长按当前通用工具与具体模型、模式、分辨率及合法档位取交集/)
  assert.doesNotMatch(videoPromptSkill, /同一连续时空中相邻正式生成段.*默认选择/)
  const motionStage = readFileSync(join(expertPath, 'skills/short-drama-video-prompts/references/stage-contract.md'), 'utf8')
  const motionReview = readFileSync(join(expertPath, 'skills/short-drama-video-prompts/references/review-and-fixtures.md'), 'utf8')
  const seedanceDialect = readFileSync(join(expertPath, 'skills/short-drama-video-prompts/references/seedance-2.0.md'), 'utf8')
  for (const entry of [durationContract, textContract, storyboardSkill, videoPromptSkill, modelProfile, seedanceDialect, motionStage, motionReview]) {
    assert.match(entry, /每镜只写一个「时长」/, '镜头预算仍唯一，生成任务另有明确成员映射')
    assert.doesNotMatch(entry, /默认每镜 4–15 秒|统一按每镜 4–15 秒|不提供特殊裁取例外/, '不再把生成任务档位强加到剪辑镜头')
  }
  assert.match(motionStage, /VID-01 \/ VID-04 校验成员镜头预算/)
  assert.match(motionStage, /Explicit segment timing sums exactly to its shot's accepted duration/)
  const continuity = readFileSync(join(expertPath, 'skills/short-drama-storyboard/references/short-drama-continuity.md'), 'utf8')
  for (const entry of [textContract, storyboardSkill, videoPromptSkill]) assert.match(entry, /short-drama-continuity\.md/)
  for (const boundary of ['接动作', '接视线', '正常切镜', '时间省略', '场景切换']) assert.ok(continuity.includes(boundary), boundary)
  assert.match(continuity, /角色板和空场景板都不是分镜图/)
  for (const pattern of [/image_to_video/, /reference_image_to_video/, /实际剪辑尾帧/, /前段已完成动作\/对白/, /本段后续脚本/, /实际素材出点/, /不能放在被丢弃的余段/, /不依赖已移除的 Host 自动编译/, /不默认每段先制作尾帧/]) assert.match(continuity, pattern)
  for (const entry of [continuity, videoContract]) assert.doesNotMatch(entry, /repair_video_strategy|resume_version|prepare_revision|select_segment|primary=true/)
  assert.match(continuity, /不要求进入旧制作流程，不强制逐段确认或验收/)
  assert.match(videoContract, /已有视频结果读取后停止，不自动续作或装配/)
  assert.match(videoContract, /不制造新的采用记录或尾帧/)
  assert.match(videoContract, /通用视频容器、播放、编辑、历史版本、工程装配及导出均不依赖旧编排/)
  assert.match(continuity, /供应商支持但当前工具未开放|当前媒体工具不支持/)
  assert.match(continuity, /脚本里|脚本中的路径|只在分镜里写路径/)
  assert.match(continuity, /canvas_compose_media_project/)
  assert.match(continuity, /quality|质量证据/)
  assert.match(continuity, /工程保存是可编辑时间线，不等于已经导出 MP4/)
  assert.match(continuity, /6 秒内同时完成三次吹火、推磨、蒸米、拌缸和跨夜糖化/)
  assert.ok(DESIGN_CANVAS_TOOLS.includes('canvas_compose_media_project'))
  assert.ok(DESIGN_CANVAS_TOOLS.includes('canvas_group_story_assets'))
  assert.match(textContract, /每批分镜、角色图、场景图和分镜图成功写回后，自动调用 `canvas_group_story_assets`/)
  for (const kind of ['storyboards', 'characters', 'scenes', 'keyframes', 'clips']) assert.ok(textContract.includes(`kind=${kind}`))
  assert.match(textContract, /首帧、计划尾帧.*实际剪辑尾帧与对应视频用 `kind=clips`.*同一个.*片段 01/)
  assert.match(textContract, /`segment_id`.*视频 job ID.*重拍继续沿用/)
  assert.match(textContract, /跨段共用帧保留原所属组.*真实节点 ID 引用.*不复制/)
  assert.doesNotMatch(textContract, /`approve\/run`|repair_timing/)
  assert.match(textContract, /read 或 resume_task 后仅按真实既有节点补收纳/)
  assert.match(textContract, /不创建新媒体占位或未来空组/)
  assert.match(textContract, /grouping_errors.*不能将成功素材当成生成失败/)
  assert.match(textContract, /已有手动分组或其他片段组的节点返回 `preserved_node_ids` 并保持原归属/)
  assert.match(textContract, /该视频任务 `members\[\].shotId`.*全部分镜原文本/)
  assert.match(textContract, /不能只搜索主画布可见节点/)
  assert.match(textContract, /placement_node_id=本轮触发文稿ID/)
  assert.match(textContract, /不替代 `source_node_id` 的真实原剧本关联/)
  assert.match(textContract, /文稿位于收纳组内时，新的平级收纳卡靠近其主画布父组/)
  assert.match(textContract, /定位新增结果/)
  assert.match(textContract, /同一次 `canvas_create_text`.*`text_role=storyboard`.*原子保存/)
  assert.match(textContract, /不先用 Write\/Edit 拼出整集临时 Markdown、JSON 或 JavaScript 工作稿/)
  assert.match(textContract, /收到 `invalid_tool_input`.*不重放相同的大请求/)
  assert.match(textContract, /不因写入失败而把 30 镜改成 20 镜/)
  assert.match(textContract, /不重复在每次新建参数中发送整篇剧本/)
  assert.doesNotMatch(textContract, /新容器在原剧本右侧/)
  assert.match(storyboardSkill, /canvas_group_story_assets.*kind=storyboards/)
  const shotCraft = readFileSync(join(expertPath, 'skills/short-drama-storyboard/references/shot-craft.md'), 'utf8')
  assert.match(shotCraft, /一句台词不必对应一个镜头/)
  assert.doesNotMatch(shotCraft, /默认一句一镜|\*\*一句台词一个镜头\*\*/)
  const prompt = readFileSync(join(expertPath, 'prompt.md'), 'utf8')
  assert.match(prompt, /用户明确取消旧流程或改换任务时.*`action=cancel`.*`evidence`.*不用 `complete_step` 的 `cancelled` outcome.*不要求完成旧步骤.*同一轮加载 `image-generation`.*不矢量化、不评审、不重启/s)
  assert.match(prompt, /不能因工具失败或步骤未通过而自行取消来绕过门禁/)
  const imageGeneration = readFileSync(join(expertPath, 'skills/image-generation/SKILL.md'), 'utf8')
  assert.match(imageGeneration, /默认一张，用户明确数量时按其要求/)
  assert.match(imageGeneration, /用户已明确退出 Logo.*只生图/)
  assert.match(imageGeneration, /每张生成结果交付为独立的 `canvas_create_image` 图片节点/)
  assert.match(prompt, /需要用户选择或批准且没有专用确认工具时.*同一轮调用 `AskUserQuestion` 并等待返回.*不能仅在正文末尾.*用户选择与确认交互/, '主提示词明确关键选择必须通过工具询问')
  assert.match(prompt, /已有专用确认工具.*视觉风格选择.*`design_await_style_choice`/, '通用确认不取代专用风格选择工具')
  assert.match(prompt, /未解释的缩写、专有名词.*先完成实体消歧.*一次检索失败.*不能证明它是什么.*候选是否唯一.*两个或以上.*AskUserQuestion.*来源更多.*不得先创建节点.*生成图片/s)
  assert.match(prompt, /用户要求“打开.*browser_builtin_open.*不会展开客户端浏览器界面.*手动打开浏览器面板.*回退到浏览器扩展的 `browser_open_tab`/s)
  assert.match(prompt, /浏览器界面的展开和收起只由用户在客户端控制.*Agent 没有可见性参数或面板控制工具.*用户关闭后持续后台执行.*每次操作及每条查询.*用户点开.*用户收起/s)
  assert.match(prompt, /设计任务需要检索.*browser_research.*面板关闭时在后台执行.*browser_builtin_open.*不改变用户最新/s)
  assert.match(prompt, /资料读取完成.*媒体生成或画布制作.*保持用户选择.*Agent 不得展开或收起浏览器界面/s)
  assert.doesNotMatch(prompt, /browser_builtin_(?:set|get)_visibility|visible=(?:true|false)/)
  assert.match(prompt, /design_await_style_choice.*同一轮等待返回/s)
  assert.match(prompt, /仅要求学习、分析或提取上传 PPTX.*`learn-template` route.*`DESIGN\.md`.*`design_ok`/s)
  assert.match(prompt, /`edit-existing-deck` route.*继承源稿视觉风格.*不得调用 `design_await_style_choice`.*不得弹出设计风格推荐卡片/s)
  const pptWorkflowPath = join(expertPath, 'skills', 'ppt-designer', 'workflow.json')
  const pptWorkflow = JSON.parse(readFileSync(pptWorkflowPath, 'utf8')) as {
    routes: Array<{ id: string; steps: Array<{ id: string; instructions: string; write_policy: string; transitions: { manual?: Record<string, string> } }> }>
  }
  const learnTemplate = pptWorkflow.routes.find(route => route.id === 'learn-template')
  assert.ok(learnTemplate)
  assert.deepEqual(learnTemplate.steps.map(step => step.id), ['inspect-source', 'render-preview', 'analyze-style', 'validate-design', 'deliver-style', 'deliver-blocker'])
  assert.match(learnTemplate.steps.find(step => step.id === 'render-preview')?.instructions ?? '', /pptx2image\.py.*自动降级.*STYLE_PREVIEW\.md.*STYLE_STRUCTURE\.json.*不得通过 AskUserQuestion/s)
  assert.match(learnTemplate.steps.find(step => step.id === 'analyze-style')?.instructions ?? '', /rendered.*全部联系表.*structural-fallback.*STYLE_STRUCTURE\.json.*不确定项.*不.*STORY\.md.*Canvas/s)
  assert.match(learnTemplate.steps.find(step => step.id === 'validate-design')?.instructions ?? '', /check_design\.mjs.*design_ok/s)
  const editExisting = pptWorkflow.routes.find(route => route.id === 'edit-existing-deck')
  assert.ok(editExisting)
  assert.deepEqual(editExisting.steps.map(step => step.id), ['inspect-source', 'plan-edit', 'ensure-design', 'next-patch-page', 'create-patch-page', 'build-patch-page', 'commit-patch-page', 'review-patch-page', 'export-patches', 'merge-patches', 'verify-patch', 'deliver', 'deliver-blocker'])
  const createDeck = pptWorkflow.routes.find(route => route.id === 'create-deck')
  assert.ok(createDeck)
  const materials = createDeck.steps.find(step => step.id === 'materials')
  assert.equal(materials?.write_policy, 'deck-product')
  assert.match(materials?.instructions ?? '', /research\.md.*立刻推进.*不得提前编写 STORY\.md、DESIGN\.md 或 visual-plan\.json/s)
  assert.match(createDeck.steps.find(step => step.id === 'story')?.instructions ?? '', /只写.*STORY\.md.*立刻推进.*禁止提前写 DESIGN\.md、visual-plan\.json/s)
  assert.match(createDeck.steps.find(step => step.id === 'story-check')?.instructions ?? '', /只运行 check_story\.mjs.*DESIGN\.md.*visual-plan\.json.*禁止.*后续门禁/s)
  assert.match(editExisting.steps.find(step => step.id === 'plan-edit')?.instructions ?? '', /EDIT_PLAN\.json.*replace.*insert_after.*禁止把无关页面/s)
  assert.match(editExisting.steps.find(step => step.id === 'create-patch-page')?.instructions ?? '', /canvas_create_html.*style_source=inherited.*generated_slide_index/s)
  assert.match(editExisting.steps.find(step => step.id === 'merge-patches')?.instructions ?? '', /patch_pptx\.py.*绝不.*源文件.*不得回退/s)
  assert.match(editExisting.steps.find(step => step.id === 'verify-patch')?.instructions ?? '', /patch-report\.json.*preserved_slide_parts.*verified_unchanged_original_parts/s)
  assert.ok(existsSync(join(expertPath, 'skills', 'ppt-designer', 'docs', 'edit-existing-deck.md')))
  assert.ok(existsSync(join(expertPath, 'skills', 'ppt-designer', 'scripts', 'patch_pptx.py')))
  assert.ok(existsSync(join(expertPath, 'skills', 'ppt-designer', 'references', 'ppt-method', 'scripts', 'pptx_style_extract.py')))
  const pptSkill = readFileSync(join(expertPath, 'skills', 'ppt-designer', 'SKILL.md'), 'utf8')
  for (const path of ['prompt.md', 'skills/ppt-designer/SKILL.md']) {
    assert.equal(readFileSync(join(expertPath, path), 'utf8'), readFileSync(join(EXPERT_DIR, path), 'utf8'), `published ${path} matches source`)
  }
  assert.match(pptSkill, /`edit-existing-deck` route.*继承源稿视觉风格.*不调用 `design_await_style_choice`.*不弹设计风格推荐卡片/s)
  assert.match(pptSkill, /仅在 `create-deck` route.*调用 `design_await_style_choice`.*`edit-existing-deck` route 禁止调用该工具/s)
  assert.match(pptSkill, /当前步骤是唯一进度来源.*立刻调用 `Workflow\(action=complete_step\)`.*不得在 `story` 步骤一次性提前完成/s)
  assert.match(pptSkill, /重建章节.*当前 Canvas.*`create-deck`.*只读源文件.*`edit-existing-deck`/s)
  const workflowPath = join(expertPath, 'skills', 'canvas-workflow', 'workflow.json')
  assert.equal(existsSync(workflowPath), true)
  const workflow = JSON.parse(readFileSync(workflowPath, 'utf8')) as {
    routes: Array<{ id: string; steps: Array<{ id: string; skills?: string[]; instructions: string; write_policy: string; transitions: { manual?: Record<string, string> } }> }>
  }
  const poster = workflow.routes.find(route => route.id === 'poster')
  assert.ok(poster)
  assert.deepEqual(poster.steps.slice(0, 3).map(step => step.id), ['understand', 'resolve-subject', 'create-artifact'])
  assert.equal(poster.steps.find(step => step.id === 'understand')?.transitions.manual?.ready, 'resolve-subject')
  assert.match(poster.steps.find(step => step.id === 'resolve-subject')?.instructions ?? '', /未解释的缩写.*媒体调用.*browser_research.*默认后台.*Agent 没有可见性参数或面板控制工具.*一次失败.*搜索摘要只用于发现.*browser_builtin_open.*不改变用户最新.*候选唯一.*两个或以上合理实体.*AskUserQuestion.*候选名称与类别.*停留在本步骤.*来源数量.*不得先做占位图片.*唯一指定实体.*保持用户选择.*Agent 不得展开或收起浏览器界面/s)
  assert.match(readFileSync(join(expertPath, 'skills/image-production/SKILL.md'), 'utf8'), /media_generate_image 前保持用户选择.*Agent 不得展开或收起浏览器界面/s)
  const posterSkill = readFileSync(join(expertPath, 'skills', 'poster-design', 'SKILL.md'), 'utf8')
  for (const path of [
    'skills/poster-design/SKILL.md', 'skills/canvas-workflow/SKILL.md', 'skills/canvas-workflow/workflow.json',
    'skills/craft-typography/SKILL.md', 'skills/craft-color/SKILL.md',
  ]) assert.equal(readFileSync(join(expertPath, path), 'utf8'), readFileSync(join(EXPERT_DIR, path), 'utf8'), `published ${path} matches source`)
  assert.match(posterSkill, /主题事实门禁.*poster route.*resolve-subject.*多个合理候选.*询问用户.*不在确认前制作占位版本/s)
  const logo = workflow.routes.find(route => route.id === 'logo')
  assert.ok(logo)
  assert.deepEqual(logo.steps.slice(0, 6).map(step => step.id), ['brand-brief', 'analyze-logo-reference', 'inspect-canvas', 'plan-user-direction', 'search-logo-templates', 'plan-directions'])
  assert.ok(logo.steps[1]?.skills?.includes('reference-image-style'))
  assert.match(logo.steps[1]?.instructions ?? '', /有用户提供的 Logo 参考图时.*实际读取图片/)
  assert.match(logo.steps[1]?.instructions ?? '', /明确无参考或问答选择直接设计后.*outcome=no_reference 直接推进到 inspect-canvas/)
  assert.match(logo.steps[1]?.instructions ?? '', /没有参考图也能继续设计.*保持 logo route/)
  assert.match(logo.steps.find(step => step.id === 'search-logo-templates')?.instructions ?? '', /仅在用户未指定.*design_catalog_logo_batch.*category=logo.*随机.*四个.*未用过.*不走 q=logo.*exclude_ids.*previewSourcePath.*Read.*fallback.*六方向/)
  assert.equal(logo.steps.find(step => step.id === 'search-logo-templates')?.transitions.manual?.fallback, 'plan-fallback-directions')
  assert.match(logo.steps.find(step => step.id === 'plan-fallback-directions')?.instructions ?? '', /仅当.*报错.*剩余不足四个.*六个造型原理.*六条完整品牌化位图提示词.*不.*虚构模版/)
  assert.equal(logo.steps.find(step => step.id === 'plan-fallback-directions')?.transitions.manual?.ready, 'create-concept-artifact')
  assert.deepEqual(logo.steps.find(step => step.id === 'inspect-canvas')?.transitions.manual, { user_direction: 'plan-user-direction', explore: 'search-logo-templates', cancelled: 'cancelled' })
  assert.match(logo.steps.find(step => step.id === 'plan-user-direction')?.instructions ?? '', /用户明确指定 Logo 风格.*样例图.*不搜索 OhMyInspire.*不强制四方向.*默认 1:1.*用户另指定比例除外/)
  assert.equal(logo.steps.find(step => step.id === 'plan-user-direction')?.transitions.manual?.ready, 'create-final-artifact')
  assert.match(logo.steps.find(step => step.id === 'plan-user-direction')?.instructions ?? '', /先在 canvas-workflow 选定 logo route.*目标 Logo.*调用 media_generate_user_prompt.*原消息逐字送入模型.*不能重写.*原文.*不能把原品牌副标题.*新副标题/)
  assert.match(logo.steps.find(step => step.id === 'build-final-variants')?.instructions ?? '', /当前用户消息本身就是完整目标提示词时调用 media_generate_user_prompt.*不传 prompt.*旧品牌风格参考.*media_generate_image/)
  assert.match(logo.steps.find(step => step.id === 'plan-directions')?.instructions ?? '', /A 图样.*B 字标.*C 图文融合.*动物.*先问用户.*纯字标.*参考结构对照.*实际读到的图.*黑底亮色.*examplePrompt.*逐字不改.*默认 1:1.*针对性禁用项/)
  assert.match(logo.steps.find(step => step.id === 'plan-directions')?.instructions ?? '', /examplePrompt.*目标品牌事实.*附加目标指令/)
  assert.match(logo.steps.find(step => step.id === 'build-concepts')?.instructions ?? '', /四个不同模版.*examplePrompt.*逐字.*独立目标区.*media_generate_image.*parameters.aspect_ratio='1:1'.*fallback 路径.*六个.*默认传 1:1.*最多两次 media_generate_image.*模版 ID.*source_path.*模版原文保持不变.*canvas_add_artifact_asset.*2 列×2 行.*3 列×2 行.*不调用 media_vectorize_image/)
  assert.match(logo.steps.find(step => step.id === 'create-concept-artifact')?.instructions ?? '', /2×2.*fallback.*3×2/)
  assert.match(logo.steps.find(step => step.id === 'commit-concepts')?.instructions ?? '', /canvas_capture_preview.*四份模版.*fallback.*六份.*参考色彩分工.*32px.*随机抽样/)
  assert.match(logo.steps.find(step => step.id === 'select-direction')?.instructions ?? '', /模版路径四案.*fallback 路径六案.*reroll_templates.*reroll_fallback.*保留旧批次/)
  assert.deepEqual(logo.steps.find(step => step.id === 'select-direction')?.transitions.manual, { selected: 'create-final-artifact', reroll_templates: 'search-logo-templates', reroll_fallback: 'plan-fallback-directions', user_direction: 'plan-user-direction', cancelled: 'cancelled' })
  assert.match(logo.steps.find(step => step.id === 'build-final-variants')?.instructions ?? '', /用户指定风格或样例图.*media_generate_image.*默认传 1:1.*不搜索模版.*不等待选案.*media_vectorize_image.*不强制最终 SVG.*logo-primary\.svg.*logo-monochrome\.svg.*logo-reversed\.svg.*logo-mark\.svg/)
  assert.match(logo.steps.find(step => step.id === 'review-round-1')?.instructions ?? '', /同一提交版本只截一次.*invalid_html_preview.*先诊断.*不能伪称已通过 Jury.*32px.*单色与反白.*SVG/)
  assert.match(logo.steps.find(step => step.id === 'commit-final')?.instructions ?? '', /集中调用一次 canvas_commit_html.*不对相同文件反复 commit/)
  assert.match(logo.steps.find(step => step.id === 'review-round-1')?.instructions ?? '', /比例与视觉焦点.*色彩依据.*跨尺寸识别.*真实预览评审/)
  const logoSkill = readFileSync(join(expertPath, 'skills', 'logo-design', 'SKILL.md'), 'utf8')
  assert.match(logoSkill, /字形与视觉方向.*实际字形结构.*单色.*favicon/s)
  assert.match(logoSkill, /生图阶段默认请求.*1:1.*用户明确要求其他比例.*最终 SVG 变体按实际展示/s)
  assert.match(logoSkill, /不改写模版 `examplePrompt` 的任何文字.*参考提示词原文（逐字保留）.*目标品牌.*仅需替换的内容.*输出/s)
  assert.match(logoSkill, /修改\*\*目标指令\*\*重生，参考原文始终不动/)
  assert.match(logoSkill, /图形＋字标组合.*肉眼可见.*改造前.*改造后.*logo-primary\.svg.*logo-wordmark\.svg.*普通字描摹成路径不算字形设计/s)
  assert.match(logoSkill, /对照中性排字与最终 SVG.*must-fix/)
  assert.match(logo.steps.find(step => step.id === 'build-final-variants')?.instructions ?? '', /对照中性排字与最终字标.*主标和纯字标 SVG.*不得进入交付/)
  assert.match(logo.steps.find(step => step.id === 'review-round-1')?.instructions ?? '', /对照中性排字.*缺失时列为 must-fix/)
  assert.match(logo.steps.find(step => step.id === 'publish-primary')?.instructions ?? '', /canvas_create_image/)
  const create = workflow.routes.find(route => route.id === 'create')
  assert.ok(!create?.steps.some(step => step.skills?.includes('greeting-card-design')))
  assert.deepEqual(workflow.routes.find(route => route.id === 'greeting-card')?.steps.find(step => step.id === 'create-artifact')?.skills, ['image-production', 'greeting-card-design'])
  assert.deepEqual(poster.steps.find(step => step.id === 'create-artifact')?.skills, ['image-production', 'poster-design'])
  const image = workflow.routes.find(route => route.id === 'image')
  const imageCreation = image?.steps.find(step => step.id === 'create-artifact')
  assert.equal(image?.steps.length, 10)
  assert.deepEqual(imageCreation?.skills, ['image-production', 'image-design'])
  assert.match(imageCreation?.instructions ?? '', /layered 先采用明确匹配的现有方法.*SkillSearch.*网页搜索/)
  assert.match(imageCreation?.instructions ?? '', /flat.*直接生成或编辑整图.*不查找或适配外部技能/)
  assert.equal(imageCreation?.write_policy, 'image-produce')
  assert.equal(imageCreation?.transitions.manual?.committed, 'review-round-1')
  assert.match(image?.steps.find(step => step.id === 'understand')?.instructions ?? '', /AskUserQuestion 问一次.*可编辑图.*整图生成/)
  const imageMethods = readFileSync(join(expertPath, 'skills/image-design/SKILL.md'), 'utf8')
  assert.equal(imageMethods, readFileSync(join(EXPERT_DIR, 'skills/image-design/SKILL.md'), 'utf8'))
  assert.match(imageMethods, /没有匹配方法时用 SkillSearch.*available=true/s)
  assert.match(imageMethods, /可以完整采用，也可以只借鉴构图、版式或检查方法/)
  assert.match(imageMethods, /读取失败.*工具不兼容.*不把可选方法失败变成任务错误/s)
  assert.match(imageMethods, /不要求重写或保存完整适配正文，不创建或注册新技能/)
  assert.match(readFileSync(join(expertPath, 'skills/image-production/SKILL.md'), 'utf8'), /根背景必须透明.*不得引用底图 source_path.*不得调用 canvas_add_artifact_asset 复制底图/)
  assert.doesNotMatch(JSON.stringify(workflow), /SKILL\.(?:source|adapted)\.md|skill-reference|references-and-capabilities/)
  for (const round of [1, 2, 3]) {
    assert.deepEqual(image?.steps.find(step => step.id === 'review-round-' + round)?.skills, ['design-review'])
    assert.match(image?.steps.find(step => step.id === 'review-round-' + round)?.instructions ?? '', /实际采用的专项方法.*Host passed=true 才通过/)
  }
  assert.equal(readFileSync(workflowPath, 'utf8'), readFileSync(join(EXPERT_DIR, 'skills/canvas-workflow/workflow.json'), 'utf8'))
  assert.equal(existsSync(join(expertPath, 'skills/design-skill-adaptation/SKILL.md')), false)
  assert.equal(existsSync(join(EXPERT_DIR, 'skills/design-skill-adaptation/SKILL.md')), false)
  const workflowText = readFileSync(workflowPath, 'utf8')
  assert.doesNotMatch(workflowText, /design-skill-adaptation/)
  assert.doesNotMatch(workflowText, /\bnodeId\b/, 'workflow must use the actual node.id result path')
  const reviewSkill = readFileSync(join(expertPath, 'skills', 'design-review', 'SKILL.md'), 'utf8')
  assert.match(reviewSkill, /`designer`、`critic`、`brand`、`accessibility`、`copy`/)
  assert.match(reviewSkill, /不得添加其他字段/)
  assert.match(reviewSkill, /失败不代表该轮已提交，也不消耗轮次/)
  assert.match(reviewSkill, /新的创建或精修任务都以 `round=1` 开启新的评审周期/)
  assert.match(reviewSkill, /不要添加独立的 `must_fix` 字段/)
  const artifactContract = readFileSync(join(expertPath, 'rules', 'artifact-contract.md'), 'utf8')
  assert.match(artifactContract, /返回的 `node\.id`/)
  // 包的版本与宿主工具要求：源目录的 bundle.json 原样发布
  const source = JSON.parse(readFileSync(join(EXPERT_DIR, 'bundle.json'), 'utf8')) as { version: string; requires: { host_tools: string[] } }
  assert.equal(source.version, '1.12.4')
  assert.deepEqual(source.requires.host_tools, [...DESIGN_CANVAS_TOOLS])
  const publishedBundle = JSON.parse(readFileSync(join(expertPath, 'bundle.json'), 'utf8')) as { version: string }
  assert.equal(publishedBundle.version, source.version)
})
