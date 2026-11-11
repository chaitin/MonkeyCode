import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { validateStyleTemplate } from '../skills/reference-image-style/scripts/check_template.mjs'

const root = new URL('../', import.meta.url)
const workflow = JSON.parse(await readFile(new URL('skills/canvas-workflow/workflow.json', root), 'utf8'))
const route = workflow.routes.find(item => item.id === 'extract-image-style')
const script = fileURLToPath(new URL('skills/reference-image-style/scripts/check_template.mjs', root))
const validTemplate = () => ({
  schema_version: 1,
  name: '双色木刻',
  source_images: ['references/original-no-longer-present.png'],
  style_profile: {
    medium: '木刻版画', rendering: '双色套印', lines: '粗细不均的切削线',
    palette: ['米白为底，深蓝为主要色块'], lighting: null,
    texture: '局部断墨', shapes: '简化为清晰大形', detail_density: '主体边缘精细，背景安静',
  },
  composition_profile: ['主体周围保留宽阔负空间'],
  text_style: [],
  excluded_content: ['原图猫角色', '原品牌标题'],
  prompt_template: '{{subject}}，以双色木刻语言表现，米白为底，深蓝大色块，边缘保留局部断墨。',
  negative_constraints: [],
  evidence: [{ trait: '断墨边缘', observation: '主体外轮廓有不连续的浅色缺口' }],
  uncertainties: ['无法从图片确认光照方向'],
  validation_status: 'analysis_only',
})

test('风格模板可跨主体复用，来源文件不再存在也能校验', () => {
  const template = validTemplate()
  assert.deepEqual(validateStyleTemplate(template), [])
  for (const subject of ['咖啡杯', '自行车']) {
    const prompt = template.prompt_template.replace('{{subject}}', subject)
    assert.ok(prompt.startsWith(subject))
    for (const excluded of template.excluded_content) assert.ok(!prompt.includes(excluded))
  }
})

test('未知视觉特征允许为空，不允许假冒生图验证结果', () => {
  const template = validTemplate()
  for (const key of Object.keys(template.style_profile)) template.style_profile[key] = key === 'palette' ? [] : null
  assert.deepEqual(validateStyleTemplate(template), [])
  template.validation_status = 'generated_and_verified'
  assert.ok(validateStyleTemplate(template).some(error => error.includes('validation_status')))
})

test('拒绝缺少视觉证据、错误字段类型和不完整模板', () => {
  for (const mutate of [
    template => { delete template.style_profile.lines },
    template => { template.style_profile.palette = '深蓝' },
    template => { template.source_images = [] },
    template => { template.evidence = [] },
    template => { template.evidence[0].observation = '' },
    template => { template.excluded_content = '原品牌' },
    template => { template.schema_version = 2 },
  ]) {
    const template = validTemplate()
    mutate(template)
    assert.ok(validateStyleTemplate(template).length > 0)
  }
  for (const value of [null, [], 'prompt']) assert.ok(validateStyleTemplate(value).length > 0)
})

test('拒绝缺失、重复、未知和损坏的占位符', () => {
  for (const prompt of [
    '没有主体占位符', '{{subject}}和{{subject}}', '{{subject}}，{{model}}',
    '{{subject}}，{{scene}', '{{ subject }}', '{{{subject}}}',
  ]) {
    const template = validTemplate()
    template.prompt_template = prompt
    assert.ok(validateStyleTemplate(template).length > 0, prompt)
  }
  const template = validTemplate()
  template.prompt_template = '{{subject}}，{{scene}}，{{text}}，{{brand}}'
  assert.deepEqual(validateStyleTemplate(template), [])
})

