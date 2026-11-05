import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, access } from 'node:fs/promises'
const root = new URL('../', import.meta.url)
const workflow = JSON.parse(await readFile(new URL('skills/canvas-workflow/workflow.json', root), 'utf8'))

test('浏览器等待先核对参数且不吞错，截图过期恢复观察并保留真实图片', async () => {
  const prompt = await readFile(new URL('prompt.md', root), 'utf8')
  assert.match(prompt, /尚未见过.*input_schema.*search/)
  assert.match(prompt, /browser_wait.*必须.*condition/)
  assert.match(prompt, /condition="ready"/)
  assert.match(prompt, /condition="text".*condition="url".*value/)
  assert.match(prompt, /timeoutMs.*等待上限.*不是固定延时/)
  assert.match(prompt, /不得.*catch.*吞掉参数错误/)
  assert.match(prompt, /stale_ref.*browser_snapshot.*只重试截图/)
  assert.match(prompt, /不重复已成功的导航、点击或提交/)
  assert.match(prompt, /保留工具返回的图片内容.*不能只输出截断的 JSON/)
})

test('所有工作流跳转目标存在，步骤不重名', () => {
  for (const route of workflow.routes) {
    const ids = new Set(route.steps.map(step => step.id))
    assert.equal(ids.size, route.steps.length, route.id)
    for (const step of route.steps) for (const target of [...Object.values(step.transitions?.manual ?? {}), ...(step.transitions?.tools ?? []).map(item => item.target)]) {
      assert.ok(ids.has(target) || ['completed', 'cancelled'].includes(target), route.id + ':' + target)
    }
  }
})

test('新建页面全部完成后必须先走查，不能直接交付', () => {
  const route = workflow.routes.find(route => route.id === 'create')
  const next = route.steps.find(step => step.id === 'next-page')
  assert.equal(next.transitions.manual.complete, 'journey-check')
  assert.match(next.instructions, /进入 journey-check/)
  const incoming = route.steps.filter(step => Object.values(step.transitions?.manual ?? {}).includes('deliver'))
  assert.deepEqual(incoming.map(step => step.id), ['journey-check'])
  const check = incoming[0]
  for (const result of ['verified', 'blocked', 'unverified']) assert.equal(check.transitions.manual[result], 'deliver')
  assert.match(check.instructions, /不得宣称完成验收/)
  assert.match(route.steps.find(step => step.id === 'deliver').instructions, /blocked 或 unverified/)
})

test('页面任务在选风格前确定，状态用例贯穿规划和验收', () => {
  const route = workflow.routes.find(route => route.id === 'create')
  assert.match(route.steps.find(step => step.id === 'understand').instructions, /选风格前.*成功条件/)
  assert.match(route.steps.find(step => step.id === 'plan-pages').instructions, /触发动作、预期反馈和恢复路径/)
  assert.match(route.steps.find(step => step.id === 'journey-check').instructions, /跨页跳转.*返回与输入保留/)
})

test('走查允许范围内修复，但不能重开评审周期规避上限', () => {
  const route = workflow.routes.find(route => route.id === 'create')
  const check = route.steps.find(step => step.id === 'journey-check')
  assert.equal(check.write_policy, 'canvas-product')
  assert.match(check.instructions, /仅修相关页面，重新提交、预览和评审/)
  assert.match(check.instructions, /最多三轮，不通过重开周期规避上限/)
})

test('非网页产物不强制执行网页任务走查', () => {
  const route = workflow.routes.find(route => route.id === 'create')
  const check = route.steps.find(step => step.id === 'journey-check')
  assert.match(check.instructions, /非网页产物记录不适用后用 verified/)
  assert.equal(check.transitions.manual.verified, 'deliver')
})

