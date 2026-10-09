import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DESIGN_CANVAS_TOOLS } from '@monkeyai/protocol'
import { BUILTIN_DESIGN_EXPERT_ID } from '../src/capability.ts'
import { EXPERT_DIR, startDesign } from './harness.ts'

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
  assert.ok(expert.skills.some(skill => skill.name === 'reference-image-style' && skill.invokable === false))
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
  const manifest = JSON.parse(readFileSync(join(expertPath, 'expert.json'), 'utf8')) as { id: string; skills: Array<{ path: string }> }
  assert.equal(manifest.id, BUILTIN_DESIGN_EXPERT_ID)
  assert.ok(manifest.skills.some(skill => skill.path === 'skills/canvas-workflow'))
  assert.ok(manifest.skills.some(skill => skill.path === 'skills/logo-design'))
  const prompt = readFileSync(join(expertPath, 'prompt.md'), 'utf8')
  assert.match(prompt, /优先调用.*browser_builtin_open.*回退到浏览器扩展的 `browser_open_tab`/s)
  assert.match(prompt, /design_await_style_choice.*同一轮等待返回/s)
  const workflowPath = join(expertPath, 'skills', 'canvas-workflow', 'workflow.json')
  assert.equal(existsSync(workflowPath), true)
  const workflow = JSON.parse(readFileSync(workflowPath, 'utf8')) as {
    routes: Array<{ id: string; steps: Array<{ id: string; skills?: string[]; instructions: string; transitions: { manual?: Record<string, string> } }> }>
  }
  assert.ok(workflow.routes.some(route => route.id === 'poster'))
  const logo = workflow.routes.find(route => route.id === 'logo')
  assert.ok(logo)
  assert.deepEqual(logo.steps.slice(0, 6).map(step => step.id), ['brand-brief', 'analyze-logo-reference', 'inspect-canvas', 'plan-user-direction', 'search-logo-templates', 'plan-directions'])
  assert.ok(logo.steps[1]?.skills?.includes('reference-image-style'))
  assert.match(logo.steps[1]?.instructions ?? '', /有用户提供的 Logo 参考图时.*实际读取图片.*没有参考图时.*直接推进.*保持 logo route/)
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
  assert.match(logo.steps.find(step => step.id === 'build-concepts')?.instructions ?? '', /四个不同模版.*examplePrompt.*逐字.*独立目标区.*media_generate_image.*parameters.ratio='1:1'.*fallback 路径.*六个.*默认传 1:1.*最多两次 media_generate_image.*模版 ID.*source_path.*模版原文保持不变.*canvas_add_artifact_asset.*2 列×2 行.*3 列×2 行.*不调用 media_vectorize_image/)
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
  assert.ok(create?.steps.some(step => step.skills?.includes('greeting-card-design')))
  const reference = workflow.routes.find(route => route.id === 'reference')
  assert.deepEqual(reference?.steps.slice(0, 2).map(step => step.id), ['analyze-reference', 'match-type-workflow'])
  assert.ok(reference?.steps[0].skills?.includes('reference-image-style'))
  assert.deepEqual(reference?.steps[1].transitions.manual, { poster: 'plan-poster', fallback: 'plan-fallback', cancelled: 'cancelled' })
  assert.match(reference?.steps.find(step => step.id === 'create-artifact')?.instructions ?? '', /canvas_create_image.*pass_through=true/)
  assert.match(reference?.steps.find(step => step.id === 'build-layers')?.instructions ?? '', /不得引用底图.*复制底图/)
  const workflowText = readFileSync(workflowPath, 'utf8')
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
  assert.equal(source.version, '1.7.0')
  assert.deepEqual(source.requires.host_tools, [...DESIGN_CANVAS_TOOLS])
  const publishedBundle = JSON.parse(readFileSync(join(expertPath, 'bundle.json'), 'utf8')) as { version: string }
  assert.equal(publishedBundle.version, source.version)
})