test('命令行校验只读模板，成功和失败有明确退出状态', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'monkeyai-image-style-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, '风格 模板.json')
  const original = JSON.stringify(validTemplate())
  await writeFile(file, original)
  const run = () => spawnSync(process.execPath, [script, file], { encoding: 'utf8' })
  const success = run()
  assert.equal(success.status, 0, success.stderr)
  assert.equal(success.stdout.trim(), 'style_template_ok')
  assert.equal(await readFile(file, 'utf8'), original)
  for (const invalid of ['{', JSON.stringify({ name: '不完整模板' })]) {
    await writeFile(file, invalid)
    const failure = run()
    assert.equal(failure.status, 1)
    assert.ok(!failure.stdout.includes('style_template_ok'))
    assert.ok(failure.stderr.length > 0)
  }
  const missing = spawnSync(process.execPath, [script], { encoding: 'utf8' })
  assert.equal(missing.status, 1)
})

test('两项方法均已注册，且不携带嵌套根工作流', async () => {
  const expert = JSON.parse(await readFile(new URL('expert.json', root), 'utf8'))
  for (const name of ['reference-image-style', 'image-style-generation']) {
    assert.ok(expert.skills.some(item => item.path === 'skills/' + name))
    const body = await readFile(new URL('skills/' + name + '/SKILL.md', root), 'utf8')
    assert.match(body, new RegExp('name: ' + name))
    await assert.rejects(readFile(new URL('skills/' + name + '/workflow.json', root)), { code: 'ENOENT' })
  }
})

test('独立提取从实际读图到保存校验后交付，不进入生图评审链路', () => {
  const byId = new Map(route.steps.map(step => [step.id, step]))
  let current = route.steps[0].id
  for (const [expected, outcome] of [
    ['inspect-source', 'ready'], ['build-template', 'ready'],
    ['validate-template', 'passed'], ['deliver-style', 'completed'],
  ]) {
    assert.equal(current, expected)
    current = byId.get(current).transitions.manual[outcome]
  }
  assert.equal(current, 'completed')
  assert.equal(byId.get('inspect-source').transitions.manual.source_unreadable, 'inspect-source')
  assert.equal(byId.get('validate-template').transitions.manual.failed, 'build-template')
  assert.deepEqual(byId.get('inspect-source').outcome_prerequisites.ready, [['Read']])
  assert.deepEqual(byId.get('build-template').outcome_prerequisites.ready, [['Write']])
  assert.deepEqual(byId.get('validate-template').outcome_prerequisites.passed, [['Bash'], ['Cmd'], ['PowerShell']])
  for (const step of route.steps) {
    assert.equal(step.transitions.manual.cancelled, 'cancelled')
    assert.ok(!workflow.write_policies[step.write_policy].product)
    assert.ok(!(step.skills ?? []).includes('image-style-generation'))
  }
  assert.deepEqual(workflow.write_policies['style-template'].allow_write_paths, ['image-styles/**'])
})

test('已有模板与参考图生成保留专项，入口明确区分只提取和组合', async () => {
  for (const name of ['poster', 'greeting-card', 'image']) {
    const step = workflow.routes.find(item => item.id === name).steps.find(item => item.id === 'create-artifact')
    assert.equal(step.allow_additional_skills, true)
    assert.match(step.instructions, /已保存风格模板.*image-style-generation.*不要求原图或重复提取/)
    assert.match(step.instructions, /组合 reference-image-style 与 image-style-generation.*不启动另一份根工作流/)
  }
  const logo = workflow.routes.find(item => item.id === 'logo')
  assert.match(logo.steps.find(step => step.id === 'inspect-canvas').instructions, /提供风格模板.*user_direction/)
  const plan = logo.steps.find(step => step.id === 'plan-user-direction')
  assert.equal(plan.allow_additional_skills, true)
  assert.match(plan.instructions, /image-style-generation.*下一制作步骤才生成/)
  for (const file of ['prompt.md', 'skills/canvas-workflow/SKILL.md']) {
    const body = await readFile(new URL(file, root), 'utf8')
    assert.match(body, /extract-image-style/)
    assert.match(body, /不要求原图.*不重复提取|不要求原图或重复提取/)
    assert.match(body, /不.*先保存.*确认/)
  }
})