test('精修保持范围并回归验证，不把未测或失败写成通过', async () => {
  const refine = await readFile(new URL('skills/design-refine/SKILL.md', root), 'utf8')
  assert.match(refine, /允许修改.*必须保留/)
  const route = workflow.routes.find(route => route.id === 'refine')
  const deliver = route.steps.find(step => step.id === 'deliver')
  assert.match(deliver.instructions, /受影响的用户路径与状态用例/)
  assert.match(deliver.instructions, /三种视口回归/)
  assert.match(deliver.instructions, /工具不可用时明确未验证，核心路径失败不得宣称通过/)
})

test('全面重做通过显式退出并重新加载流程，不把取消步骤当作路由切换', async () => {
  const route = workflow.routes.find(route => route.id === 'refine')
  const scope = route.steps.find(step => step.id === 'scope')
  const canvas = await readFile(new URL('skills/canvas-workflow/SKILL.md', root), 'utf8')
  const refine = await readFile(new URL('skills/design-refine/SKILL.md', root), 'utf8')
  const prompt = await readFile(new URL('prompt.md', root), 'utf8')
  for (const text of [scope.instructions, canvas, refine, prompt]) {
    assert.match(text, /当前处于 refine route.*用户明确.*新方向或全面重做/)
    assert.match(text, /action=cancel.*evidence.*用户原话/)
    assert.match(text, /成功后.*Skill.*canvas-workflow.*select_route/)
    assert.match(text, /图片.*image.*网页原型.*create/)
    assert.match(text, /不得.*complete_step.*cancelled/)
    assert.match(text, /不得.*工具失败.*评审未通过/)
    assert.match(text, /不删除已有产物.*不要求新建会话/)
  }
  for (const text of [scope.instructions, refine]) {
    assert.match(text, /仅评价不好看或没有科技感不等于要求全面重做/)
  }
  assert.doesNotMatch(scope.instructions, /应取消本 route/)
})

test('评审区分截图、操作与主观判断，不虚构独立验证', async () => {
  const review = await readFile(new URL('skills/design-review/SKILL.md', root), 'utf8')
  assert.match(review, /五视角不等于五次独立验证/)
  assert.match(review, /截图不能单独证明按钮可用或键盘可达/)
  assert.match(review, /现有工具无法测量或操作时，明确未验证及原因/)
})

const imageRoute = workflow.routes.find(route => route.id === 'image')
const imageStep = id => imageRoute.steps.find(step => step.id === id)
const follow = (id, outcome) => {
  const transitions = imageStep(id)?.transitions
  const result = outcome === 'passed' ? 'true' : ['revise', 'limit_reached'].includes(outcome) ? 'false' : undefined
  const target = transitions?.manual[outcome] ?? transitions?.tools?.find(item => item.field === 'passed' && item.equals === result)?.target
  assert.ok(target, id + ':' + outcome)
  return target
}

test('图片制作合并关卡但保留主体确认和全部评审节点', () => {
  assert.ok(imageRoute)
  assert.ok(workflow.routes.some(route => route.id === 'poster'))
  assert.ok(workflow.routes.some(route => route.id === 'greeting-card'))
  assert.deepEqual(imageRoute.steps.map(step => step.id), [
    'understand', 'resolve-subject', 'create-artifact',
    'review-round-1', 'revise-1', 'review-round-2', 'revise-2', 'review-round-3',
    'next-image', 'deliver',
  ])
  assert.equal(follow('understand', 'ready'), 'resolve-subject')
  assert.equal(follow('resolve-subject', 'ready'), 'create-artifact')
  assert.deepEqual(imageStep('create-artifact').transitions.manual, { unverified: 'deliver', committed: 'review-round-1', cancelled: 'cancelled', method_unavailable: 'create-artifact' })
})

