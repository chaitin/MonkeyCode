import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import zh from '../src/shared/i18n/locales/zh-CN.ts'
import en from '../src/shared/i18n/locales/en-US.ts'

const source = readFileSync(new URL('../src/features/sessions/DesignNextStep.tsx', import.meta.url), 'utf8')
const expected = [
  'autoMatch', 'visualPolish', 'assetSearch', 'iconWorkflow', 'imageReplace', 'referenceExtract',
  'motion', 'motionPolish', 'transitionMotion', 'planOutline', 'threejsScene', 'antiAiPolish', 'chartGen',
]

test('web prototype next steps expose the complete follow-up catalogue', () => {
  const ids = [...source.matchAll(/action\('([^']+)'/g)].map(match => match[1])
  assert.deepEqual(ids, expected)
  assert.deepEqual(Object.keys(zh.design.nextStep.actions), expected)
  assert.deepEqual(Object.keys(zh.design.nextStep.prompts), expected)
  assert.deepEqual(Object.keys(en.design.nextStep.actions), expected)
  assert.deepEqual(Object.keys(en.design.nextStep.prompts), expected)
})

test('next-step prompts contain executable guidance instead of short labels', () => {
  for (const locale of [zh, en]) {
    for (const id of expected) {
      const prompt = locale.design.nextStep.prompts[id as keyof typeof locale.design.nextStep.prompts]
      assert.ok(prompt.length >= 70, `${id} prompt is too short`)
    }
  }
  assert.match(zh.design.nextStep.prompts.visualPolish, /响应式.*可访问性/)
  assert.match(zh.design.nextStep.prompts.motion, /prefers-reduced-motion/)
  assert.match(zh.design.nextStep.prompts.assetSearch, /授权|来源/)
  assert.match(zh.design.nextStep.prompts.assetSearch, /media_generate_image.*canvas_add_artifact_asset/)
  assert.match(zh.design.nextStep.prompts.imageReplace, /media_edit_image.*media_generate_image/)
  assert.match(en.design.nextStep.prompts.iconWorkflow, /media_remove_background.*media_vectorize_image/)
})

test('actions send standalone prompts without exposing or injecting skills', () => {
  assert.match(source, /onSelect\(t\(item\.promptKey\)\)/)
  assert.doesNotMatch(source, /SkillCommand|skillCommands|preferredSkills|recommendedDesignSkills|PREFERRED_SKILL_ORDER/)
  assert.doesNotMatch(source, /`\/\$\{skill\.name\}/)
  assert.doesNotMatch(JSON.stringify(zh.design.nextStep), /相关技能/)
  assert.doesNotMatch(JSON.stringify(en.design.nextStep), /Related skills/)
})