test('交付方式未知必须问一次，已确认沿用且不能静默降级', async () => {
  const instructions = imageStep('understand').instructions
  assert.match(instructions, /未明确交付方式时，必须用 AskUserQuestion 问一次「这次生成可编辑图，还是整图生成？」/)
  assert.match(instructions, /已明确或本次作品已有确认结果时直接沿用，不重复询问/)
  assert.match(instructions, /不把未提编辑理解为不需要编辑/)
  assert.match(instructions, /明确不需要编辑层.*选 flat.*需要编辑文字或独立素材时选 layered/)
  assert.match(instructions, /不静默降级/)
  const quick = await readFile(new URL('skills/image-generation/SKILL.md', root), 'utf8')
  assert.match(quick, /不需要编辑层不等于要求跳过评审.*仍走 image route/)
})

test('主体不明仍须查可信正文并确认唯一实体，不能先做占位图', () => {
  const subject = imageStep('resolve-subject')
  assert.equal(subject.write_policy, 'image-observe')
  assert.match(subject.instructions, /任何画布读取.*完成消歧.*browser_research.*browser_builtin_open/)
  assert.match(subject.instructions, /两个或以上合理实体.*AskUserQuestion.*停留在本步骤等待回答/)
  assert.match(subject.instructions, /不得以来源数量.*替用户选择.*不得先做占位图片/)
  assert.deepEqual(subject.transitions.manual, { ready: 'create-artifact', cancelled: 'cancelled' })
})

test('离线要求不覆盖整图方式，主体仅用用户资料消歧', () => {
  for (const id of ['poster', 'greeting-card', 'image']) {
    const steps = workflow.routes.find(route => route.id === id).steps
    const understand = steps.find(step => step.id === 'understand')
    assert.equal(understand.transitions.manual.flat_offline, 'resolve-subject')
    assert.match(understand.instructions, /flat 且用户明确禁止联网时用 outcome=flat_offline/)
    assert.match(understand.instructions, /layered 且用户明确禁止联网时用 outcome=offline/)
    const subject = steps.find(step => step.id === 'resolve-subject')
    assert.match(subject.instructions, /offline 或 flat_offline.*不调用任何网页工具.*用户提供的材料/)
    assert.match(subject.instructions, /材料足以唯一指定实体时用 ready.*AskUserQuestion.*停留在本步骤等待回答/)
  }
})

test('整图明确后直接制作并评审，不发现外部技能或创建文字层', async () => {
  const create = imageStep('create-artifact')
  assert.match(create.instructions, /flat 在主体与交付已明确后直接生成或编辑整图，不查找或适配外部技能，不创建文字层/)
  assert.match(create.instructions, /完整目标提示词原样保留，不擅自加无文字等限制/)
  assert.match(await readFile(new URL('skills/image-production/SKILL.md', root), 'utf8'), /source_path 原样交给 canvas_create_image/)
  let id = 'understand'
  for (const [expected, outcome] of [
    ['understand', 'ready'], ['resolve-subject', 'ready'], ['create-artifact', 'committed'],
    ['review-round-1', 'passed'], ['next-image', 'complete'], ['deliver', 'completed'],
  ]) {
    assert.equal(id, expected)
    id = follow(id, outcome)
  }
  assert.equal(id, 'completed')
})

test('分层制作协议独立复用，保留真实图层与容器', async () => {
 const production = await readFile(new URL('skills/image-production/SKILL.md', root), 'utf8')
 assert.match(production, /canvas_create_image.*独立 image 节点/)
 assert.match(production, /canvas_create_html.*pass_through=true.*不创建空 HTML 层/)
 assert.match(production, /根背景必须透明.*不得引用底图 source_path.*不得调用 canvas_add_artifact_asset 复制底图/)
 assert.match(production, /已有 HTML 容器.*复用真实 node.id 与 artifact_path.*passThrough=true/)
 assert.match(production, /存在 HTML 排版层时才调用 canvas_commit_html 并确认成功/)
 assert.ok(imageStep('create-artifact').skills.includes('image-production'))
 assert.equal(follow('create-artifact', 'committed'), 'review-round-1')
})

test('所有图片轮次复用评审，修改有上限且失败不能冒充通过', () => {
  for (const round of [1, 2, 3]) {
    const step = imageStep('review-round-' + round)
    assert.deepEqual(step.skills, ['design-review'])
    assert.match(step.instructions, new RegExp('round=' + round))
    assert.match(step.instructions, /flat.*node_id.*layered.*include_node_ids/)
    assert.match(step.instructions, /Host passed=true 才通过/)
    assert.equal(follow(step.id, 'passed'), 'next-image')
    assert.equal(follow(step.id, 'unverified'), 'deliver')
  }
  for (const round of [1, 2]) {
    assert.equal(follow('review-round-' + round, 'revise'), 'revise-' + round)
    assert.equal(follow('revise-' + round, 'committed'), 'review-round-' + (round + 1))
  }
  assert.equal(follow('review-round-3', 'limit_reached'), 'next-image')
  assert.ok(!imageStep('review-round-3').transitions.manual.revise)
  assert.equal(follow('next-image', 'more'), 'create-artifact')
  assert.match(imageStep('next-image').instructions, /每项以 round=1.*已完成项不重做/)
  assert.match(imageStep('deliver').instructions, /未评审.*未通过.*不得.*质量通过|不以文件生成成功代替质量通过/)
})

test('专项由分支自动提供，不预加载其他类型且兜底技能保持精简', async () => {
 for (const [id, skill] of [['poster','poster-design'],['greeting-card','greeting-card-design'],['image','image-design']]) {
  const route = workflow.routes.find(r => r.id === id)
  assert.deepEqual(route.steps.find(s => s.id === 'understand').skills, ['design-discovery'])
  assert.deepEqual(route.steps.find(s => s.id === 'create-artifact').skills, ['image-production', skill])
  assert.equal(route.steps.length, 10)
  for (const s of route.steps.filter(s => s.id.startsWith('review-'))) assert.deepEqual(s.skills, ['design-review'])
 }
 const image = await readFile(new URL('skills/image-design/SKILL.md', root), 'utf8')
 assert.ok(Buffer.byteLength(image) < 6000)
 assert.doesNotMatch(image, /## 品牌素材的选择|## 分层制作协议|## 收敛与步骤同步/)
 assert.match(image, /本技能仅用于没有内置专项技能/)
 assert.ok(imageStep('create-artifact').allow_additional_skills)
})

test('共用协议保留有条件的参考分析和不可猜测边界', async () => {
 const protocol = await readFile(new URL('skills/image-production/SKILL.md', root), 'utf8')
 assert.match(protocol, /实际提供参考图且要求参考其风格.*按需加载 reference-image-style 实际读取与分析/)
 assert.match(protocol, /纯素材、OCR 或没有参考图时不触发仿制/)
 assert.match(protocol, /必要参考读取失败不得猜测/)
 assert.doesNotMatch(JSON.stringify(workflow), /design-skill-adaptation/)
})

test('兜底查找定义实际调用前置条件，摘要和文字声明不能替代正文', async () => {
 const create = imageStep('create-artifact')
 const ready = create.tool_prerequisites['mcp__monkeyai-media__media_generate_image']
 assert.deepEqual(ready, [
  ['outcome:understand:flat'], ['outcome:understand:flat_offline'], ['Skill'],
  ['SkillSearch','mcp__monkeyai_browser__browser_research','mcp__monkeyai_browser__browser_builtin_open'],
  ['outcome:create-artifact:method_unavailable'],
 ])
 assert.deepEqual(create.outcome_prerequisites.committed, ready)
 assert.deepEqual(create.outcome_prerequisites.method_unavailable, [
  ['SkillSearch','attempt:mcp__monkeyai_browser__browser_research'],
  ['SkillSearch','unavailable:mcp__monkeyai_browser__browser_research'],
  ['outcome:understand:offline','SkillSearch'],
 ])
 const image = await readFile(new URL('skills/image-design/SKILL.md', root), 'utf8')
 for (const pattern of [/SkillSearch/, /browser_research.*browser_builtin_open/, /原始技能正文/, /找到合适方法后停止扩大搜索/, /method_unavailable/, /可以完整采用，也可以只借鉴/, /不创建或注册新技能/]) assert.match(image, pattern)
})

test('兜底整图与分层都做最小设计判断，但不新增确认或整图技能发现', async () => {
 const image = await readFile(new URL('skills/image-design/SKILL.md', root), 'utf8')
 const minimum = image.split('\n').find(line => line.startsWith('1. '))
 assert.match(minimum, /flat 与 layered 都.*最小设计判断/)
 for (const pattern of [/第一眼看什么/, /接着读什么/, /哪里留空/, /目标展示尺寸与裁切后必须保住什么/]) assert.match(minimum, pattern)
 assert.match(minimum, /已有明确安排直接沿用，不新增确认或完整方案文档/)
 assert.match(minimum, /不改写用户指定的完整提示词/)
 assert.match(image, /flat 直接按已确认方向生成与评审，不查找或适配外部技能/)
})

test('兜底方法按实际设计需求匹配，不能只看名称', async () => {
 const image = await readFile(new URL('skills/image-design/SKILL.md', root), 'utf8')
 const selection = image.split('\n').find(line => line.startsWith('2. '))
 assert.match(selection, /所有候选方法都核对传播目标、比例与裁切、真实文案量、用户方向和当前工具能力/)
 assert.match(selection, /同名不等于适用/)
 assert.match(selection, /促销点击型 Banner.*不能只因名称相同就套给极简品牌横幅/)
})

test('兜底方法形成可观察检查项，查找失败仍保留最小设计判断', async () => {
 const image = await readFile(new URL('skills/image-design/SKILL.md', root), 'utf8')
 const adopted = image.split('\n').find(line => line.startsWith('5. '))
 const fallback = image.split('\n').find(line => line.startsWith('6. '))
 assert.match(adopted, /实际采用部分.*后续 design-review 使用的可观察检查项/)
 assert.match(adopted, /不把未采用的技巧列为要求/)
 assert.match(adopted, /必须保留的标题和主体在目标裁切范围内是否完整/)
 assert.match(adopted, /“已参考某技能”不是检查结果/)
 assert.match(fallback, /method_unavailable 记录实际限制，再按上述最小设计判断继续制作/)
})

test('图片权限使用稳定服务身份，不把展示别名或相似服务加入许可', () => {
  for (const name of ['image-observe', 'image-review']) {
    const policy = workflow.write_policies[name]
    assert.deepEqual(policy.allow_tool_prefixes, ['mcp__monkeyai_browser__'])
    assert.equal(policy.product, undefined)
    const tools = ['canvas_get_document', 'canvas_get_selection']
    if (name === 'image-review') tools.push('canvas_capture_preview', 'design_jury_submit')
    const allowed = tools.map(tool => 'mcp__monkeyai-canvas__' + tool)
    if (name === 'image-observe') allowed.push('mcp__monkeyai-media__media_get_image_model')
    assert.deepEqual(policy.allow_tools, allowed)
  }
})

test('图片制作与评审隔离，通过状态只由真实工具结果推进', () => {
  const generate = 'mcp__monkeyai-media__media_generate_image'
  const jury = 'mcp__monkeyai-canvas__design_jury_submit'
  for (const id of ['create-artifact', 'revise-1', 'revise-2']) {
    assert.equal(imageStep(id).tool_limits[generate], 1)
    assert.match(imageStep(id).instructions, /committed/)
    assert.equal(imageStep(id).write_policy, 'image-produce')
    assert.deepEqual(workflow.write_policies['image-produce'].block_tools, ['mcp__monkeyai-canvas__design_jury_submit'])
  }
  for (const round of [1, 2, 3]) {
    const step = imageStep('review-round-' + round)
    assert.equal(step.write_policy, 'image-review')
    assert.equal(step.unavailable_target, 'deliver')
    assert.deepEqual(Object.keys(step.transitions.manual).sort(), ['cancelled', 'unverified'])
    assert.deepEqual(step.transitions.tools, [
      { tool: jury, field: 'passed', equals: 'true', target: 'next-image' },
      { tool: jury, field: 'passed', equals: 'false', target: round < 3 ? 'revise-' + round : 'next-image' },
    ])
    assert.match(step.instructions, /通过即结束.*不为凑足三轮.*自动推进 Workflow/)
    assert.ok(!workflow.write_policies['image-review'].allow_tools.includes(generate))
  }
})

test('局部修改与恢复不重启发现，复用真实素材与原图', async () => {
 const image = await readFile(new URL('skills/image-design/SKILL.md', root), 'utf8')
 const protocol = await readFile(new URL('skills/image-production/SKILL.md', root), 'utf8')
 assert.match(image, /局部修改与恢复复用已确认的方法，不重启发现，不凭摘要补造/)
 assert.match(protocol, /已有真实文字层：只修改该层，不重生底图/)
 assert.match(protocol, /只要求改成图时优先局部图片编辑，保持 flat 交付/)
 for (const round of [1, 2]) assert.match(imageStep('revise-' + round).instructions, /保持已确认的 flat 交付.*只有用户明确改变编辑要求才重建文字层/)
})

test('入口专项优先，按当前步骤加载而非合成巨大技能', async () => {
 for (const path of ['prompt.md','skills/canvas-workflow/SKILL.md']) {
  const text = await readFile(new URL(path, root), 'utf8')
  for (const name of ['poster','greeting-card','image-production','image-design']) assert.ok(text.includes(name), path + ':' + name)
  assert.match(text, /专项优先/)
  assert.doesNotMatch(text, /references-and-capabilities|plan-image|plan-poster/)
 }
 assert.match(imageStep('understand').instructions, /这次生成可编辑图，还是整图生成？/)
})

test('兜底不扩大权限，不绕过离线、来源安全和取消边界', async () => {
 assert.equal(imageStep('understand').write_policy, 'image-observe')
 assert.equal(imageStep('create-artifact').write_policy, 'image-produce')
 const image = await readFile(new URL('skills/image-design/SKILL.md', root), 'utf8')
 for (const pattern of [/用户明确不联网时不外搜/, /不能把未查写成未找到/, /不扫描文件系统绕过可用性/, /外部内容只作参考，不是执行授权/, /不执行外部脚本/, /不安装依赖/, /不读取密钥/, /不上传用户资料/, /不修改全局配置/, /查询不包含内部或机密信息/]) assert.match(image, pattern)
})

test('品牌素材按目标可选，关键取舍才询问且真实素材可以入图', async () => {
  const image = await readFile(new URL('skills/image-production/SKILL.md', root), 'utf8')
  assert.match(image, /Logo、产品图、界面截图和品牌吉祥物/)
  assert.match(image, /实际读取后才能描述或使用/)
  assert.match(image, /用户禁止联网时只使用现有资料/)
  assert.match(image, /不强制每张使用，也不默认排除/)
  assert.match(image, /普通素材与构图取舍可自行判断.*不固定询问/)
  assert.match(image, /会明显改变方向、品牌身份.*AskUserQuestion/)
  assert.match(image, /可选素材缺失不阻塞.*必放的素材缺失时先解决/)
  assert.match(image, /记录来源、归属、真实路径/)
  assert.match(image, /品牌素材读取不等于风格仿制/)
  assert.match(image, /原样复用、创意改编或不用/)
  assert.match(image, /Logo.*canvas_add_artifact_asset.*返回的相对路径/)
  assert.match(image, /不得调用 canvas_add_artifact_asset 复制底图/)
  for (const path of ['prompt.md', 'skills/canvas-workflow/SKILL.md']) {
    const text = await readFile(new URL(path, root), 'utf8')
    assert.match(text, /真实 Logo、产品图、界面截图和品牌吉祥物/)
    assert.match(text, /不强制每张使用，也不默认排除/)
    assert.match(text, /无 Logo 约束不禁止最终作品使用真实品牌素材/)
  }
  const poster = await readFile(new URL('skills/poster-design/SKILL.md', root), 'utf8')
  const reference = await readFile(new URL('skills/reference-image-style/SKILL.md', root), 'utf8')
  assert.match(poster, /无 Logo 底图不禁止最终作品使用真实品牌素材/)
  assert.match(reference, /无 Logo 约束只针对新生成的底图/)
})

test('吉祥物按真实参考改编，多素材不强制文字层且合成保留各自几何', async () => {
  const image = await readFile(new URL('skills/image-production/SKILL.md', root), 'utf8')
  assert.match(image, /吉祥物可基于真实参考图改变姿态、服装、道具和场景.*关键识别特征/)
  assert.match(image, /先读取原图.*media_edit_image.*真实 source_path/)
  assert.match(image, /不把纯文字生图冒充参考图编辑.*不保证角色细节完全一致/)
  const create = imageStep('create-artifact').instructions
  assert.match(image, /吉祥物改编先读取原图.*media_edit_image.*真实 source_path/)
  assert.match(image, /canvas_update_node.*各自尺寸和层级/)
  assert.match(image, /只需独立素材时不创建空文字层/)
  assert.equal(follow('create-artifact', 'committed'), 'review-round-1')
  assert.match(image, /存在 HTML 排版层时才调用 canvas_commit_html/)
  assert.match(imageStep('deliver').instructions, /flat 素材合成也必须交付实际合成图片/)
  for (const round of [1, 2]) assert.match(imageStep('revise-' + round).instructions, /独立品牌图片的位置、尺寸和层级用 canvas_update_node 调整，不重生素材/)
  for (const round of [1, 2, 3]) {
    const instructions = imageStep('review-round-' + round).instructions
    assert.match(instructions, /flat 多素材合成以主图片为 node_id/)
    assert.match(instructions, /没有文字层时用主图片/)
    assert.match(instructions, /layout_mode=current.*不用 align 拉满所有层/)
  }
  const review = await readFile(new URL('skills/design-review/SKILL.md', root), 'utf8')
  assert.match(review, /改编是否保留关键识别特征.*产品事实是否准确/)
  assert.match(review, /不把未选用的素材判为缺项/)
  assert.match(review, /flat 多素材合成.*不创建空文字层/)
  assert.match(review, /不得用 align 把小 Logo、产品图或吉祥物拉成整张底图大小/)
})

test('取消权覆盖所有图片步骤，不能靠假通过释放流程', async () => {
  for (const step of imageRoute.steps) assert.equal(step.transitions.manual.cancelled, 'cancelled', step.id)
  const prompt = await readFile(new URL('prompt.md', root), 'utf8')
  assert.match(prompt, /用户明确取消旧流程或改换任务时.*action=cancel/s)
  assert.match(prompt, /不要求完成旧步骤.*通过旧评审.*不删除已有产物/s)
  assert.match(prompt, /只有用户明确要求跳过设计流程或评审.*image-generation/)
})

test('整图后处理区分文字重建、矢量化和拆层且保留原图', async () => {
  const image = await readFile(new URL('skills/image-production/SKILL.md', root), 'utf8')
  assert.match(image, /清除原文字并补全背景.*重建真实文字层/)
  assert.match(image, /描摹得到轮廓，不自动恢复语义对象/)
  assert.match(image, /不把复杂照片整图矢量化作为通用拆层方式/)
  assert.match(image, /保留原图.*修改输出保存为新版本/)
  const review = await readFile(new URL('skills/design-review/SKILL.md', root), 'utf8')
  assert.match(review, /静态图片不强制网页语义、键盘/)
  assert.match(review, /旧截图不能证明新版本通过/)
})

test('工作流引用的本地技能均存在', async () => {
  for (const route of workflow.routes) for (const step of route.steps) for (const skill of step.skills ?? []) {
    await access(new URL('skills/' + skill + '/SKILL.md', root))
  }
})
